import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
  type ExperimentalHostClient,
} from "@get-bb/plugin-sdk";
import { otherCheckoutOwner } from "./checkout-owner";
import {
  environmentTag,
  hostContract,
  hostSignals,
  messageOf,
  rpcContract,
  threadTag,
  WORKSPACE_THREADS_TAG,
  type BaseDescription,
  type EnvironmentDiff,
  type EnvironmentStatus,
  type GraphResult,
  type MoveMode,
  type MoveResult,
  type ResolvedRevision,
  type TargetList,
  type TargetScope,
} from "./contracts";
import { parseConfiguredCommand } from "./graph-command";
import { environmentsAt, threadsAt, threadsByWorkspace, type Location } from "./workspace-threads";

const READ_TIMEOUT_MS = 60_000;
const GRAPH_TIMEOUT_MS = 2 * 60 * 1000;
const MOVE_TIMEOUT_MS = 5 * 60 * 1000;
const INVALIDATE_DEBOUNCE_MS = 250;
const WATCH_RENEW_MS = 3 * 60 * 1000;
const WATCH_RETRY_MS = 10_000;
const LIVE_THREAD_STATUSES = new Set(["starting", "active", "idle", "stopping"]);
const THREAD_PLACEMENT_CHANGES = new Set(["thread-created", "thread-deleted", "archived-changed", "environment-changed"]);
export const BUSY_MESSAGE = "Cannot move @ while another thread is using this workspace";

type HostClient = ExperimentalHostClient<typeof hostContract, typeof hostSignals>;

export interface JjSettings {
  baseRevset: string;
  jjPath: string | null;
  graphCommand: string;
  graphMaxCommits: number;
}

interface Dependencies {
  host: HostClient;
  readSettings(): Promise<JjSettings>;
}

class LocationError extends Error {}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function environmentIdOf(input: unknown): string | null {
  if (typeof input !== "object" || input === null || !("environmentId" in input)) return null;
  return typeof input.environmentId === "string" ? input.environmentId : null;
}

function isNotJjError(error: unknown): boolean {
  return /no jj repo/i.test(messageOf(error));
}

export interface JjThreadSupport {
  otherLiveThreadUses(location: Location, threadId: string): Promise<boolean>;
}

