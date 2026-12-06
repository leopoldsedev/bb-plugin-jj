import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import entry from "./host";
import { createSandbox, failingForgetJj, installJjConfig, jj, jjLog, workspaceNames, type Sandbox } from "./test-utils";

let configDir: string;
let sandbox: Sandbox;
let harness: ReturnType<typeof makeHarness>;

function makeHarness(dataDir: string, watched: string[] = []) {
  return experimental_createHostEntryHarness(entry, {
    experimental_paths: { dataDir, tempDir: path.join(dataDir, "..", "tmp") },
    experimental_watch: (options) => {
      watched.push(options.rootPath);
      return { dispose: async () => undefined };
    },
  });
}

function lstatOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

function createInput(overrides: Partial<Parameters<typeof harness.experimental_call<"create">>[1]> = {}) {
  return {
    operationId: "op-1",
    jjPath: null,
    sourcePath: sandbox.repo,
    pathKey: "thr_a",
    workspaceName: "bb-thr_a",
    baseRevset: "{checkout}@-",
    target: null,
    parentWorkspace: null,
    restore: null,
    ...overrides,
  };
}

async function create(overrides: Parameters<typeof createInput>[0] = {}) {
  const result = await harness.experimental_call("create", createInput(overrides));
  if (result.status !== "created") throw new Error(result.message);
  return result;
}

beforeAll(() => {
  configDir = installJjConfig();
});

afterAll(() => {
  rmSync(configDir, { recursive: true, force: true });
});

beforeEach(() => {
  sandbox = createSandbox();
  harness = makeHarness(sandbox.dataDir);
});

afterEach(async () => {
  await harness.experimental_dispose();
  sandbox.cleanup();
});

describe("availability", () => {
  it("is available in a jj repo", async () => {
    expect(await harness.experimental_call("probe", { jjPath: null, sourcePath: sandbox.repo })).toEqual({
      status: "available",
    });
  });

  it("names a checkout that is not a jj repo", async () => {
    const plain = path.join(sandbox.dir, "plain");
    mkdirSync(plain);
    const result = await harness.experimental_call("probe", { jjPath: null, sourcePath: plain });
    expect(result).toMatchObject({ status: "unavailable" });
    expect(result.status === "unavailable" && result.message).toContain("not inside a jj repository");
  });

  it("names a missing jj binary", async () => {
    const result = await harness.experimental_call("probe", {
      jjPath: path.join(sandbox.dir, "no-such-jj"),
      sourcePath: sandbox.repo,
    });
    expect(result).toMatchObject({ status: "unavailable" });
    expect(result.status === "unavailable" && result.message).toContain("jj was not found");
  });
});

describe("base revset placeholders", () => {
  it("resolves {checkout} to the checkout's workspace", async () => {
    const result = await harness.experimental_call("describeBase", {
      jjPath: null,
      sourcePath: sandbox.repo,
      baseRevset: "{checkout}@-",
      parentWorkspace: null,
    });
    expect(result).toMatchObject({ status: "resolved", revset: "default@-", description: "first commit" });
  });

  it("resolves {parent} to the parent workspace when it exists", async () => {
    await create({ workspaceName: "bb-parent", pathKey: "parent" });
    const parentPath = path.join(sandbox.dataDir, "workspaces", "parent", "project");
    jj(parentPath, "describe", "-m", "parent work");
    const result = await harness.experimental_call("describeBase", {
      jjPath: null,
      sourcePath: sandbox.repo,
      baseRevset: "{parent}@",
      parentWorkspace: "bb-parent",
    });
    expect(result).toMatchObject({ status: "resolved", revset: "bb-parent@", description: "parent work" });
  });

  it("falls back to the checkout when the parent workspace is gone", async () => {
    const result = await harness.experimental_call("describeBase", {
      jjPath: null,
      sourcePath: sandbox.repo,
      baseRevset: "{parent}@",
      parentWorkspace: "bb-gone",
    });
    expect(result).toMatchObject({ status: "resolved", revset: "default@", description: "checkout work" });
  });

  it("uses plain revsets verbatim and reports bad ones", async () => {
    const plain = await harness.experimental_call("describeBase", {
      jjPath: null,
      sourcePath: sandbox.repo,
      baseRevset: "root()",
      parentWorkspace: null,
    });
    expect(plain).toMatchObject({ status: "resolved", revset: "root()" });
    const bad = await harness.experimental_call("describeBase", {
      jjPath: null,
      sourcePath: sandbox.repo,
      baseRevset: "no_such_bookmark",
      parentWorkspace: null,
    });
    expect(bad).toMatchObject({ status: "failed", revset: "no_such_bookmark" });
  });
});

