import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  PluginEnvironmentProviderCreateContext,
  PluginEnvironmentProviderRemoveContext,
  PluginEnvironmentProviderRestoreContext,
} from "@get-bb/plugin-sdk/environment-provider";
import { createFakePluginHost, makeHostResponse, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { JJ_CHECKOUT_PROVIDER_ID, JJ_WORKSPACE_PROVIDER_ID } from "./contracts";
import hostEntry from "./host";
import plugin from "./server";
import { BUSY_MESSAGE } from "./server-jj";
import { createSandbox, installJjConfig, jj, jjLog, workspaceNames, type Sandbox } from "./test-utils";

type Environment = PluginEnvironmentProviderRestoreContext["previous"]["environment"];

const HOST_ID = "host-a";
const PROJECT = {
  id: "proj_1",
  kind: "standard",
  name: "project",
  gitRemoteUrl: null,
  createdAt: 1,
  updatedAt: 1,
} as PluginEnvironmentProviderCreateContext["project"];

let configDir: string;
let sandbox: Sandbox;

beforeAll(() => {
  configDir = installJjConfig();
});

afterAll(() => {
  rmSync(configDir, { recursive: true, force: true });
});

beforeEach(() => {
  sandbox = createSandbox();
});

afterEach(() => {
  sandbox.cleanup();
});

function environment(overrides: Partial<Environment>): Environment {
  return {
    id: "env_1",
    name: null,
    projectId: PROJECT.id,
    hostId: HOST_ID,
    path: null,
    isGitRepo: false,
    isWorktree: false,
    branchName: null,
    baseBranch: null,
    defaultBranch: null,
    mergeBaseBranch: null,
    status: "ready",
    statusMessage: null,
    additionalPaths: [],
    heldBy: null,
    environmentProviderId: JJ_WORKSPACE_PROVIDER_ID,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: "thr_1",
    managed: true,
    workspaceProvisionType: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

interface SetupOptions {
  settings?: Record<string, string>;
  environments?: Record<string, Environment>;
  threadsByEnvironment?: Record<string, { id: string; status: string }[]>;
  parents?: Record<string, string>;
}

async function setup(options: SetupOptions = {}) {
  const environmentRows = () => Object.values(options.environments ?? {});
  const hostHarness = experimental_createHostEntryHarness(hostEntry, {
    experimental_paths: { dataDir: sandbox.dataDir, tempDir: path.join(sandbox.dir, "tmp") },
  });
  let forwarded = 0;
  const hostCalls: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "jj",
    ...(options.settings ? { settings: options.settings } : {}),
    sdk: {
      subscribe: () => () => undefined,
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          if (!threadId.startsWith("thr_")) throw new Error(`no thread ${threadId}`);
          return {
            ...makeThreadResponse({ id: threadId, projectId: PROJECT.id, parentThreadId: options.parents?.[threadId] ?? null }),
            environment: options.environments?.[threadId] ?? null,
          };
        },
        list: async (args?: { environmentId?: string }) =>
          (options.threadsByEnvironment?.[args?.environmentId ?? ""] ?? []).map((thread) => ({
            ...makeThreadResponse({ id: thread.id, projectId: PROJECT.id }),
            status: thread.status,
          })),
      },
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => {
          const row = environmentRows().find((candidate) => candidate.id === environmentId);
          if (row === undefined) throw new Error(`no environment ${environmentId}`);
          return row;
        },
        list: async (args?: { hostId?: string; path?: string }) =>
          environmentRows().filter((row) => row.hostId === args?.hostId && row.path === args?.path),
      },
      projects: {
        get: async () => ({
          ...PROJECT,
          sources: [{ type: "local_path", hostId: HOST_ID, path: sandbox.repo, isDefault: true }],
        }),
      },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push(call.method);
      const result = await hostHarness.experimental_call(call.method as never, call.input as never);
      const signals = hostHarness.experimental_getSignals();
      for (const signal of signals.slice(forwarded)) {
        await harness.behavior.experimental_emitHostSignal(call.hostId, signal.signal, signal.payload);
      }
      forwarded = signals.length;
      return result;
    },
  });
  await plugin(bb);
  const provider = harness.registrations.environmentProviders.get(JJ_WORKSPACE_PROVIDER_ID);
  if (provider?.apiVersion !== 2) throw new Error("provider not registered on API version 2");
  const steps: string[] = [];
  const report = { step: (text: string) => steps.push(text), log: () => undefined };

  function createContext(pathKey: string, overrides: Partial<PluginEnvironmentProviderCreateContext> = {}) {
    return {
      environment: { id: `env_of_${pathKey}`, name: null, projectId: PROJECT.id },
      project: PROJECT,
      host: makeHostResponse({ id: HOST_ID }),
      projectCheckout: { path: sandbox.repo, ownsPath: false },
      gitRemote: null,
      inputs: provider!.inputs === null ? null : { kind: "new" },
      attempt: 1,
      pathKey,
      branchName: async () => "bb/test",
      setup: async () => undefined,
      adopt: async () => undefined,
      report,
      signal: new AbortController().signal,
      ...overrides,
    } as PluginEnvironmentProviderCreateContext;
  }

  function removeContext(overrides: Partial<PluginEnvironmentProviderRemoveContext>): PluginEnvironmentProviderRemoveContext {
    return {
      environment: null,
      hostId: HOST_ID,
      path: null,
      pathKey: "thr_1",
      resource: null,
      attempt: 1,
      report,
      signal: new AbortController().signal,
      ...overrides,
    };
  }

  const checkoutProvider = harness.registrations.environmentProviders.get(JJ_CHECKOUT_PROVIDER_ID);
  if (checkoutProvider?.apiVersion !== 2) throw new Error("checkout provider not registered on API version 2");

  return { bb, harness, provider, checkoutProvider, steps, hostCalls, createContext, removeContext, hostHarness };
}

