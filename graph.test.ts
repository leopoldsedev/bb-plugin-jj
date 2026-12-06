import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import entry from "./host";
import { installJjConfig, jj } from "./test-utils";

let configDir: string;
let dir: string;
let repo: string;
let harness: ReturnType<typeof makeHarness>;

function makeHarness() {
  return experimental_createHostEntryHarness(entry, {
    experimental_paths: { dataDir: path.join(dir, "data"), tempDir: path.join(dir, "tmp") },
  });
}

function graph(args: string[], maxCommits = 100) {
  return harness.experimental_call("graph", { jjPath: null, path: repo, args, maxCommits });
}

beforeAll(() => {
  configDir = installJjConfig();
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "jjws-graph-")));
  repo = path.join(dir, "repo");
  jj(dir, "git", "init", repo);
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  jj(repo, "commit", "-m", "first");
  writeFileSync(path.join(repo, "a.txt"), "two\n");
  jj(repo, "commit", "-m", "second");
  jj(repo, "bookmark", "create", "feature", "-r", "@-");
  jj(repo, "tag", "set", "v1", "-r", "@--");
  jj(repo, "config", "set", "--repo", "aliases.lg", '["log", "-r", "all()"]');
  jj(repo, "workspace", "add", path.join(dir, "ws2"), "-r", "@--");
  harness = makeHarness();
});

afterAll(async () => {
  await harness.experimental_dispose();
  rmSync(dir, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});

describe("host graph", () => {
  it("expands aliases and returns commits with relationships", async () => {
    const result = await graph(["lg"]);
    const byDescription = new Map(result.commits.map((commit) => [commit.description, commit]));
    const second = byDescription.get("second")!;
    const first = byDescription.get("first")!;
    expect(second.localBookmarks).toEqual([{ name: "feature", synced: true, conflict: false }]);
    expect(second.parents).toEqual([{ commitId: first.commitId, elided: false }]);
    expect(first.localTags).toEqual([{ name: "v1", conflict: false }]);
    expect(first.remoteTags).toEqual([]);
    expect(second.localTags).toEqual([]);
    expect(result.commits.some((commit) => commit.currentWorkingCopy && commit.workspaces.includes("default"))).toBe(true);
    expect(result.commits.some((commit) => commit.workspaces.includes("ws2"))).toBe(true);
    expect(result.commits.at(-1)!.root).toBe(true);
    expect(result.truncated).toBe(false);
  });

  it("lists workspaces with their roots", async () => {
    const result = await graph(["log"]);
    expect(result.workspaces).toEqual([
      { name: "default", root: realpathSync(repo) },
      { name: "ws2", root: realpathSync(path.join(dir, "ws2")) },
    ]);
    expect(result.currentWorkspace).toBe("default");
    expect(result.workspaceRoot).toBe(realpathSync(repo));
  });

  it("reports the workspace it runs in as current", async () => {
    const result = await harness.experimental_call("graph", {
      jjPath: null,
      path: path.join(dir, "ws2"),
      args: ["log"],
      maxCommits: 100,
    });
    expect(result.currentWorkspace).toBe("ws2");
  });

  it("connects across elided revisions", async () => {
    const result = await graph(["log", "-r", "feature | root()"]);
    expect(result.commits).toHaveLength(2);
    expect(result.commits[0]!.parents).toEqual([{ commitId: result.commits[1]!.commitId, elided: true }]);
  });

  it("truncates at maxCommits", async () => {
    const result = await graph(["lg"], 2);
    expect(result.commits).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("rejects commands that are not jj log", async () => {
    await expect(graph(["status"])).rejects.toThrow(/neither `log` nor a configured jj alias/);
  });

  it("returns per-file git patches for a commit", async () => {
    const result = await graph(["log", "-r", "feature"], 10);
    const diff = await harness.experimental_call("commitDiff", {
      jjPath: null,
      path: repo,
      commitId: result.commits[0]!.commitId,
    });
    expect(diff.description).toBe("second");
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "a.txt", status: "modified", added: 1, removed: 1, omitted: null }),
    ]);
    expect(diff.files[0]!.patch).toContain("+two");
    expect(diff.truncated).toBe(false);
  });

  it("does not snapshot the working copy", async () => {
    writeFileSync(path.join(repo, "unsnapshotted.txt"), "x\n");
    const result = await graph(["log", "-r", "@"], 10);
    const diff = await harness.experimental_call("commitDiff", {
      jjPath: null,
      path: repo,
      commitId: result.commits[0]!.commitId,
    });
    expect(diff.files.map((file) => file.path)).not.toContain("unsnapshotted.txt");
    rmSync(path.join(repo, "unsnapshotted.txt"));
  });
});