describe("create", () => {
  it("adds a workspace named after the thread on the base revset", async () => {
    const result = await create();
    const expected = path.join(sandbox.dataDir, "workspaces", "thr_a", "project");
    expect(result).toEqual({ status: "created", path: expected, repoPath: sandbox.repo });
    expect(workspaceNames(sandbox.repo)).toContain("bb-thr_a");
    expect(jjLog(sandbox.repo, '"bb-thr_a"@-', "description.first_line()")).toBe("first commit");
    expect(jjLog(sandbox.repo, '"bb-thr_a"@', 'description ++ "|" ++ empty')).toBe("|true");
    expect(readFileSync(path.join(expected, "README.md"), "utf8")).toBe("hello\n");
    expect(existsSync(path.join(expected, "work.txt"))).toBe(false);
  });

  it("works when the checkout's workspace has no recorded root", async () => {
    rmSync(path.join(sandbox.repo, ".jj", "repo", "workspace_store"), { recursive: true, force: true });
    const result = await create();
    expect(jjLog(sandbox.repo, '"bb-thr_a"@-', "description.first_line()")).toBe("first commit");
    expect(await harness.experimental_call("status", { jjPath: null, path: result.path })).toMatchObject({
      kind: "jj",
      name: "bb-thr_a",
    });
  });

  it("is idempotent for a completed pathKey", async () => {
    const first = await create();
    const changeId = jjLog(sandbox.repo, '"bb-thr_a"@', "change_id");
    const second = await create();
    expect(second).toEqual(first);
    expect(jjLog(sandbox.repo, '"bb-thr_a"@', "change_id")).toBe(changeId);
  });

  it("cleans up a stale workspace of the same name before re-adding", async () => {
    const stalePath = path.join(sandbox.dir, "stale");
    jj(sandbox.repo, "workspace", "add", "--name", "bb-thr_a", stalePath);
    const target = path.join(sandbox.dataDir, "workspaces", "thr_a", "project");
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, "leftover"), "x");
    const result = await create();
    expect(result.path).toBe(target);
    expect(existsSync(path.join(target, "leftover"))).toBe(false);
    expect(jj(target, "workspace", "root").trim()).toBe(target);
  });

  it("copies untracked files matching .worktreeinclude", async () => {
    writeFileSync(path.join(sandbox.repo, ".worktreeinclude"), ".env\nsecrets/\n# comment\nREADME.md\n");
    writeFileSync(path.join(sandbox.repo, ".env"), "TOKEN=1\n");
    mkdirSync(path.join(sandbox.repo, "secrets", "nested"), { recursive: true });
    writeFileSync(path.join(sandbox.repo, "secrets", "nested", "key"), "k\n");
    mkdirSync(path.join(sandbox.repo, "node_modules"));
    writeFileSync(path.join(sandbox.repo, "node_modules", "big.js"), "x\n");
    writeFileSync(path.join(sandbox.repo, "README.md"), "changed in checkout\n");
    const result = await create();
    expect(readFileSync(path.join(result.path, ".env"), "utf8")).toBe("TOKEN=1\n");
    expect(readFileSync(path.join(result.path, "secrets", "nested", "key"), "utf8")).toBe("k\n");
    expect(existsSync(path.join(result.path, "node_modules"))).toBe(false);
    expect(readFileSync(path.join(result.path, "README.md"), "utf8")).toBe("hello\n");
  });

  it("starts from the chosen target instead of the base revset", async () => {
    jj(sandbox.repo, "bookmark", "create", "start", "-r", "@");
    await create({ target: "start" });
    expect(jjLog(sandbox.repo, '"bb-thr_a"@-', "description.first_line()")).toBe("checkout work");
    expect(jjLog(sandbox.repo, '"bb-thr_a"@', 'description ++ "|" ++ empty')).toBe("|true");
  });

  it("fails cleanly on a revset that does not resolve", async () => {
    const result = await harness.experimental_call("create", createInput({ baseRevset: "no_such_bookmark" }));
    expect(result.status).toBe("failed");
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
    expect(existsSync(path.join(sandbox.dataDir, "workspaces", "thr_a", "project"))).toBe(false);
  });
});