describe("provider registration", () => {
  it("registers with a project checkout requirement and default retirement", async () => {
    const { provider } = await setup();
    expect(provider.displayName).toBe("jj workspace");
    expect(provider.requires).toMatchObject({ projectCheckout: true, gitCheckout: false });
    expect(provider.policy).toEqual({ retireGraceMs: 5 * 60 * 1000, pathKeys: "per-environment" });
    expect(provider.restore).not.toBeNull();
  });

  it("reports availability from the machine", async () => {
    const { provider, createContext } = await setup();
    const context = createContext("thr_1");
    expect(
      await provider.availability!({ project: PROJECT, host: context.host, projectCheckout: { path: sandbox.repo }, gitRemote: null }),
    ).toEqual({ status: "available" });
    const missing = await provider.availability!({
      project: PROJECT,
      host: context.host,
      projectCheckout: { path: sandbox.dir },
      gitRemote: null,
    });
    expect(missing.status).toBe("unavailable");
  });
});

describe("create, remove and restore", () => {
  it("creates an owned workspace and reports progress", async () => {
    const { provider, createContext, steps, bb } = await setup();
    const result = await provider.create(createContext("thr_1"));
    expect(result).toMatchObject({
      status: "created",
      path: path.join(sandbox.dataDir, "workspaces", "thr_1", "project"),
      ownsPath: true,
    });
    expect(steps).toContain("Created jj workspace bb-thr_1");
    expect(await bb.storage.kv.get("workspace:thr_1")).toMatchObject({ workspaceName: "bb-thr_1", adopted: false });
  });

  it("names the workspace after the environment when no thread drives it", async () => {
    const { provider, createContext } = await setup({ settings: { baseRevset: "{parent}@" } });
    const result = await provider.create(createContext("env_free"));
    expect(result).toMatchObject({ status: "created", ownsPath: true });
    expect(workspaceNames(sandbox.repo)).toContain("bb-env_free");
    expect(jjLog(sandbox.repo, '"bb-env_free"@-', "description.first_line()")).toBe("checkout work");
  });

  it("bases a sub-thread on its parent's workspace for {parent}", async () => {
    const { provider, createContext } = await setup({
      settings: { baseRevset: "{parent}@" },
      environments: { thr_parent: environment({ id: "env_parent", environmentProviderInstanceKey: "thr_parent" }) },
      parents: { thr_child: "thr_parent" },
    });
    const parent = await provider.create(createContext("thr_parent"));
    if (parent.status !== "created") throw new Error(parent.status);
    jj(parent.path, "describe", "-m", "parent work");
    const child = await provider.create(createContext("thr_child"));
    expect(child.status).toBe("created");
    expect(jjLog(sandbox.repo, '"bb-thr_child"@-', "description.first_line()")).toBe("parent work");
  });

  it("falls back to {checkout} when the parent is not on this provider", async () => {
    const { provider, createContext } = await setup({
      settings: { baseRevset: "{parent}@" },
      environments: { thr_parent: environment({ environmentProviderId: "git-worktree" }) },
      parents: { thr_child: "thr_parent" },
    });
    await provider.create(createContext("thr_child"));
    expect(jjLog(sandbox.repo, '"bb-thr_child"@-', "description.first_line()")).toBe("checkout work");
  });

  it("records the restore target on removal and restores the edits", async () => {
    const { provider, createContext, removeContext, bb } = await setup();
    const created = await provider.create(createContext("thr_1"));
    if (created.status !== "created") throw new Error(created.status);
    writeFileSync(path.join(created.path, "draft.txt"), "draft\n");

    const removed = await provider.remove(
      removeContext({ path: created.path, resource: created.resource ?? null, environment: environment({ path: created.path }) }),
    );
    expect(removed).toEqual({ status: "removed" });
    expect(existsSync(created.path)).toBe(false);
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_1");
    const record = (await bb.storage.kv.get("workspace:thr_1")) as { restore: { kind: string } };
    expect(record.restore.kind).toBe("edit");

    const restored = await provider.restore!({
      ...createContext("thr_1-2", { attempt: 2 }),
      previous: {
        environment: environment({ status: "destroyed", path: created.path, environmentProviderInstanceKey: "thr_1" }),
        resource: null,
      },
    });
    expect(restored).toMatchObject({ status: "created", ownsPath: true });
    if (restored.status !== "created") throw new Error(restored.message);
    expect(readFileSync(path.join(restored.path, "draft.txt"), "utf8")).toBe("draft\n");
    expect(workspaceNames(sandbox.repo)).toContain("bb-thr_1");
    expect(await bb.storage.kv.get("workspace:thr_1")).toBeUndefined();
    expect(await bb.storage.kv.get("workspace:thr_1-2")).toMatchObject({ workspaceName: "bb-thr_1", restore: null });
  });

  it("refuses to restore without a recorded target", async () => {
    const { provider, createContext } = await setup();
    const result = await provider.restore!({
      ...createContext("thr_1-2"),
      previous: { environment: environment({ status: "destroyed" }), resource: null },
    });
    expect(result).toMatchObject({ status: "failed" });
  });
});

