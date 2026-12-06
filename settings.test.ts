import { describe, expect, it } from "vitest";
import {
  baseRevsetSettingSchema,
  isManagedWorkspaceName,
  jjPathSettingSchema,
  normalizeJjPath,
  parseWorkspaceRecord,
  resolveBaseRevset,
  managedWorkspaceName,
} from "./settings";
import { jjCheckoutInputsSchema, jjWorkspaceInputsSchema } from "./inputs";

describe("inputs", () => {
  it("defaults to a new workspace", () => {
    expect(jjWorkspaceInputsSchema.parse(undefined)).toEqual({ kind: "new" });
    expect(jjWorkspaceInputsSchema.parse({})).toEqual({ kind: "new" });
    expect(jjWorkspaceInputsSchema.parse({ kind: "new" })).toEqual({ kind: "new" });
  });

  it("accepts an existing workspace path", () => {
    expect(jjWorkspaceInputsSchema.parse({ kind: "existing", path: "/w/mine" })).toEqual({
      kind: "existing",
      path: "/w/mine",
    });
  });

  it("accepts an optional start target for a new workspace", () => {
    expect(jjWorkspaceInputsSchema.parse({ kind: "new", target: " main@origin " })).toEqual({
      kind: "new",
      target: "main@origin",
    });
    expect(jjWorkspaceInputsSchema.parse({ target: "trunk()" })).toEqual({ kind: "new", target: "trunk()" });
  });

  it("rejects unknown shapes", () => {
    for (const value of [
      { kind: "existing" },
      { kind: "existing", path: "" },
      { kind: "existing", path: "/w/mine", target: "main" },
      { kind: "new", target: "  " },
      { kind: "new", baseRevset: "main" },
      { revset: "main" },
      { kind: "other" },
      "new",
    ]) {
      expect(jjWorkspaceInputsSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });
});

describe("jj checkout inputs", () => {
  it("defaults to the current working copy", () => {
    expect(jjCheckoutInputsSchema.parse(undefined)).toEqual({ kind: "current" });
    expect(jjCheckoutInputsSchema.parse({})).toEqual({ kind: "current" });
  });

  it("accepts a new change on a target or editing a target", () => {
    expect(jjCheckoutInputsSchema.parse({ kind: "new", target: " main " })).toEqual({ kind: "new", target: "main" });
    expect(jjCheckoutInputsSchema.parse({ kind: "edit", target: "xyz" })).toEqual({ kind: "edit", target: "xyz" });
  });

  it("rejects incomplete or unknown shapes", () => {
    for (const value of [
      { kind: "new" },
      { kind: "edit", target: "" },
      { kind: "current", target: "main" },
      { kind: "existing", path: "/x" },
      { target: "main" },
    ]) {
      expect(jjCheckoutInputsSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });
});

describe("settings", () => {
  it("validates the base revset", () => {
    expect(baseRevsetSettingSchema.safeParse("{checkout}@-").success).toBe(true);
    expect(baseRevsetSettingSchema.safeParse("   ").success).toBe(false);
  });

  it("accepts an empty or absolute jj path only", () => {
    expect(jjPathSettingSchema.safeParse("").success).toBe(true);
    expect(jjPathSettingSchema.safeParse("/usr/local/bin/jj").success).toBe(true);
    expect(jjPathSettingSchema.safeParse("bin/jj").success).toBe(false);
    expect(normalizeJjPath("")).toBeNull();
    expect(normalizeJjPath("  ")).toBeNull();
    expect(normalizeJjPath(undefined)).toBeNull();
    expect(normalizeJjPath(" /opt/jj ")).toBe("/opt/jj");
  });
});

describe("placeholders", () => {
  it("substitutes workspace names, quoting them when needed", () => {
    expect(resolveBaseRevset("{checkout}@-", { checkout: "default", parent: null })).toBe("default@-");
    expect(resolveBaseRevset("{parent}@", { checkout: "default", parent: "bb-thr_1" })).toBe("bb-thr_1@");
    expect(resolveBaseRevset("{checkout}@-", { checkout: "ws-", parent: null })).toBe('"ws-"@-');
    expect(resolveBaseRevset("{parent}@ | {checkout}@", { checkout: "main ws", parent: null })).toBe(
      '"main ws"@ | "main ws"@',
    );
  });

  it("leaves plain revsets alone", () => {
    expect(resolveBaseRevset("trunk()", { checkout: "default", parent: "bb-x" })).toBe("trunk()");
  });
});

describe("names and records", () => {
  it("derives the managed workspace name from the thread id", () => {
    expect(managedWorkspaceName("thr_abc")).toBe("bb-thr_abc");
    expect(isManagedWorkspaceName("bb-thr_abc")).toBe(true);
    expect(isManagedWorkspaceName("default")).toBe(false);
  });

  it("parses stored records defensively", () => {
    const record = {
      workspaceName: "bb-thr_1",
      repoPath: "/repo",
      hostId: "host-a",
      adopted: false,
      restore: { kind: "edit", changeId: "qpvuntsm" },
    };
    expect(parseWorkspaceRecord(record)).toEqual(record);
    expect(parseWorkspaceRecord({ ...record, restore: { kind: "edit", changeId: "abc123" } })).toEqual({
      ...record,
      restore: null,
    });
    expect(parseWorkspaceRecord({ ...record, hostId: "" })).toBeNull();
    expect(parseWorkspaceRecord(null)).toBeNull();
  });

  it("reads records written by other plugin versions", () => {
    const record = {
      workspaceName: "bb-thr_1",
      repoPath: "/repo",
      hostId: "host-a",
      adopted: false,
      restore: { kind: "edit", changeId: "qpvuntsm" },
    };
    expect(parseWorkspaceRecord({ ...record, addedLater: 1, restore: { ...record.restore, note: "x" } })).toEqual(
      record,
    );
    expect(parseWorkspaceRecord({ ...record, restore: { kind: "detached", commitId: "abc" } })).toEqual({
      ...record,
      restore: null,
    });
  });
});