describe("adopt", () => {
  it("lists other workspaces but not the checkout or bb-managed ones", async () => {
    const mine = path.join(sandbox.dir, "mine");
    jj(sandbox.repo, "workspace", "add", "--name", "mine", mine);
    jj(mine, "describe", "-m", "my side work");
    await create();
    const { workspaces } = await harness.experimental_call("listWorkspaces", {
      jjPath: null,
      sourcePath: sandbox.repo,
    });
    expect(workspaces).toEqual([
      expect.objectContaining({ name: "mine", path: mine, description: "my side work" }),
    ]);
  });

  it("resolves a workspace of the same repo", async () => {
    const mine = path.join(sandbox.dir, "mine");
    jj(sandbox.repo, "workspace", "add", "--name", "mine", mine);
    expect(
      await harness.experimental_call("resolveExisting", { jjPath: null, sourcePath: sandbox.repo, path: mine }),
    ).toEqual({ status: "resolved", path: mine, name: "mine" });
  });

  it("refuses other repos, the checkout, and managed workspaces", async () => {
    const other = path.join(sandbox.dir, "other");
    jj(sandbox.dir, "git", "init", other);
    const managed = await create();
    for (const candidate of [other, sandbox.repo, managed.path, path.join(sandbox.dir, "missing")]) {
      const result = await harness.experimental_call("resolveExisting", {
        jjPath: null,
        sourcePath: sandbox.repo,
        path: candidate,
      });
      expect(result.status, candidate).toBe("failed");
    }
  });
});