describe("adopt", () => {
  it("adopts a workspace without owning it and never removes it", async () => {
    const mine = path.join(sandbox.dir, "mine");
    jj(sandbox.repo, "workspace", "add", "--name", "mine", mine);
    const { provider, createContext, removeContext, hostCalls } = await setup();
    const inputs = { kind: "existing", path: mine };
    const context = createContext("thr_1", { inputs } as never);
    expect(await provider.locate!({ host: context.host, projectCheckout: context.projectCheckout, inputs } as never)).toEqual({
      path: mine,
      reuse: true,
    });
    expect(
      await provider.locate!({ host: context.host, projectCheckout: context.projectCheckout, inputs: { kind: "new" } } as never),
    ).toBeNull();
    const result = await provider.create(context);
    expect(result).toMatchObject({ status: "created", path: mine, ownsPath: false });
    if (result.status !== "created") throw new Error(result.message);
    hostCalls.length = 0;
    expect(await provider.remove(removeContext({ path: mine, resource: result.resource ?? null }))).toEqual({
      status: "removed",
    });
    expect(hostCalls).toEqual([]);
    expect(workspaceNames(sandbox.repo)).toContain("mine");
    expect(existsSync(path.join(mine, ".jj"))).toBe(true);
  });

  it("refuses a path that is not a workspace of the repo before the thread exists", async () => {
    const { provider, createContext } = await setup();
    const context = createContext("thr_1");
    const decision = await provider.validate!({
      project: context.project,
      host: context.host,
      projectCheckout: context.projectCheckout,
      gitRemote: null,
      inputs: { kind: "existing", path: sandbox.dir },
    } as never);
    expect(decision).toMatchObject({ action: "refuse" });
  });
});

