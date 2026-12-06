import path from "node:path";
import {
  experimental_defineHostEntry,
  type ExperimentalHostWatchSubscription,
} from "@get-bb/plugin-sdk/host";
import { hostContract, hostSignals } from "./contracts";
import { messageOf, repoDirOf, workspaceRoot } from "./jj";
import {
  createWorkspace,
  describeBase,
  listAdoptable,
  prepareRemoval,
  probe,
  removeWorkspace,
  resolveExisting,
  type ProgressSink,
} from "./workspace";
import { listTargets, moveWorkingCopy, readCommitDiff, readDiff, readStatus, resolveRevision } from "./jj-reads";
import { readGraph } from "./jj-graph";

const WATCH_TTL_MS = 10 * 60 * 1000;

interface ActiveWatch {
  subscription: Promise<ExperimentalHostWatchSubscription>;
  timer: NodeJS.Timeout;
}

const watches = new Map<string, ActiveWatch>();

function scheduleExpiry(repoDir: string): NodeJS.Timeout {
  const timer = setTimeout(() => {
    const active = watches.get(repoDir);
    if (!active) return;
    watches.delete(repoDir);
    void active.subscription.then((subscription) => subscription.dispose(), () => undefined);
  }, WATCH_TTL_MS);
  timer.unref();
  return timer;
}

function failure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) throw error;
  return { status: "failed", message: messageOf(error) || "jj failed" } as const;
}

function progressSink(
  context: { experimental_emitSignal(name: "progress", payload: Parameters<ProgressSink>[0] & { operationId: string }): Promise<void> },
  operationId: string,
): ProgressSink {
  return (entry) => {
    void context.experimental_emitSignal("progress", { operationId, ...entry }).catch(() => undefined);
  };
}

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    async probe({ jjPath, sourcePath }, context) {
      return probe({ jjPath, sourcePath, signal: context.signal });
    },

    async describeBase(input, context) {
      return describeBase({ ...input, signal: context.signal });
    },

    async listWorkspaces({ jjPath, sourcePath }, context) {
      const workspaces = await listAdoptable({
        jjPath,
        sourcePath,
        dataDir: context.experimental_paths.dataDir,
        signal: context.signal,
      });
      return { workspaces };
    },

    async resolveExisting(input, context) {
      try {
        return await resolveExisting({ ...input, dataDir: context.experimental_paths.dataDir, signal: context.signal });
      } catch (error) {
        return failure(error, context.signal);
      }
    },

    async create({ operationId, ...input }, context) {
      try {
        const created = await createWorkspace({
          ...input,
          dataDir: context.experimental_paths.dataDir,
          onProgress: progressSink(context, operationId),
          signal: context.signal,
        });
        return { status: "created", ...created } as const;
      } catch (error) {
        return failure(error, context.signal);
      }
    },

    async prepareRemoval(input, context) {
      try {
        return { status: "ready", target: await prepareRemoval({ ...input, signal: context.signal }) } as const;
      } catch (error) {
        return failure(error, context.signal);
      }
    },

    async remove({ operationId, ...input }, context) {
      try {
        await removeWorkspace({
          ...input,
          dataDir: context.experimental_paths.dataDir,
          onProgress: progressSink(context, operationId),
          signal: context.signal,
        });
        return { status: "removed" } as const;
      } catch (error) {
        return failure(error, context.signal);
      }
    },

    async listTargets({ jjPath, path: cwd }, context) {
      return listTargets(jjPath, cwd, { signal: context.signal });
    },

    async resolveRevision({ jjPath, path: cwd, revset }, context) {
      return resolveRevision(jjPath, cwd, revset, { signal: context.signal });
    },

    async status({ jjPath, path: workspacePath }, context) {
      return readStatus(jjPath, workspacePath, { signal: context.signal });
    },

    async diff({ jjPath, path: workspacePath }, context) {
      return readDiff(jjPath, workspacePath, { signal: context.signal });
    },

    async moveAt({ jjPath, path: workspacePath, revset, mode }, context) {
      return moveWorkingCopy(jjPath, workspacePath, revset, mode, { signal: context.signal });
    },

    async graph({ jjPath, path: workspacePath, args, maxCommits }, context) {
      return readGraph(jjPath, workspacePath, args, maxCommits, { signal: context.signal });
    },

    async commitDiff({ jjPath, path: workspacePath, commitId }, context) {
      return readCommitDiff(jjPath, workspacePath, commitId, { signal: context.signal });
    },

    async watch({ jjPath, path: workspacePath }, context) {
      const repoDir = await repoDirOf(await workspaceRoot(jjPath, workspacePath, context.signal));
      const existing = watches.get(repoDir);
      if (existing) {
        clearTimeout(existing.timer);
        existing.timer = scheduleExpiry(repoDir);
        return { repoDir };
      }
      const subscription = context.experimental_watch(
        { rootPath: path.join(repoDir, "op_heads"), debounceMs: 150, maxWaitMs: 1000 },
        async (event) => {
          if (event.kind === "watch-error") return;
          await context.experimental_emitSignal("changed", { repoDir });
        },
      );
      watches.set(repoDir, { subscription, timer: scheduleExpiry(repoDir) });
      try {
        await subscription;
      } catch (error) {
        const active = watches.get(repoDir);
        if (active?.subscription === subscription) {
          clearTimeout(active.timer);
          watches.delete(repoDir);
        }
        throw error;
      }
      return { repoDir };
    },
  },
  async dispose() {
    const active = [...watches.values()];
    watches.clear();
    await Promise.all(
      active.map(async ({ subscription, timer }) => {
        clearTimeout(timer);
        await (await subscription.catch(() => null))?.dispose();
      }),
    );
  },
});
