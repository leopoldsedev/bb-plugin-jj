import { execFile, spawn } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { CommitSummary, ShortId } from "./contracts";

export { messageOf } from "./contracts";

const BASE_ARGS = ["--no-pager", "--color=never"];
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export class JjError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly missingBinary = false,
  ) {
    super(message);
    this.name = "JjError";
  }
}

interface JjOptions {
  cwd: string;
  signal?: AbortSignal | undefined;
  ignoreWorkingCopy?: boolean;
}

function jjArgs(args: string[], options: JjOptions): string[] {
  return [...BASE_ARGS, ...(options.ignoreWorkingCopy ? ["--ignore-working-copy"] : []), ...args];
}

function jjEnv(): NodeJS.ProcessEnv {
  return { ...process.env, JJ_PAGER: "" };
}

function missingBinaryError(jjPath: string | null): JjError {
  return new JjError(
    jjPath === null ? "jj is not installed on this machine (no `jj` on the daemon's PATH)." : `jj was not found at ${jjPath}.`,
    "",
    true,
  );
}

export function runJj(
  jjPath: string | null,
  args: string[],
  options: JjOptions,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      jjPath ?? "jj",
      jjArgs(args, options),
      {
        cwd: options.cwd,
        signal: options.signal,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
        env: jjEnv(),
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT" && !options.signal?.aborted) {
            reject(missingBinaryError(jjPath));
            return;
          }
          if (code === "ABORT_ERR" || options.signal?.aborted) {
            reject(error);
            return;
          }
          const detail = stderr.trim() || error.message;
          reject(new JjError(detail, stderr));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

export function parseJsonLine<T>(line: string, marker?: string): T | null {
  if (marker === undefined) return line.trim() === "" ? null : (JSON.parse(line) as T);
  const start = line.indexOf(marker);
  return start < 0 ? null : (JSON.parse(line.slice(start + marker.length)) as T);
}

export function parseJsonLines<T>(output: string, options: { skipInvalid?: boolean } = {}): T[] {
  const items: T[] = [];
  for (const line of output.split("\n")) {
    try {
      const item = parseJsonLine<T>(line);
      if (item !== null) items.push(item);
    } catch (error) {
      if (!options.skipInvalid) throw error;
    }
  }
  return items;
}

export async function runJjJsonLines<T>(jjPath: string | null, args: string[], options: JjOptions): Promise<T[]> {
  const { stdout } = await runJj(jjPath, args, options);
  return parseJsonLines<T>(stdout);
}

export async function streamJjJsonLines<T>(
  jjPath: string | null,
  args: string[],
  options: JjOptions & { limit: number; marker?: string },
): Promise<{ items: T[]; truncated: boolean }> {
  const child = spawn(jjPath ?? "jj", jjArgs(args, options), {
    cwd: options.cwd,
    signal: options.signal,
    stdio: ["ignore", "pipe", "pipe"],
    env: jjEnv(),
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (stderr.length < 64 * 1024) stderr += chunk;
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" && !options.signal?.aborted ? missingBinaryError(jjPath) : error);
    });
    child.on("close", (code) => resolve(code));
  });
  const items: T[] = [];
  let truncated = false;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const item = parseJsonLine<T>(line, options.marker);
      if (item === null) continue;
      if (items.length >= options.limit) {
        truncated = true;
        child.kill("SIGTERM");
        break;
      }
      items.push(item);
    }
  } finally {
    lines.close();
  }
  const code = await exit;
  if (!truncated && code !== 0) throw new JjError(stderr.trim() || `jj exited with code ${code}`, stderr);
  return { items, truncated };
}

export function isStaleError(error: unknown): boolean {
  return error instanceof JjError && /working copy is stale/i.test(error.stderr || error.message);
}

export function isMissingRevisionError(error: unknown): boolean {
  return error instanceof JjError && /doesn't exist|does not exist|not found/i.test(error.stderr || error.message);
}

export function isNoSuchWorkspaceError(error: unknown): boolean {
  return (
    error instanceof JjError &&
    /no such workspace|doesn't have a working-copy commit/i.test(error.stderr || error.message)
  );
}

export async function realpathOrResolved(value: string): Promise<string> {
  try {
    return await realpath(value);
  } catch {
    return path.resolve(value);
  }
}

