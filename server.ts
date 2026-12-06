import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import type {
  PluginEnvironmentProviderCreateContext,
  PluginEnvironmentProviderCreateResult,
  PluginEnvironmentProviderProgress,
} from "@get-bb/plugin-sdk/environment-provider";
import {
  GRAPH_SETTINGS_TAG,
  hostContract,
  hostSignals,
  JJ_WORKSPACE_PROVIDER_ID,
  messageOf,
  type BaseDescription,
  type RestoreTarget,
} from "./contracts";
import { registerJjCheckoutProvider } from "./server-checkout";
import { registerJjThreadSupport, type JjSettings } from "./server-jj";
import {
  baseRevsetSettingSchema,
  DEFAULT_BASE_REVSET,
  DEFAULT_GRAPH_COMMAND,
  DEFAULT_GRAPH_MAX_COMMITS,
  graphCommandSettingSchema,
  graphMaxCommitsSettingSchema,
  jjPathSettingSchema,
  normalizeJjPath,
  parseWorkspaceRecord,
  recordKey,
  managedWorkspaceName,
  type WorkspaceRecord,
} from "./settings";
import { jjWorkspaceInputsSchema } from "./inputs";

export { rpcContract } from "./contracts";
export type { JjCheckoutInputs, JjWorkspaceInputs } from "./inputs";

const CREATE_TIMEOUT_MS = 15 * 60 * 1000;
const REMOVE_TIMEOUT_MS = 15 * 60 * 1000;
const PROVIDER_ICON = "./assets/icon.svg";

type Operation = Pick<
  PluginEnvironmentProviderCreateContext<{ projectCheckout: true }>,
  "attempt" | "host" | "pathKey" | "projectCheckout" | "report" | "signal"
>;

function recordKeyFor(environment: { environmentProviderInstanceKey?: string | null; id: string }): string {
  return environment.environmentProviderInstanceKey ?? environment.id;
}

function isAdoptedResource(resource: JsonValue | null): boolean {
  return typeof resource === "object" && resource !== null && !Array.isArray(resource) && resource.adopted === true;
}

