import { describe, expect, it } from "vitest";
import { CommandError, parseConfiguredCommand, sanitizeLogArgs, tokenizeCommand } from "./graph-command";

describe("tokenizeCommand", () => {
  it("handles quotes and escapes", () => {
    expect(tokenizeCommand(`jj log -r 'all() | remote_bookmarks()' "a b" c\\ d ''`)).toEqual([
      "jj",
      "log",
      "-r",
      "all() | remote_bookmarks()",
      "a b",
      "c d",
      "",
    ]);
  });

  it("rejects shell syntax outside quotes", () => {
    expect(() => tokenizeCommand("jj log | head")).toThrow(CommandError);
    expect(() => tokenizeCommand("jj log 'oops")).toThrow(CommandError);
  });
});

describe("parseConfiguredCommand", () => {
  it("strips a leading jj", () => {
    expect(parseConfiguredCommand("jj lg")).toEqual(["lg"]);
    expect(parseConfiguredCommand("log -n 5")).toEqual(["log", "-n", "5"]);
  });

  it("rejects empty and flag-first commands", () => {
    expect(() => parseConfiguredCommand("jj")).toThrow(CommandError);
    expect(() => parseConfiguredCommand("jj --no-pager log")).toThrow(CommandError);
  });
});

describe("sanitizeLogArgs", () => {
  it("drops presentation flags and keeps revision selection", () => {
    expect(
      sanitizeLogArgs(["log", "-r", "::@", "-T", "builtin_log_oneline", "--no-graph", "-p", "--template=x", "-Tfoo", "-n", "20", "src"]),
    ).toEqual(["log", "-r", "::@", "-n", "20", "src"]);
  });

  it("requires a log subcommand", () => {
    expect(() => sanitizeLogArgs(["status"])).toThrow(CommandError);
  });
});