describe("start target", () => {
  it("creates the workspace on the chosen target and refuses targets that do not resolve to one revision", async () => {
    jj(sandbox.repo, "bookmark", "create", "start", "-r", "@");
    const { provider, createContext } = await setup();
    const context = createContext("thr_1", { inputs: { kind: "new", target: "start" } } as never);
    const validation = {
      project: context.project,
      host: context.host,
      projectCheckout: context.projectCheckout,
      gitRemote: null,
    };
    expect(await provider.validate!({ ...validation, inputs: { kind: "new", target: "start" } } as never)).toEqual({
      action: "accept",
    });
    const refused = await provider.validate!({ ...validation, inputs: { kind: "new", target: "all()" } } as never);
    expect(refused).toMatchObject({ action: "refuse", message: expect.stringContaining("more than one") });
    expect(await provider.create(context)).toMatchObject({ status: "created" });
    expect(jjLog(sandbox.repo, '"bb-thr_1"@-', "description.first_line()")).toBe("checkout work");
  });
});

describe("jj thread support", () => {
  const checkout = (overrides: Partial<Environment> = {}) =>
    environment({
      id: "env_checkout",
      path: sandbox.repo,
      environmentProviderId: "project-checkout",
      environmentProviderInstanceKey: null,
      managed: false,
      ...overrides,
    });

  it("reads status and diff for a project-checkout thread in a jj repo, and nothing for other directories", async () => {
    const plain = path.join(sandbox.dir, "plain");
    mkdirSync(plain);
    const { harness } = await setup({
      environments: { thr_1: checkout(), thr_2: checkout({ id: "env_plain", path: plain }) },
    });
    expect(await harness.callRpc("status", { environmentId: "env_checkout" })).toMatchObject({
      kind: "jj",
      name: "default",
      workingCopy: { description: "checkout work" },
      files: [{ path: "work.txt", status: "added" }],
    });
    expect(await harness.callRpc("diff", { environmentId: "env_checkout" })).toMatchObject({
      kind: "jj",
      files: [{ path: "work.txt", patch: expect.stringContaining("+in progress") }],
    });
    expect(await harness.callRpc("status", { environmentId: "env_plain" })).toEqual({ kind: "none" });
    expect(await harness.callRpc("threadEnvironment", { threadId: "thr_1" })).toEqual({ environmentId: "env_checkout" });
    expect(await harness.callRpc("threadEnvironment", { threadId: "thr_none" })).toEqual({ environmentId: null });
    expect(await harness.callRpc("status", { environmentId: "env_gone" })).toMatchObject({ kind: "unavailable" });
  });

  it("lists targets for the picker and for a thread", async () => {
    jj(sandbox.repo, "bookmark", "create", "main", "-r", "@-");
    const { harness } = await setup({ environments: { thr_1: checkout() } });
    const fromProject = (await harness.callRpc("targets", {
      scope: { kind: "project", projectId: PROJECT.id, hostId: HOST_ID },
    })) as { targets: { name: string | null; revision: { description: string } }[] };
    expect(fromProject.targets.map((target) => [target.name, target.revision.description])).toEqual([
      ["main", "first commit"],
      [null, "checkout work"],
    ]);
    expect(
      await harness.callRpc("resolveRevision", { scope: { kind: "environment", environmentId: "env_checkout" }, revset: "main" }),
    ).toMatchObject({ status: "resolved", revision: { description: "first commit" } });
  });

  it("moves @ for the thread and refuses while another live thread uses the directory", async () => {
    const { harness } = await setup({
      environments: { thr_1: checkout(), thr_2: checkout() },
      threadsByEnvironment: { env_checkout: [{ id: "thr_1", status: "active" }, { id: "thr_2", status: "idle" }] },
    });
    expect(await harness.callRpc("moveAt", { threadId: "thr_1", revset: "@-", mode: "new" })).toEqual({
      status: "failed",
      message: BUSY_MESSAGE,
    });
    expect(jjLog(sandbox.repo, "@", "description.first_line()")).toBe("checkout work");
    const cli = await harness.runCli(["move-at", "--target", "@-", "--json"], { threadId: "thr_2" });
    expect(cli.exitCode).toBe(1);
    expect(cli.stdout).toContain("workspace_busy");
  });

  it("moves @ from the CLI when the directory is free", async () => {
    const { harness } = await setup({
      environments: { thr_1: checkout() },
      threadsByEnvironment: { env_checkout: [{ id: "thr_1", status: "active" }] },
    });
    const result = await harness.runCli(["move-at", "--target", "@-"], { threadId: "thr_1" });
    expect(result).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("Started new change") });
    expect(jjLog(sandbox.repo, "@-", "description.first_line()")).toBe("first commit");
    expect(harness.inspection.experimental_rpcInvalidations).toContainEqual(["jj:env_checkout"]);
    const edited = await harness.runCli([
      "move-at",
      "--thread",
      "thr_1",
      "--target",
      'description(substring:"checkout work")',
      "--edit",
    ]);
    expect(edited, edited.stderr).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("Now editing") });
    expect(jjLog(sandbox.repo, "@", "description.first_line()")).toBe("checkout work");
    const missing = await harness.runCli(["move-at"], { threadId: "thr_1" });
    expect(missing.exitCode).not.toBe(0);
  });
});