export function registerJjThreadSupport(bb: BbPluginApi, { host, readSettings }: Dependencies): JjThreadSupport {
  const watchedRepos = new Map<string, Set<string>>();
  const watchCounts = new Map<string, number>();
  const pendingInvalidations = new Map<string, NodeJS.Timeout>();

  function invalidateSoon(tag: string): void {
    if (pendingInvalidations.has(tag)) return;
    const timer = setTimeout(() => {
      pendingInvalidations.delete(tag);
      bb.rpc.experimental_invalidate([tag]);
    }, INVALIDATE_DEBOUNCE_MS);
    timer.unref?.();
    pendingInvalidations.set(tag, timer);
  }

  host.experimental_onSignal("changed", ({ hostId, payload }) => {
    for (const environmentId of watchedRepos.get(`${hostId}\u0000${payload.repoDir}`) ?? []) {
      invalidateSoon(environmentTag(environmentId));
    }
  });

  const unsubscribe = bb.sdk.subscribe({
    event: "environment:changed",
    callback: (event) => {
      if (event.id !== undefined && watchedEnvironment(event.id)) invalidateSoon(environmentTag(event.id));
      invalidateSoon(WORKSPACE_THREADS_TAG);
    },
  });
  const unsubscribeThreads = bb.sdk.subscribe({
    event: "thread:changed",
    callback: (event) => {
      if (event.id !== undefined && event.changes.includes("environment-changed")) {
        bb.rpc.experimental_invalidate([threadTag(event.id)]);
      }
      if (event.changes.some((change) => THREAD_PLACEMENT_CHANGES.has(change))) invalidateSoon(WORKSPACE_THREADS_TAG);
    },
  });
  bb.onDispose(() => {
    unsubscribe();
    unsubscribeThreads();
    for (const timer of pendingInvalidations.values()) clearTimeout(timer);
    pendingInvalidations.clear();
  });

  function watchedEnvironment(environmentId: string): boolean {
    for (const environments of watchedRepos.values()) if (environments.has(environmentId)) return true;
    return false;
  }

  async function checkoutSource(projectId: string, hostId: string | null) {
    const project = await bb.sdk.projects.get({ projectId });
    const sources = project.sources.filter((source) => source.type === "local_path");
    return hostId === null
      ? (sources.find((source) => source.isDefault) ?? sources[0])
      : sources.find((source) => source.hostId === hostId);
  }

  async function environmentLocation(environmentId: string): Promise<Location> {
    const environment = await bb.sdk.environments.get({ environmentId });
    if (environment.hostId === null || environment.path === null) {
      throw new LocationError("This thread's environment has no directory yet.");
    }
    if (environment.status !== "ready") throw new LocationError(`This thread's environment is ${environment.status}.`);
    return { hostId: environment.hostId, path: environment.path };
  }

  async function scopeLocation(scope: TargetScope): Promise<Location> {
    if (scope.kind === "environment") return environmentLocation(scope.environmentId);
    const source = await checkoutSource(scope.projectId, scope.hostId);
    if (source === undefined) throw new LocationError("The project has no checkout on this machine.");
    return { hostId: source.hostId, path: source.path };
  }

  async function otherLiveThreadUses(location: Location, threadId: string): Promise<boolean> {
    const threads = await threadsAt(bb.sdk, location);
    return threads.some((thread) => thread.id !== threadId && LIVE_THREAD_STATUSES.has(thread.status));
  }

  async function threadEnvironmentId(threadId: string): Promise<string> {
    const thread = await bb.sdk.threads.get({ threadId, include: "environment" });
    const environment = "environment" in thread ? thread.environment : null;
    if (environment === null || environment === undefined) throw new LocationError("This thread has no environment.");
    return environment.id;
  }

  async function moveAt(threadId: string, revset: string, mode: MoveMode): Promise<MoveResult> {
    let location: Location;
    try {
      location = await environmentLocation(await threadEnvironmentId(threadId));
    } catch (error) {
      if (error instanceof LocationError) return { status: "failed", message: error.message };
      throw error;
    }
    if (await otherLiveThreadUses(location, threadId)) return { status: "failed", message: BUSY_MESSAGE };
    const { jjPath } = await readSettings();
    const result = await host.call(
      "moveAt",
      { jjPath, path: location.path, revset, mode },
      { hostId: location.hostId, timeoutMs: MOVE_TIMEOUT_MS },
    );
    if (result.status === "moved") {
      bb.rpc.experimental_invalidate((await environmentsAt(bb.sdk, location)).map((row) => environmentTag(row.id)));
    }
    return result;
  }

  bb.rpc.register(rpcContract, {
    async describeBase({ projectId, hostId }): Promise<BaseDescription> {
      const { baseRevset, jjPath } = await readSettings();
      const source = await checkoutSource(projectId, hostId);
      if (source === undefined) {
        return { status: "failed", revset: baseRevset, message: "The project has no checkout on this machine." };
      }
      try {
        return await host.call(
          "describeBase",
          { jjPath, sourcePath: source.path, baseRevset, parentWorkspace: null },
          { hostId: source.hostId, timeoutMs: READ_TIMEOUT_MS },
        );
      } catch (error) {
        return { status: "failed", revset: baseRevset, message: messageOf(error) };
      }
    },

    async listExistingWorkspaces({ projectId, hostId }) {
      const { jjPath } = await readSettings();
      const source = await checkoutSource(projectId, hostId);
      if (source === undefined) return { workspaces: [] };
      return host.call("listWorkspaces", { jjPath, sourcePath: source.path }, { hostId, timeoutMs: READ_TIMEOUT_MS });
    },

    async targets({ scope }): Promise<TargetList> {
      const { jjPath } = await readSettings();
      const location = await scopeLocation(scope);
      return host.call("listTargets", { jjPath, path: location.path }, { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS });
    },

    async resolveRevision({ scope, revset }): Promise<ResolvedRevision> {
      const { jjPath } = await readSettings();
      try {
        const location = await scopeLocation(scope);
        return await host.call(
          "resolveRevision",
          { jjPath, path: location.path, revset },
          { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS },
        );
      } catch (error) {
        return { status: "failed", revset, message: messageOf(error) };
      }
    },

    async status({ environmentId }): Promise<EnvironmentStatus> {
      const { jjPath } = await readSettings();
      try {
        const location = await environmentLocation(environmentId);
        return await host.call("status", { jjPath, path: location.path }, { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS });
      } catch (error) {
        return { kind: "unavailable", message: messageOf(error) };
      }
    },

    async diff({ environmentId }): Promise<EnvironmentDiff> {
      const { jjPath } = await readSettings();
      try {
        const location = await environmentLocation(environmentId);
        return await host.call("diff", { jjPath, path: location.path }, { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS });
      } catch (error) {
        return { kind: "unavailable", message: messageOf(error) };
      }
    },

    async moveAt({ threadId, revset, mode }) {
      return moveAt(threadId, revset, mode);
    },

    async checkoutState({ projectId, hostId }) {
      try {
        const location = await scopeLocation({ kind: "project", projectId, hostId });
        const { jjPath } = await readSettings();
        const [status, busy, owner] = await Promise.all([
          host.call("status", { jjPath, path: location.path }, { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS }),
          otherLiveThreadUses(location, ""),
          otherCheckoutOwner(bb.sdk, location),
        ]);
        if (status.kind !== "jj") {
          return { status: "failed", message: "The project checkout is not inside a jj repository." } as const;
        }
        return { status: "ready", workingCopy: status.workingCopy, busy, owner } as const;
      } catch (error) {
        return { status: "failed", message: messageOf(error) } as const;
      }
    },

    async threadEnvironment({ threadId }) {
      try {
        return { environmentId: await threadEnvironmentId(threadId) };
      } catch (error) {
        if (error instanceof LocationError) return { environmentId: null };
        throw error;
      }
    },

    async graph({ environmentId }): Promise<GraphResult> {
      const { jjPath, graphCommand, graphMaxCommits } = await readSettings();
      try {
        const location = await environmentLocation(environmentId);
        const args = parseConfiguredCommand(graphCommand);
        const read = await host.call(
          "graph",
          { jjPath, path: location.path, args, maxCommits: graphMaxCommits },
          { hostId: location.hostId, timeoutMs: GRAPH_TIMEOUT_MS },
        );
        return { kind: "graph", hostId: location.hostId, command: graphCommand, ...read };
      } catch (error) {
        return { kind: "unavailable", command: graphCommand, message: messageOf(error) };
      }
    },

    async commitDiff({ environmentId, commitId }) {
      const { jjPath } = await readSettings();
      const location = await environmentLocation(environmentId);
      return host.call("commitDiff", { jjPath, path: location.path, commitId }, { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS });
    },

    async workspaceThreads({ hostId, workspaces }) {
      return {
        workspaces: await threadsByWorkspace(bb.sdk, hostId, workspaces, (workspace, error) => {
          bb.log.warn(`thread lookup for workspace ${workspace.name} failed: ${messageOf(error)}`);
        }),
      };
    },
  });

  async function watchRepo(environmentId: string): Promise<{ key: string | null; retrySoon: boolean }> {
    try {
      const location = await environmentLocation(environmentId);
      const { jjPath } = await readSettings();
      const { repoDir } = await host.call(
        "watch",
        { jjPath, path: location.path },
        { hostId: location.hostId, timeoutMs: READ_TIMEOUT_MS },
      );
      return { key: `${location.hostId}\u0000${repoDir}`, retrySoon: false };
    } catch (error) {
      if (error instanceof LocationError || isNotJjError(error)) return { key: null, retrySoon: false };
      bb.log.warn(`watch failed: ${messageOf(error)}`);
      return { key: null, retrySoon: true };
    }
  }

  async function keepWatching(environmentId: string, signal: AbortSignal): Promise<void> {
    const count = (watchCounts.get(environmentId) ?? 0) + 1;
    watchCounts.set(environmentId, count);
    let key: string | null = null;
    try {
      while (!signal.aborted) {
        const { key: next, retrySoon } = await watchRepo(environmentId);
        if (key !== null && key !== next) watchedRepos.get(key)?.delete(environmentId);
        key = next;
        if (key !== null) watchedRepos.set(key, (watchedRepos.get(key) ?? new Set<string>()).add(environmentId));
        await sleep(retrySoon ? WATCH_RETRY_MS : WATCH_RENEW_MS, signal);
      }
    } finally {
      const remaining = (watchCounts.get(environmentId) ?? 1) - 1;
      if (remaining > 0) watchCounts.set(environmentId, remaining);
      else {
        watchCounts.delete(environmentId);
        if (key !== null) watchedRepos.get(key)?.delete(environmentId);
      }
    }
  }

  for (const method of ["status", "diff", "graph"] as const) {
    bb.rpc.experimental_whileWatched(method, async (read, signal) => {
      const environmentId = "input" in read ? environmentIdOf(read.input) : null;
      if (environmentId !== null) await keepWatching(environmentId, signal);
    });
  }

  bb.cli.register(
    defineCli({
      name: "jj",
      summary: "Work with the jj working copy of a bb thread",
      commands: {
        "move-at": cliCommand({
          summary: "Move a thread's jj working copy (@) to another revision",
          description:
            "By default starts a new empty change on the target (`jj new`). With --edit, edits the target change itself (`jj edit`); it must be mutable. Refused while another live thread uses the same directory.",
          options: {
            thread: { type: "string", description: "Thread whose working copy to move; defaults to the calling thread" },
            target: {
              type: "string",
              required: true,
              aliases: ["revset", "to", "revision", "rev", "r"],
              description: "Revset that resolves to exactly one revision: a bookmark, change ID, or any revset",
            },
            edit: { type: "boolean", description: "Edit the target change instead of starting a new change on it" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const threadId = input.options.thread ?? ctx.threadId;
            if (threadId === undefined) {
              throw new PluginCliError("No thread given.", {
                code: "missing_thread",
                hint: "Pass --thread <thread id>.",
              });
            }
            const mode: MoveMode = input.options.edit === true ? "edit" : "new";
            const result = await moveAt(threadId, input.options.target, mode);
            if (result.status === "failed") {
              throw new PluginCliError(result.message, {
                code: result.message === BUSY_MESSAGE ? "workspace_busy" : "move_failed",
              });
            }
            const id = `${result.workingCopy.shortId.prefix}${result.workingCopy.shortId.rest}`;
            const stdout =
              input.options.json === true
                ? JSON.stringify({ ok: true, mode, workingCopy: result.workingCopy })
                : mode === "edit"
                  ? `Now editing ${id} ${result.workingCopy.description || "(no description set)"}`
                  : `Started new change ${id} on ${input.options.target}`;
            return { exitCode: 0, stdout: `${stdout}\n` };
          },
        }),
      },
    }),
  );

  return { otherLiveThreadUses };
}
