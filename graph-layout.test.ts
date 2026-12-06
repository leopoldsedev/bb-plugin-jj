import { describe, expect, it } from "vitest";
import type { GraphCommit } from "./contracts";
import { layoutGraph } from "./ui/graph-layout";

function commit(commitId: string, parents: Array<string | [string, "elided"]>, missingParents = false): GraphCommit {
  return {
    commitId,
    commitIdShort: commitId,
    changeIdPrefix: commitId,
    changeIdRest: "",
    parents: parents.map((parent) =>
      typeof parent === "string" ? { commitId: parent, elided: false } : { commitId: parent[0], elided: true },
    ),
    missingParents,
    description: "",
    authorName: "",
    authorEmail: "",
    timestamp: "",
    localBookmarks: [],
    remoteBookmarks: [],
    localTags: [],
    remoteTags: [],
    workspaces: [],
    currentWorkingCopy: false,
    empty: false,
    conflict: false,
    divergent: false,
    immutable: false,
    root: false,
  };
}

describe("layoutGraph", () => {
  it("keeps a linear history in one lane", () => {
    const rows = layoutGraph([commit("c", ["b"]), commit("b", ["a"]), commit("a", [])]);
    expect(rows.map((row) => row.lane)).toEqual([0, 0, 0]);
    expect(rows.map((row) => row.width)).toEqual([1, 1, 1]);
  });

  it("branches and converges", () => {
    const rows = layoutGraph([commit("x", ["base"]), commit("y", ["base"]), commit("base", [])]);
    expect(rows.map((row) => row.lane)).toEqual([0, 1, 0]);
    expect(rows[1]!.bottom).toEqual([
      expect.objectContaining({ fromLane: 1, toLane: 0 }),
      expect.objectContaining({ fromLane: 0, toLane: 0 }),
    ]);
    expect(rows[2]!.top).toEqual([expect.objectContaining({ fromLane: 0, toLane: 0 })]);
  });

  it("draws merges into a new lane", () => {
    const rows = layoutGraph([commit("m", ["a", "b"]), commit("a", ["base"]), commit("b", ["base"]), commit("base", [])]);
    expect(rows[0]!.bottom).toEqual([
      expect.objectContaining({ fromLane: 0, toLane: 0 }),
      expect.objectContaining({ fromLane: 0, toLane: 1 }),
    ]);
    expect(rows.map((row) => row.lane)).toEqual([0, 0, 1, 0]);
  });

  it("marks elided edges as dashed", () => {
    const rows = layoutGraph([commit("top", [["bottom", "elided"]]), commit("bottom", [], true)]);
    expect(rows[0]!.bottom[0]).toEqual(expect.objectContaining({ dashed: true }));
    expect(rows[1]!.top[0]).toEqual(expect.objectContaining({ dashed: true }));
    expect(rows[1]!.missingStub).toBe(true);
  });
});