describe("jj graph", () => {
  const checkout = () =>
    environment({
      id: "env_checkout",
      path: sandbox.repo,
      environmentProviderId: "project-checkout",
      environmentProviderInstanceKey: null,
      managed: false,
    });

  it("reads the graph with the configured command and reports the threads in each workspace", async () => {
    const { harness } = await setup({
      environments: { thr_1: checkout() },
      threadsByEnvironment: { env_checkout: [{ id: "thr_1", status: "active" }] },
    });
    const graph = await harness.callRpc("graph", { environmentId: "env_checkout" });
    expect(graph).toMatchObject({
      kind: "graph",
      hostId: HOST_ID,
      command: "jj log",
      workspaceRoot: sandbox.repo,
      currentWorkspace: "default",
      workspaces: [{ name: "default", root: sandbox.repo }],
    });
    const { commits } = graph as { commits: { description: string; currentWorkingCopy: boolean }[] };
    expect(commits.find((commit) => commit.currentWorkingCopy)?.description).toBe("checkout work");
    expect(
      await harness.callRpc("workspaceThreads", {
        hostId: HOST_ID,
        workspaces: [
          { name: "default", root: sandbox.repo },
          { name: "other", root: path.join(sandbox.dir, "other") },
        ],
      }),
    ).toEqual({ workspaces: [{ workspace: "default", threadIds: ["thr_1"] }] });
  });

  it("follows the graph settings and reports unusable commands", async () => {
    jj(sandbox.repo, "config", "set", "--repo", "aliases.lg", '["log", "-r", "@"]');
    const aliased = await setup({ settings: { graphCommand: "jj lg" }, environments: { thr_1: checkout() } });
    const graph = await aliased.harness.callRpc("graph", { environmentId: "env_checkout" });
    expect(graph).toMatchObject({ kind: "graph", command: "jj lg", commits: [{ description: "checkout work" }] });

    const piped = await setup({ settings: { graphCommand: "jj log | head" }, environments: { thr_1: checkout() } });
    expect(await piped.harness.callRpc("graph", { environmentId: "env_checkout" })).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining("Shell syntax"),
    });
    expect(await piped.harness.callRpc("graph", { environmentId: "env_gone" })).toMatchObject({ kind: "unavailable" });
  });

  it("shows a commit's diff", async () => {
    const { harness } = await setup({ environments: { thr_1: checkout() } });
    const commitId = jjLog(sandbox.repo, "@-", "commit_id");
    expect(await harness.callRpc("commitDiff", { environmentId: "env_checkout", commitId })).toMatchObject({
      commitId,
      description: "first commit",
      files: expect.arrayContaining([expect.objectContaining({ path: "README.md", status: "added" })]),
    });
  });
});