export default async function jjWorkspacePlugin(bb: BbPluginApi): Promise<void> {
  const host = bb.hosts.experimental_client({ contract: hostContract, experimental_signals: hostSignals });
  const reports = new Map<string, PluginEnvironmentProviderProgress>();

  const settings = bb.settings.define({
    baseRevset: {
      type: "string",
      label: "Base revset",
      description:
        "Revset a new workspace's working-copy commit is created on. `{checkout}` is the jj workspace of the project checkout; `{parent}` is the parent thread's jj workspace, or the checkout's when there is none.",
      default: DEFAULT_BASE_REVSET,
      experimental_schema: baseRevsetSettingSchema,
    },
    jjPath: {
      type: "string",
      label: "jj binary",
      description: "Absolute path to the jj binary. Leave empty to use `jj` from the daemon's PATH.",
      default: "",
      experimental_schema: jjPathSettingSchema,
    },
    graphCommand: {
      type: "string",
      label: "jj graph log command",
      description:
        "jj log command, or a jj alias that expands to one, whose revisions and ordering the jj graph tab shows, e.g. `jj log -r 'all()'`. Output templates and diff flags are ignored.",
      default: DEFAULT_GRAPH_COMMAND,
      experimental_schema: graphCommandSettingSchema,
    },
    graphMaxCommits: {
      type: "number",
      label: "jj graph maximum commits",
      description: "The jj graph tab stops reading the log after this many commits.",
      default: DEFAULT_GRAPH_MAX_COMMITS,
      experimental_schema: graphMaxCommitsSettingSchema,
    },
  });

  async function readSettings(): Promise<JjSettings> {
    const values = await settings.get();
    return {
      baseRevset: values.baseRevset.trim() || DEFAULT_BASE_REVSET,
      jjPath: normalizeJjPath(values.jjPath),
      graphCommand: values.graphCommand.trim() || DEFAULT_GRAPH_COMMAND,
      graphMaxCommits: values.graphMaxCommits,
    };
  }

  async function readRecord(pathKey: string): Promise<WorkspaceRecord | null> {
    return parseWorkspaceRecord(await bb.storage.kv.get(recordKey(pathKey)));
  }

  async function writeRecord(pathKey: string, record: WorkspaceRecord): Promise<void> {
    await bb.storage.kv.set(recordKey(pathKey), record);
  }

  host.experimental_onSignal("progress", ({ payload }) => {
    const report = reports.get(payload.operationId);
    if (report === undefined) return;
    if (payload.type === "output") report.log(payload.text);
    else report.step(payload.text);
  });

  settings.onChange(() => {
    bb.realtime.publish("settings-changed", {});
    bb.rpc.experimental_invalidate([GRAPH_SETTINGS_TAG]);
  });

  async function parentWorkspaceName(operation: Operation): Promise<string | null> {
    try {
      const parentThreadId = await drivingThreadParent(operation.pathKey);
      if (parentThreadId === null) return null;
      const environment = await threadEnvironment(parentThreadId);
      if (environment === null || environment.hostId !== operation.host.id) return null;
      const record = await readRecord(recordKeyFor(environment));
      return record?.workspaceName ?? managedWorkspaceName(parentThreadId);
    } catch (error) {
      bb.log.warn(`Could not read the parent thread's environment: ${messageOf(error)}`);
      return null;
    }
  }

  async function adopt(operation: Operation, path: string): Promise<PluginEnvironmentProviderCreateResult> {
    const { jjPath } = await readSettings();
    const resolved = await host.call(
      "resolveExisting",
      { jjPath, sourcePath: operation.projectCheckout.path, path },
      { hostId: operation.host.id, signal: operation.signal, timeoutMs: CREATE_TIMEOUT_MS },
    );
    if (resolved.status === "failed") return { status: "failed", message: resolved.message };
    await writeRecord(operation.pathKey, {
      workspaceName: resolved.name,
      repoPath: operation.projectCheckout.path,
      hostId: operation.host.id,
      adopted: true,
      restore: null,
    });
    return { status: "created", path: resolved.path, ownsPath: false, resource: { adopted: true } };
  }

  async function createManaged(
    operation: Operation,
    workspaceName: string,
    start: { target: string | null; restore: RestoreTarget | null },
  ): Promise<PluginEnvironmentProviderCreateResult> {
    const { target, restore } = start;
    const { baseRevset, jjPath } = await readSettings();
    const operationId = `create#${operation.pathKey}#${operation.attempt}`;
    reports.set(operationId, operation.report);
    const record: WorkspaceRecord = {
      workspaceName,
      repoPath: operation.projectCheckout.path,
      hostId: operation.host.id,
      adopted: false,
      restore: null,
    };
    try {
      await writeRecord(operation.pathKey, record);
      const parentWorkspace = restore === null && target === null ? await parentWorkspaceName(operation) : null;
      const result = await host.call(
        "create",
        {
          operationId,
          jjPath,
          sourcePath: operation.projectCheckout.path,
          pathKey: operation.pathKey,
          workspaceName,
          baseRevset,
          target: restore === null ? target : null,
          parentWorkspace,
          restore,
        },
        { hostId: operation.host.id, signal: operation.signal, timeoutMs: CREATE_TIMEOUT_MS },
      );
      if (result.status === "failed") return { status: "failed", message: result.message };
      await writeRecord(operation.pathKey, { ...record, repoPath: result.repoPath });
      return { status: "created", path: result.path, ownsPath: true, resource: { adopted: false } };
    } catch (error) {
      if (operation.signal.aborted) throw error;
      return { status: "failed", message: messageOf(error) };
    } finally {
      reports.delete(operationId);
    }
  }

  bb.experimental_environments.register({
    apiVersion: 2,
    id: JJ_WORKSPACE_PROVIDER_ID,
    displayName: "jj workspace",
    description: "Create a jj workspace of the project's repository for this thread.",
    icon: PROVIDER_ICON,
    requires: { projectCheckout: true },
    inputs: jjWorkspaceInputsSchema,
    async availability(context) {
      if (context.projectCheckout === null) {
        return { status: "unavailable", message: "This machine has no checkout of the project." };
      }
      const { jjPath } = await readSettings();
      try {
        return await host.call(
          "probe",
          { jjPath, sourcePath: context.projectCheckout.path },
          { hostId: context.host.id, timeoutMs: 30_000 },
        );
      } catch (error) {
        return { status: "unavailable", message: `Could not check for jj on this machine: ${messageOf(error)}` };
      }
    },
    async validate(context) {
      const { jjPath } = await readSettings();
      if (context.inputs.kind !== "existing") {
        if (context.inputs.target === undefined) return { action: "accept" };
        const target = await host.call(
          "resolveRevision",
          { jjPath, path: context.projectCheckout.path, revset: context.inputs.target },
          { hostId: context.host.id, timeoutMs: 60_000 },
        );
        return target.status === "failed"
          ? { action: "refuse", message: `Cannot start the workspace from ${target.revset}: ${target.message}` }
          : { action: "accept" };
      }
      const resolved = await host.call(
        "resolveExisting",
        { jjPath, sourcePath: context.projectCheckout.path, path: context.inputs.path },
        { hostId: context.host.id, timeoutMs: 60_000 },
      );
      return resolved.status === "failed" ? { action: "refuse", message: resolved.message } : { action: "accept" };
    },
    locate: ({ inputs }) => (inputs.kind === "existing" ? { path: inputs.path, reuse: true } : null),
    async create(context) {
      if (context.inputs.kind === "existing") return adopt(context, context.inputs.path);
      return createManaged(context, managedWorkspaceName(context.pathKey), {
        target: context.inputs.target ?? null,
        restore: null,
      });
    },
    async restore(context) {
      if (context.inputs.kind === "existing") return adopt(context, context.inputs.path);
      const previousKey = recordKeyFor(context.previous.environment);
      const record = await readRecord(previousKey);
      if (record === null || record.restore === null) {
        return {
          status: "failed",
          message:
            "bb has no readable record of which change this jj workspace was on when it was removed (it was never recorded, or a different plugin version recorded it in a format this one cannot read), so it cannot restore it. Start a new thread instead.",
        };
      }
      const result = await createManaged(context, record.workspaceName, { target: null, restore: record.restore });
      if (result.status === "created" && previousKey !== context.pathKey) {
        await bb.storage.kv.delete(recordKey(previousKey));
      }
      return result;
    },
    async remove(context) {
      const record = await readRecord(context.pathKey);
      if (isAdoptedResource(context.resource) || record?.adopted === true) return { status: "removed" };
      const hostId = context.hostId ?? record?.hostId ?? null;
      if (hostId === null) return { status: "failed", message: "The machine of this jj workspace is unknown." };
      const { jjPath } = await readSettings();
      const operationId = `remove#${context.pathKey}#${context.attempt}`;
      reports.set(operationId, context.report);
      try {
        if (record !== null && context.path !== null) {
          const prepared = await host.call(
            "prepareRemoval",
            { jjPath, path: context.path, workspaceName: record.workspaceName, repoPath: record.repoPath },
            { hostId, signal: context.signal, timeoutMs: REMOVE_TIMEOUT_MS },
          );
          if (prepared.status === "failed") {
            return { status: "failed", message: `Could not snapshot the workspace before removing it: ${prepared.message}` };
          }
          if (prepared.target !== null) await writeRecord(context.pathKey, { ...record, restore: prepared.target });
        }
        return await host.call(
          "remove",
          {
            operationId,
            jjPath,
            pathKey: context.pathKey,
            path: context.path,
            workspaceName: record?.workspaceName ?? null,
            repoPath: record?.repoPath ?? null,
          },
          { hostId, signal: context.signal, timeoutMs: REMOVE_TIMEOUT_MS },
        );
      } catch (error) {
        if (context.signal.aborted) throw error;
        return { status: "failed", message: messageOf(error) };
      } finally {
        reports.delete(operationId);
      }
    },
  });

  const support = registerJjThreadSupport(bb, { host, readSettings });
  registerJjCheckoutProvider(bb, { host, readSettings, support });

  async function drivingThreadParent(pathKey: string): Promise<string | null> {
    const thread = await bb.sdk.threads.get({ threadId: pathKey }).catch(() => null);
    return thread?.parentThreadId ?? null;
  }

  async function threadEnvironment(threadId: string) {
    const thread = await bb.sdk.threads.get({ threadId, include: "environment" });
    const environment = "environment" in thread ? thread.environment : null;
    if (environment === null || environment === undefined) return null;
    if (environment.environmentProviderId !== JJ_WORKSPACE_PROVIDER_ID) return null;
    return environment;
  }
}