export async function workspaceRoot(jjPath: string | null, cwd: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await runJj(jjPath, ["root"], { cwd, signal, ignoreWorkingCopy: true });
  const root = stdout.trim();
  if (root === "") throw new JjError("jj did not report a workspace root.", "");
  return realpathOrResolved(root);
}

export async function repoDirOf(workspaceRootPath: string): Promise<string> {
  const pointer = path.join(workspaceRootPath, ".jj", "repo");
  const info = await stat(pointer);
  if (info.isDirectory()) return realpathOrResolved(pointer);
  const target = (await readFile(pointer, "utf8")).trim();
  return realpathOrResolved(path.resolve(path.join(workspaceRootPath, ".jj"), target));
}

export interface WorkspaceEntry {
  name: string;
  root: string | null;
  current: boolean;
  shortId: ShortId;
  description: string;
}

const WORKSPACE_LIST_TEMPLATE = [
  '"{\\"name\\":" ++ json(name)',
  '",\\"root\\":" ++ if(self.root(), json(self.root()), "null")',
  '",\\"current\\":" ++ json(target.current_working_copy())',
  '",\\"shortId\\":" ++ json(target.change_id().shortest(8))',
  '",\\"description\\":" ++ json(target.description().first_line())',
  '"}\\n"',
].join(" ++ ");

export function parseWorkspaceEntries(output: string): WorkspaceEntry[] {
  return parseJsonLines<WorkspaceEntry>(output, { skipInvalid: true });
}

export async function listWorkspaceEntries(
  jjPath: string | null,
  cwd: string,
  signal?: AbortSignal,
): Promise<WorkspaceEntry[]> {
  const { stdout } = await runJj(jjPath, ["workspace", "list", "-T", WORKSPACE_LIST_TEMPLATE], {
    cwd,
    signal,
    ignoreWorkingCopy: true,
  });
  return Promise.all(
    parseWorkspaceEntries(stdout).map(async (entry) => ({
      ...entry,
      root: entry.root === null ? null : await realpathOrResolved(entry.root),
    })),
  );
}

export async function samePath(a: string | null, b: string | null): Promise<boolean> {
  if (a === null || b === null) return false;
  if (a === b) return true;
  try {
    const [left, right] = await Promise.all([stat(a), stat(b)]);
    return left.dev === right.dev && left.ino === right.ino;
  } catch {
    return false;
  }
}

export async function findEntryByRoot(entries: WorkspaceEntry[], root: string): Promise<WorkspaceEntry | undefined> {
  const matches = await Promise.all(entries.map((entry) => samePath(entry.root, root)));
  return entries[matches.indexOf(true)];
}

export async function currentWorkspace(
  jjPath: string | null,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ name: string; root: string; entries: WorkspaceEntry[] }> {
  const root = await workspaceRoot(jjPath, cwd, signal);
  const entries = await listWorkspaceEntries(jjPath, root, signal);
  const match = await findCurrentEntry(entries, root);
  if (match === undefined) throw new JjError(`Could not determine the jj workspace name of ${root}.`, "");
  return { name: match.name, root, entries };
}

export async function findCurrentEntry(entries: WorkspaceEntry[], root: string): Promise<WorkspaceEntry | undefined> {
  const current = entries.filter((entry) => entry.current);
  return current.length === 1 ? current[0] : findEntryByRoot(current.length > 0 ? current : entries, root);
}

export function commitSummaryTemplate(commit: string): string {
  return `"{\\"changeId\\":" ++ json(${commit}.change_id()) ++ ",\\"shortId\\":" ++ json(${commit}.change_id().shortest(8)) ++ ",\\"description\\":" ++ json(${commit}.description().first_line()) ++ "}"`;
}

export function describeRevisions(
  jjPath: string | null,
  cwd: string,
  revset: string,
  signal?: AbortSignal,
): Promise<CommitSummary[]> {
  const template = `${commitSummaryTemplate("self")} ++ "\\n"`;
  return runJjJsonLines<CommitSummary>(jjPath, ["log", "--no-graph", "-r", revset, "-T", template], {
    cwd,
    signal,
    ignoreWorkingCopy: true,
  });
}

export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