describe("jj checkout provider", () => {
  const checkoutRow = (overrides: Partial<Environment> = {}) =>
    environment({
      id: "env_jj",
      path: sandbox.repo,
      environmentProviderId: JJ_CHECKOUT_PROVIDER_ID,
      environmentProviderInstanceKey: null,
      managed: false,
      ...overrides,
    });

  function validation(context: PluginEnvironmentProviderCreateContext, inputs: unknown) {
    return {
      project: context.project,
      host: context.host,
      projectCheckout: context.projectCheckout,
      gitRemote: null,
      inputs,
    } as never;
  }

  it("registers as a non-retiring provider of the checkout directory, joining it only for Current", async () => {
    const { checkoutProvider, createContext } = await setup();
    expect(checkoutProvider.displayName).toBe("jj checkout");
    expect(checkoutProvider.requires).toMatchObject({ projectCheckout: true, gitCheckout: false });
    expect(checkoutProvider.policy).toMatchObject({ retireGraceMs: null });
    const { host, projectCheckout } = createContext("thr_1");
    const locate = (inputs: unknown) => checkoutProvider.locate!({ host, projectCheckout, inputs } as never);
    expect(await locate({ kind: "current" })).toEqual({ path: sandbox.repo, reuse: true });
    expect(await locate({ kind: "new", target: "@-" })).toEqual({ path: sandbox.repo, reuse: false });
    expect(await locate({ kind: "edit", target: "@-" })).toEqual({ path: sandbox.repo, reuse: false });
  });

  it("names the owner in the picker, the refusal and the control's state when another provider owns the checkout", async () => {
    const { checkoutProvider, createContext, harness } = await setup({
      environments: {
        thr_old: environment({
          id: "env_stock",
          path: sandbox.repo,
          environmentProviderId: "project-checkout",
          environmentProviderInstanceKey: null,
        }),
      },
    });
    const context = createContext("thr_1");
    const availability = await checkoutProvider.availability!({
      project: PROJECT,
      host: context.host,
      projectCheckout: { path: sandbox.repo },
      gitRemote: null,
    });
    const message = "In use by Project checkout";
    expect(availability).toEqual({ status: "setup-required", message });
    expect(await checkoutProvider.validate!(validation(context, { kind: "current" }))).toEqual({
      action: "refuse",
      message,
    });
    expect(await harness.callRpc("checkoutState", { projectId: PROJECT.id, hostId: HOST_ID })).toMatchObject({
      status: "ready",
      owner: { environmentId: "env_stock", label: "Project checkout" },
    });
  });

  it("is available when the checkout has no environment or only its own", async () => {
    const { checkoutProvider, createContext } = await setup({
      environments: {
        thr_old: checkoutRow(),
        thr_gone: environment({ id: "env_gone", path: sandbox.repo, environmentProviderId: "project-checkout", status: "destroyed" }),
      },
    });
    const context = createContext("thr_1");
    expect(
      await checkoutProvider.availability!({ project: PROJECT, host: context.host, projectCheckout: { path: sandbox.repo }, gitRemote: null }),
    ).toEqual({ status: "available" });
  });

  it("returns the checkout path without touching @ for Current", async () => {
    const { checkoutProvider, createContext } = await setup();
    const before = jjLog(sandbox.repo, "@", "change_id");
    const result = await checkoutProvider.create(createContext("thr_1", { inputs: { kind: "current" } } as never));
    expect(result).toEqual({ status: "created", path: sandbox.repo, ownsPath: false });
    expect(jjLog(sandbox.repo, "@", "change_id")).toBe(before);
  });

  it("starts a new change on a target or edits a mutable change before returning the checkout", async () => {
    const { checkoutProvider, createContext, steps } = await setup({ environments: { thr_1: checkoutRow() } });
    const created = await checkoutProvider.create(
      createContext("thr_1", { inputs: { kind: "new", target: "@-" } } as never),
    );
    expect(created).toEqual({ status: "created", path: sandbox.repo, ownsPath: false });
    expect(steps).toContain("Starting a new change on @-");
    expect(jjLog(sandbox.repo, "@-", "description.first_line()")).toBe("first commit");
    expect(jjLog(sandbox.repo, "@", 'description ++ "|" ++ empty')).toBe("|true");

    const edited = await checkoutProvider.create(
      createContext("thr_1", { inputs: { kind: "edit", target: 'description(substring:"checkout work")' } } as never),
    );
    expect(edited).toMatchObject({ status: "created", path: sandbox.repo });
    expect(jjLog(sandbox.repo, "@", "description.first_line()")).toBe("checkout work");
  });

  it("refuses immutable edit targets and ambiguous targets before the thread exists", async () => {
    const { checkoutProvider, createContext } = await setup();
    const context = createContext("thr_1");
    expect(await checkoutProvider.validate!(validation(context, { kind: "edit", target: "root()" }))).toMatchObject({
      action: "refuse",
      message: expect.stringContaining("immutable"),
    });
    expect(await checkoutProvider.validate!(validation(context, { kind: "new", target: "all()" }))).toMatchObject({
      action: "refuse",
      message: expect.stringContaining("more than one"),
    });
    expect(await checkoutProvider.validate!(validation(context, { kind: "new", target: "@-" }))).toEqual({
      action: "accept",
    });
  });

  it("refuses to move @ while another live thread uses the checkout, but allows Current", async () => {
    const { checkoutProvider, createContext } = await setup({
      environments: { thr_other: checkoutRow() },
      threadsByEnvironment: { env_jj: [{ id: "thr_other", status: "idle" }] },
    });
    const context = createContext("thr_1");
    expect(await checkoutProvider.validate!(validation(context, { kind: "new", target: "@-" }))).toEqual({
      action: "refuse",
      message: BUSY_MESSAGE,
    });
    expect(await checkoutProvider.validate!(validation(context, { kind: "current" }))).toEqual({ action: "accept" });
  });

  it("reports the checkout's @ and whether it is busy for the picker", async () => {
    jj(sandbox.repo, "bookmark", "create", "wip", "-r", "@");
    const { harness } = await setup({
      environments: { thr_other: checkoutRow() },
      threadsByEnvironment: { env_jj: [{ id: "thr_other", status: "active" }] },
    });
    expect(await harness.callRpc("checkoutState", { projectId: PROJECT.id, hostId: HOST_ID })).toMatchObject({
      status: "ready",
      busy: true,
      owner: null,
      workingCopy: { description: "checkout work", bookmarks: ["wip"] },
    });
  });
});