describe("removal", () => {
  it("snapshots uncommitted edits and records @ for restore", async () => {
    const created = await create();
    writeFileSync(path.join(created.path, "new-file.txt"), "unsnapshotted\n");
    const prepared = await harness.experimental_call("prepareRemoval", {
      jjPath: null,
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    const changeId = jjLog(sandbox.repo, '"bb-thr_a"@', "change_id");
    expect(prepared).toEqual({ status: "ready", target: { kind: "edit", changeId } });
    expect(jjLog(sandbox.repo, '"bb-thr_a"@', "diff.summary()")).toContain("new-file.txt");
  });

  it("records @- when @ is empty", async () => {
    const created = await create();
    const prepared = await harness.experimental_call("prepareRemoval", {
      jjPath: null,
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    const parent = jjLog(sandbox.repo, '"bb-thr_a"@-', "change_id");
    expect(prepared).toEqual({ status: "ready", target: { kind: "new", parents: [parent] } });
  });

  it("has nothing to record when a failed removal already forgot the workspace", async () => {
    const created = await create();
    jj(sandbox.repo, "workspace", "forget", "bb-thr_a");
    const prepared = await harness.experimental_call("prepareRemoval", {
      jjPath: null,
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    expect(prepared).toEqual({ status: "ready", target: null });
  });

  it("forgets the workspace and deletes its directory", async () => {
    const created = await create();
    const result = await harness.experimental_call("remove", {
      operationId: "rm-1",
      jjPath: null,
      pathKey: "thr_a",
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    expect(result).toEqual({ status: "removed" });
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
    expect(existsSync(path.join(sandbox.dataDir, "workspaces", "thr_a"))).toBe(false);
  });

  it("removes a workspace whose pathKey directory is a symlink into another data directory", async () => {
    const created = await create();
    const movedDataDir = path.join(sandbox.dir, "data-renamed");
    mkdirSync(path.join(movedDataDir, "workspaces"), { recursive: true });
    const link = path.join(movedDataDir, "workspaces", "thr_a");
    symlinkSync(path.join(sandbox.dataDir, "workspaces", "thr_a"), link);
    const moved = makeHarness(movedDataDir);
    try {
      const result = await moved.experimental_call("remove", {
        operationId: "rm-1",
        jjPath: null,
        pathKey: "thr_a",
        path: created.path,
        workspaceName: "bb-thr_a",
        repoPath: sandbox.repo,
      });
      expect(result).toEqual({ status: "removed" });
    } finally {
      await moved.experimental_dispose();
    }
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
    expect(existsSync(path.join(sandbox.dataDir, "workspaces", "thr_a"))).toBe(false);
    expect(lstatOrNull(link)).toBeNull();
  });

  it("unlinks a dangling symlinked pathKey directory on removal", async () => {
    const movedDataDir = path.join(sandbox.dir, "data-renamed");
    mkdirSync(path.join(movedDataDir, "workspaces"), { recursive: true });
    const link = path.join(movedDataDir, "workspaces", "thr_gone");
    symlinkSync(path.join(sandbox.dataDir, "workspaces", "thr_gone"), link);
    const moved = makeHarness(movedDataDir);
    try {
      const result = await moved.experimental_call("remove", {
        operationId: "rm-1",
        jjPath: null,
        pathKey: "thr_gone",
        path: null,
        workspaceName: null,
        repoPath: null,
      });
      expect(result).toEqual({ status: "removed" });
    } finally {
      await moved.experimental_dispose();
    }
    expect(lstatOrNull(link)).toBeNull();
  });

  it("treats an already forgotten workspace as success", async () => {
    const created = await create();
    jj(sandbox.repo, "workspace", "forget", "bb-thr_a");
    const result = await harness.experimental_call("remove", {
      operationId: "rm-1",
      jjPath: null,
      pathKey: "thr_a",
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    expect(result).toEqual({ status: "removed" });
    expect(existsSync(created.path)).toBe(false);
  });

  it("cleans up a pathKey whose create never returned a path", async () => {
    await create();
    const result = await harness.experimental_call("remove", {
      operationId: "rm-1",
      jjPath: null,
      pathKey: "thr_a",
      path: null,
      workspaceName: null,
      repoPath: null,
    });
    expect(result).toEqual({ status: "removed" });
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
    expect(existsSync(path.join(sandbox.dataDir, "workspaces", "thr_a"))).toBe(false);
  });

  it("fails and keeps the directory when forget fails for another reason", async () => {
    const created = await create();
    const result = await harness.experimental_call("remove", {
      operationId: "rm-1",
      jjPath: failingForgetJj(sandbox.dir),
      pathKey: "thr_a",
      path: created.path,
      workspaceName: "bb-thr_a",
      repoPath: sandbox.repo,
    });
    expect(result).toMatchObject({ status: "failed" });
    expect(result.status === "failed" && result.message).toContain("simulated forget failure");
    expect(existsSync(path.join(created.path, ".jj"))).toBe(true);
    expect(workspaceNames(sandbox.repo)).toContain("bb-thr_a");
  });
});

describe("restore", () => {
  async function removeRecording() {
    const created = await create();
    return {
      created,
      async finish() {
        const prepared = await harness.experimental_call("prepareRemoval", {
          jjPath: null,
          path: created.path,
          workspaceName: "bb-thr_a",
          repoPath: sandbox.repo,
        });
        if (prepared.status !== "ready" || prepared.target === null) throw new Error("nothing recorded");
        await harness.experimental_call("remove", {
          operationId: "rm",
          jjPath: null,
          pathKey: "thr_a",
          path: created.path,
          workspaceName: "bb-thr_a",
          repoPath: sandbox.repo,
        });
        return prepared.target;
      },
    };
  }

  it("puts a new empty @ on the recorded parent when @ was empty", async () => {
    const { created, finish } = await removeRecording();
    jj(created.path, "commit", "-m", "agent commit");
    const parent = jjLog(sandbox.repo, '"bb-thr_a"@-', "change_id");
    const target = await finish();
    expect(target).toEqual({ kind: "new", parents: [parent] });
    const restored = await create({ pathKey: "thr_a-2", restore: target });
    expect(restored.path).toBe(path.join(sandbox.dataDir, "workspaces", "thr_a-2", "project"));
    expect(jjLog(sandbox.repo, '"bb-thr_a"@-', "description.first_line()")).toBe("agent commit");
    expect(jjLog(sandbox.repo, '"bb-thr_a"@', 'description ++ "|" ++ empty')).toBe("|true");
  });

  it("checks out the recorded change again when @ had edits", async () => {
    const { created, finish } = await removeRecording();
    writeFileSync(path.join(created.path, "draft.txt"), "draft\n");
    const target = await finish();
    expect(target.kind).toBe("edit");
    const restored = await create({ pathKey: "thr_a-2", restore: target });
    expect(readFileSync(path.join(restored.path, "draft.txt"), "utf8")).toBe("draft\n");
    expect(target.kind === "edit" && jjLog(sandbox.repo, '"bb-thr_a"@', "change_id")).toBe(
      target.kind === "edit" ? target.changeId : "",
    );
    expect(jjLog(sandbox.repo, 'empty() & description(exact:"") & ~root() & ~working_copies()', "change_id")).toBe("");
  });

  it("fails clearly when the recorded change no longer exists", async () => {
    const { created, finish } = await removeRecording();
    writeFileSync(path.join(created.path, "draft.txt"), "draft\n");
    const target = await finish();
    if (target.kind !== "edit") throw new Error("expected edit");
    jj(sandbox.repo, "abandon", target.changeId);
    const result = await harness.experimental_call("create", createInput({ pathKey: "thr_a-2", restore: target }));
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.message).toContain("no longer exists");
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
  });

  it("fails clearly when the recorded change became immutable", async () => {
    const { created, finish } = await removeRecording();
    writeFileSync(path.join(created.path, "draft.txt"), "draft\n");
    const target = await finish();
    if (target.kind !== "edit") throw new Error("expected edit");
    jj(sandbox.repo, "config", "set", "--repo", 'revset-aliases."immutable_heads()"', target.changeId);
    const result = await harness.experimental_call("create", createInput({ pathKey: "thr_a-2", restore: target }));
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.message).toContain("immutable");
    expect(workspaceNames(sandbox.repo)).not.toContain("bb-thr_a");
  });
});

describe("status and diff", () => {
  it("describes any jj workspace, snapshotting edits made since the last jj command", async () => {
    const watched: string[] = [];
    await harness.experimental_dispose();
    harness = makeHarness(sandbox.dataDir, watched);
    jj(sandbox.repo, "bookmark", "create", "base", "-r", "@-");
    writeFileSync(path.join(sandbox.repo, "README.md"), "hello\nworld\n");
    const status = await harness.experimental_call("status", { jjPath: null, path: path.join(sandbox.repo) });
    expect(status).toMatchObject({
      kind: "jj",
      name: "default",
      root: sandbox.repo,
      repoDir: path.join(sandbox.repo, ".jj", "repo"),
      stale: false,
      workingCopy: { description: "checkout work", bookmarks: [], empty: false, conflict: false },
      parents: [{ description: "first commit", bookmarks: ["base"] }],
      filesTruncated: false,
    });
    expect(status.kind === "jj" && status.files).toEqual([
      { path: "README.md", oldPath: null, status: "modified", conflict: false, added: 1, removed: 0 },
      { path: "work.txt", oldPath: null, status: "added", conflict: false, added: 1, removed: 0 },
    ]);
    expect(await harness.experimental_call("watch", { jjPath: null, path: sandbox.repo })).toEqual({
      repoDir: path.join(sandbox.repo, ".jj", "repo"),
    });
    expect(watched).toEqual([path.join(sandbox.repo, ".jj", "repo", "op_heads")]);
  });

  it("reports directories outside jj as not applicable", async () => {
    const plain = path.join(sandbox.dir, "plain");
    mkdirSync(plain);
    expect(await harness.experimental_call("status", { jjPath: null, path: plain })).toEqual({ kind: "none" });
    expect(await harness.experimental_call("diff", { jjPath: null, path: plain })).toEqual({ kind: "none" });
    expect(
      await harness.experimental_call("status", { jjPath: path.join(sandbox.dir, "no-jj"), path: sandbox.repo }),
    ).toEqual({ kind: "none" });
  });

  it("returns one patch per changed file, with renames and binaries", async () => {
    const created = await create();
    writeFileSync(path.join(created.path, "README.md"), "hello\nthere\n");
    jj(created.path, "file", "list");
    jj(created.path, "new");
    rmSync(path.join(created.path, "README.md"));
    writeFileSync(path.join(created.path, "README.md"), "hello\nthere\nagain\n");
    writeFileSync(path.join(created.path, "image.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
    mkdirSync(path.join(created.path, "docs"));
    writeFileSync(path.join(created.path, "docs", "guide.md"), "guide\n");
    const diff = await harness.experimental_call("diff", { jjPath: null, path: created.path });
    if (diff.kind !== "jj") throw new Error(diff.kind);
    expect(diff.truncated).toBe(false);
    expect(diff.files.map((file) => [file.path, file.status, file.added, file.removed, file.omitted])).toEqual([
      ["README.md", "modified", 1, 0, null],
      ["docs/guide.md", "added", 1, 0, null],
      ["image.bin", "added", 0, 0, "binary"],
    ]);
    expect(diff.files[0]!.patch).toContain("diff --git a/README.md b/README.md");
    expect(diff.files[0]!.patch).toContain("+again");
    expect(diff.files[1]!.patch).toContain("+guide");
    expect(diff.files[2]!.patch).toBeNull();

    jj(created.path, "new");
    jj(created.path, "file", "list");
    const renamedTo = path.join(created.path, "docs", "manual.md");
    writeFileSync(renamedTo, readFileSync(path.join(created.path, "docs", "guide.md")));
    rmSync(path.join(created.path, "docs", "guide.md"));
    const renamed = await harness.experimental_call("diff", { jjPath: null, path: created.path });
    if (renamed.kind !== "jj") throw new Error(renamed.kind);
    expect(renamed.files).toMatchObject([{ path: "docs/manual.md", oldPath: "docs/guide.md", status: "renamed" }]);
    expect(renamed.files[0]!.patch).toContain("rename from docs/guide.md");
  });

  it("falls back to the last snapshot when the working copy is stale", async () => {
    const created = await create();
    jj(created.path, "describe", "-m", "before");
    jj(sandbox.repo, "squash", "--from", "default@", "--into", '"bb-thr_a"@', "-m", "rewritten elsewhere");
    const status = await harness.experimental_call("status", { jjPath: null, path: created.path });
    expect(status).toMatchObject({ kind: "jj", stale: true, workingCopy: { description: "rewritten elsewhere" } });
  });
});

describe("targets", () => {
  it("lists local bookmarks, then remote ones, then unnamed mutable heads", async () => {
    const remote = path.join(sandbox.dir, "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    jj(sandbox.repo, "bookmark", "create", "main", "-r", "@-");
    jj(sandbox.repo, "git", "remote", "add", "origin", remote);
    jj(sandbox.repo, "git", "push", "-b", "main");
    jj(sandbox.repo, "bookmark", "create", "feature", "-r", "@");
    jj(sandbox.repo, "new", "main", "-m", "side idea");
    jj(sandbox.repo, "new", "main");
    await create();
    const { targets, truncated } = await harness.experimental_call("listTargets", { jjPath: null, path: sandbox.repo });
    expect(truncated).toBe(false);
    expect(targets.map((target) => [target.kind, target.name, target.revision.description])).toEqual([
      ["bookmark", "feature", "checkout work"],
      ["bookmark", "main", "first commit"],
      ["remote-bookmark", "main@origin", "first commit"],
      ["head", null, "side idea"],
    ]);
    expect(targets[2]!.revset).toBe("main@origin");
    expect(targets[3]!.revset).toBe(targets[3]!.revision.changeId);
    expect(targets[1]!.revision.immutable).toBe(true);
    expect(targets[3]!.revision.immutable).toBe(false);
  });

  it("resolves free-text revsets to exactly one revision", async () => {
    const one = await harness.experimental_call("resolveRevision", { jjPath: null, path: sandbox.repo, revset: "@-" });
    expect(one).toMatchObject({ status: "resolved", revset: "@-", revision: { description: "first commit" } });
    const many = await harness.experimental_call("resolveRevision", { jjPath: null, path: sandbox.repo, revset: "::@" });
    expect(many).toMatchObject({ status: "failed", message: expect.stringContaining("more than one") });
    const none = await harness.experimental_call("resolveRevision", { jjPath: null, path: sandbox.repo, revset: "none()" });
    expect(none).toMatchObject({ status: "failed", message: expect.stringContaining("no revision") });
    const bad = await harness.experimental_call("resolveRevision", { jjPath: null, path: sandbox.repo, revset: "nope(" });
    expect(bad).toMatchObject({ status: "failed" });
  });
});

describe("move @", () => {
  it("starts a new change on the target, keeping the current edits where they were", async () => {
    const created = await create();
    writeFileSync(path.join(created.path, "draft.txt"), "draft\n");
    const result = await harness.experimental_call("moveAt", {
      jjPath: null,
      path: created.path,
      revset: "default@",
      mode: "new",
    });
    expect(result).toMatchObject({ status: "moved" });
    expect(jjLog(created.path, "@-", "description.first_line()")).toBe("checkout work");
    expect(jjLog(created.path, "@", 'description ++ "|" ++ empty')).toBe("|true");
    expect(jjLog(created.path, 'description(exact:"") & files("draft.txt")', "empty")).toBe("false");
  });

  it("edits a mutable change and refuses immutable or ambiguous targets", async () => {
    const created = await create();
    const edited = await harness.experimental_call("moveAt", {
      jjPath: null,
      path: created.path,
      revset: "default@",
      mode: "edit",
    });
    expect(edited).toMatchObject({ status: "moved", workingCopy: { description: "checkout work" } });
    expect(readFileSync(path.join(created.path, "work.txt"), "utf8")).toBe("in progress\n");

    const immutable = await harness.experimental_call("moveAt", {
      jjPath: null,
      path: created.path,
      revset: "root()",
      mode: "edit",
    });
    expect(immutable).toMatchObject({ status: "failed", message: expect.stringContaining("immutable") });
    const ambiguous = await harness.experimental_call("moveAt", {
      jjPath: null,
      path: created.path,
      revset: "all()",
      mode: "new",
    });
    expect(ambiguous).toMatchObject({ status: "failed", message: expect.stringContaining("more than one") });
    expect(jjLog(created.path, "@", "description.first_line()")).toBe("checkout work");
  });
});
