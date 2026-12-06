import type {
  ChangeSummary,
  CommitDiff,
  DiffFile,
  FileChange,
  JjDiff,
  JjStatus,
  MoveMode,
  MoveResult,
  ResolvedRevision,
  Revision,
  Target,
  TargetList,
} from "./contracts";
import {
  currentWorkspace,
  isStaleError,
  JjError,
  messageOf,
  repoDirOf,
  runJj,
  runJjJsonLines,
  workspaceRoot,
} from "./jj";
import { revsetSymbol } from "./settings";

const MAX_TARGETS = 500;
const MAX_HEADS = 200;
const MAX_STATUS_FILES = 1000;
const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_DIFF_BYTES = 8 * 1024 * 1024;

export const HEADS_REVSET =
  'heads(mutable()) ~ bookmarks() ~ (working_copies() & empty() & description(exact:""))';

function revisionTemplate(commit: string): string {
  return [
    '"{\\"changeId\\":" ++ json(' + commit + ".change_id())",
    '",\\"shortId\\":" ++ json(' + commit + ".change_id().shortest(8))",
    '",\\"description\\":" ++ json(' + commit + ".description().first_line())",
    '",\\"immutable\\":" ++ json(' + commit + ".immutable())",
    '",\\"workingCopy\\":" ++ json(' + commit + ".current_working_copy())",
    '"}"',
  ].join(" ++ ");
}

function changeTemplate(commit: string): string {
  return [
    '"{\\"changeId\\":" ++ json(' + commit + ".change_id())",
    '",\\"shortId\\":" ++ json(' + commit + ".change_id().shortest(8))",
    '",\\"description\\":" ++ json(' + commit + ".description().first_line())",
    '",\\"bookmarks\\":[" ++ ' + commit + '.local_bookmarks().map(|b| json(b.name())).join(",") ++ "]"',
    '",\\"remoteBookmarks\\":[" ++ ' +
      commit +
      '.remote_bookmarks().filter(|b| b.remote() != "git" && !b.synced()).map(|b| "{\\"name\\":" ++ json(b.name()) ++ ",\\"remote\\":" ++ json(b.remote()) ++ "}").join(",") ++ "]"',
    '",\\"empty\\":" ++ json(' + commit + ".empty())",
    '",\\"conflict\\":" ++ json(' + commit + ".conflict())",
    '"}"',
  ].join(" ++ ");
}

const FILES_TEMPLATE =
  '"[" ++ self.diff().files().map(|f| "{\\"path\\":" ++ json(f.path()) ++ ",\\"source\\":" ++ json(f.source().path()) ++ ",\\"status\\":" ++ json(f.status()) ++ ",\\"conflict\\":" ++ json(f.target().conflict()) ++ "}").join(",") ++ "]"';

const STATS_TEMPLATE =
  '"[" ++ self.diff().stat().files().map(|s| "{\\"path\\":" ++ json(s.path()) ++ ",\\"added\\":" ++ s.lines_added() ++ ",\\"removed\\":" ++ s.lines_removed() ++ "}").join(",") ++ "]"';

const STATUS_TEMPLATE = [
  '"{\\"workingCopy\\":" ++ ' + changeTemplate("self"),
  '",\\"parents\\":[" ++ self.parents().map(|c| ' + changeTemplate("c") + ').join(",") ++ "]"',
  '",\\"files\\":" ++ ' + FILES_TEMPLATE,
  '",\\"stats\\":" ++ ' + STATS_TEMPLATE,
  '"}\\n"',
].join(" ++ ");

const COMMIT_FILES_TEMPLATE = [
  '"{\\"description\\":" ++ json(description)',
  '",\\"files\\":" ++ ' + FILES_TEMPLATE,
  '",\\"stats\\":" ++ ' + STATS_TEMPLATE,
  '"}\\n"',
].join(" ++ ");

const BOOKMARK_TEMPLATE = [
  '"{\\"name\\":" ++ json(name)',
  '",\\"remote\\":" ++ if(remote, json(remote), "null")',
  '",\\"revision\\":" ++ if(normal_target, ' + revisionTemplate("normal_target") + ', "null")',
  '"}\\n"',
].join(" ++ ");

const RESOLVE_TEMPLATE = '"{\\"commitId\\":" ++ json(commit_id) ++ ",\\"revision\\":" ++ ' + revisionTemplate("self") + ' ++ "}\\n"';

interface RawFile {
  path: string;
  source: string;
  status: string;
  conflict: boolean;
}

type RawChange = Omit<ChangeSummary, "bookmarks"> & {
  bookmarks: string[];
  remoteBookmarks: { name: string; remote: string }[];
};

interface RawStatus {
  workingCopy: RawChange;
  parents: RawChange[];
  files: RawFile[];
  stats: { path: string; added: number; removed: number }[];
}

function changeSummary({ remoteBookmarks, bookmarks, ...change }: RawChange): ChangeSummary {
  return { ...change, bookmarks: [...bookmarks, ...remoteBookmarks.map(({ name, remote }) => `${name}@${remote}`)] };
}

interface Options {
  signal?: AbortSignal;
}

export function isNotJjWorkspaceError(error: unknown): boolean {
  return error instanceof JjError && (error.missingBinary || /no jj repo/i.test(error.stderr || error.message));
}

async function rootOrNull(jjPath: string | null, path: string, signal?: AbortSignal): Promise<string | null> {
  try {
    return await workspaceRoot(jjPath, path, signal);
  } catch (error) {
    if (isNotJjWorkspaceError(error)) return null;
    throw error;
  }
}

function fileStatus(status: string): FileChange["status"] {
  switch (status) {
    case "added":
    case "removed":
    case "renamed":
    case "copied":
      return status;
    default:
      return "modified";
  }
}

function fileChanges(raw: Pick<RawStatus, "files" | "stats">): FileChange[] {
  const stats = new Map(raw.stats.map((entry) => [entry.path, entry]));
  return raw.files.map((file) => {
    const status = fileStatus(file.status);
    const stat = stats.get(file.path);
    return {
      path: file.path,
      oldPath: status === "renamed" || status === "copied" ? file.source : null,
      status,
      conflict: file.conflict,
      added: stat?.added ?? 0,
      removed: stat?.removed ?? 0,
    };
  });
}

async function readRawStatus(
  jjPath: string | null,
  root: string,
  signal?: AbortSignal,
): Promise<{ raw: RawStatus; stale: boolean }> {
  const args = ["log", "--no-graph", "-r", "@", "-T", STATUS_TEMPLATE];
  try {
    const [raw] = await runJjJsonLines<RawStatus>(jjPath, args, { cwd: root, signal });
    if (raw === undefined) throw new JjError("The workspace has no working-copy commit.", "");
    return { raw, stale: false };
  } catch (error) {
    if (!isStaleError(error)) throw error;
    const [raw] = await runJjJsonLines<RawStatus>(jjPath, args, { cwd: root, signal, ignoreWorkingCopy: true });
    if (raw === undefined) throw new JjError("The workspace has no working-copy commit.", "");
    return { raw, stale: true };
  }
}

export async function readStatus(jjPath: string | null, path: string, options: Options = {}): Promise<JjStatus> {
  const root = await rootOrNull(jjPath, path, options.signal);
  if (root === null) return { kind: "none" };
  const { raw, stale } = await readRawStatus(jjPath, root, options.signal);
  const [{ name }, repoDir] = await Promise.all([currentWorkspace(jjPath, root, options.signal), repoDirOf(root)]);
  const files = fileChanges(raw);
  return {
    kind: "jj",
    name,
    root,
    repoDir,
    stale,
    workingCopy: changeSummary(raw.workingCopy),
    parents: raw.parents.map(changeSummary),
    files: files.slice(0, MAX_STATUS_FILES),
    filesTruncated: files.length > MAX_STATUS_FILES,
  };
}

function splitPatches(output: string): string[] {
  const chunks: string[] = [];
  const pattern = /^diff --git /gm;
  let start: number | null = null;
  for (const match of output.matchAll(pattern)) {
    if (start !== null) chunks.push(output.slice(start, match.index));
    start = match.index;
  }
  if (start !== null) chunks.push(output.slice(start));
  return chunks;
}

function matchPatches(files: FileChange[], chunks: string[]): (string | null)[] {
  const byHeader = new Map<string, string>();
  for (const chunk of chunks) {
    const header = chunk.slice(0, chunk.indexOf("\n") === -1 ? chunk.length : chunk.indexOf("\n"));
    byHeader.set(header, chunk);
  }
  const ordered = chunks.length === files.length;
  return files.map((file, index) => {
    const header = `diff --git a/${file.oldPath ?? file.path} b/${file.path}`;
    return byHeader.get(header) ?? (ordered ? (chunks[index] ?? null) : null);
  });
}

function isBinaryPatch(patch: string): boolean {
  return /^(Binary files .* differ|GIT binary patch)$/m.test(patch);
}

export async function readDiff(jjPath: string | null, path: string, options: Options = {}): Promise<JjDiff> {
  const root = await rootOrNull(jjPath, path, options.signal);
  if (root === null) return { kind: "none" };
  const { raw } = await readRawStatus(jjPath, root, options.signal);
  const { files, truncated } = await withPatches(jjPath, root, raw.workingCopy.changeId, fileChanges(raw), options.signal);
  return { kind: "jj", root, changeId: raw.workingCopy.changeId, files, truncated };
}

interface RawCommitFiles extends Pick<RawStatus, "files" | "stats"> {
  description: string;
}

export async function readCommitDiff(
  jjPath: string | null,
  path: string,
  commitId: string,
  options: Options = {},
): Promise<CommitDiff> {
  const root = await workspaceRoot(jjPath, path, options.signal);
  const [raw] = await runJjJsonLines<RawCommitFiles>(jjPath, ["log", "--no-graph", "-r", commitId, "-T", COMMIT_FILES_TEMPLATE], {
    cwd: root,
    signal: options.signal,
    ignoreWorkingCopy: true,
  });
  if (raw === undefined) throw new JjError(`Commit ${commitId} was not found.`, "");
  const changes = fileChanges(raw);
  const listed = changes.slice(0, MAX_STATUS_FILES);
  const { files, truncated } = await withPatches(jjPath, root, commitId, listed, options.signal);
  return {
    commitId,
    description: raw.description.trimEnd(),
    files,
    truncated: truncated || changes.length > listed.length,
  };
}

async function withPatches(
  jjPath: string | null,
  root: string,
  revision: string,
  changes: FileChange[],
  signal: AbortSignal | undefined,
): Promise<{ files: DiffFile[]; truncated: boolean }> {
  let output: string | null = null;
  try {
    output = (
      await runJj(jjPath, ["diff", "--git", "-r", revision], {
        cwd: root,
        signal,
        ignoreWorkingCopy: true,
      })
    ).stdout;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!/maxBuffer/i.test(messageOf(error))) throw error;
  }
  const patches = output === null ? changes.map(() => null) : matchPatches(changes, splitPatches(output));
  let budget = MAX_DIFF_BYTES;
  let truncated = output === null;
  const files: DiffFile[] = changes.map((change, index) => {
    const patch = patches[index] ?? null;
    if (patch === null) return { ...change, patch: null, omitted: output === null ? "too-large" : null };
    if (isBinaryPatch(patch)) return { ...change, patch: null, omitted: "binary" };
    const size = Buffer.byteLength(patch, "utf8");
    if (size > MAX_PATCH_BYTES) return { ...change, patch: null, omitted: "too-large" };
    if (size > budget) {
      truncated = true;
      return { ...change, patch: null, omitted: "too-large" };
    }
    budget -= size;
    return { ...change, patch, omitted: null };
  });
  return { files, truncated };
}

interface RawBookmark {
  name: string;
  remote: string | null;
  revision: Revision | null;
}

export async function listTargets(jjPath: string | null, path: string, options: Options = {}): Promise<TargetList> {
  const root = await workspaceRoot(jjPath, path, options.signal);
  const [bookmarks, heads] = await Promise.all([
    runJjJsonLines<RawBookmark>(jjPath, ["bookmark", "list", "--all-remotes", "-T", BOOKMARK_TEMPLATE], {
      cwd: root,
      signal: options.signal,
      ignoreWorkingCopy: true,
    }),
    runJjJsonLines<Revision>(
      jjPath,
      ["log", "--no-graph", "-n", String(MAX_HEADS + 1), "-r", HEADS_REVSET, "-T", `${revisionTemplate("self")} ++ "\\n"`],
      { cwd: root, signal: options.signal, ignoreWorkingCopy: true },
    ),
  ]);
  const local: Target[] = [];
  const remote: Target[] = [];
  for (const bookmark of bookmarks) {
    if (bookmark.revision === null || bookmark.remote === "git") continue;
    if (bookmark.remote === null) {
      local.push({ kind: "bookmark", name: bookmark.name, revset: revsetSymbol(bookmark.name), revision: bookmark.revision });
    } else {
      remote.push({
        kind: "remote-bookmark",
        name: `${bookmark.name}@${bookmark.remote}`,
        revset: `${revsetSymbol(bookmark.name)}@${revsetSymbol(bookmark.remote)}`,
        revision: bookmark.revision,
      });
    }
  }
  const headTargets: Target[] = heads
    .slice(0, MAX_HEADS)
    .map((revision) => ({ kind: "head", name: null, revset: revision.changeId, revision }));
  const targets = [...local, ...remote, ...headTargets];
  return {
    targets: targets.slice(0, MAX_TARGETS),
    truncated: targets.length > MAX_TARGETS || heads.length > MAX_HEADS,
  };
}

async function resolveOne(
  jjPath: string | null,
  cwd: string,
  revset: string,
  options: { signal?: AbortSignal; snapshot: boolean },
): Promise<{ status: "resolved"; commitId: string; revision: Revision } | { status: "failed"; message: string }> {
  let found: { commitId: string; revision: Revision }[];
  try {
    found = await runJjJsonLines(jjPath, ["log", "--no-graph", "-n", "2", "-r", revset, "-T", RESOLVE_TEMPLATE], {
      cwd,
      signal: options.signal,
      ignoreWorkingCopy: !options.snapshot,
    });
  } catch (error) {
    if (options.signal?.aborted || !(error instanceof JjError) || error.missingBinary) throw error;
    return { status: "failed", message: messageOf(error) };
  }
  if (found.length === 0) return { status: "failed", message: `${revset} resolves to no revision.` };
  if (found.length > 1) return { status: "failed", message: `${revset} resolves to more than one revision; pick one.` };
  return { status: "resolved", ...found[0]! };
}

export async function resolveRevision(
  jjPath: string | null,
  path: string,
  revset: string,
  options: Options = {},
): Promise<ResolvedRevision> {
  const root = await workspaceRoot(jjPath, path, options.signal);
  const resolved = await resolveOne(jjPath, root, revset, { signal: options.signal, snapshot: false });
  return resolved.status === "resolved"
    ? { status: "resolved", revset, revision: resolved.revision }
    : { status: "failed", revset, message: resolved.message };
}

export async function moveWorkingCopy(
  jjPath: string | null,
  path: string,
  revset: string,
  mode: MoveMode,
  options: Options = {},
): Promise<MoveResult> {
  const root = await rootOrNull(jjPath, path, options.signal);
  if (root === null) return { status: "failed", message: `${path} is not inside a jj workspace.` };
  let resolved;
  try {
    resolved = await resolveOne(jjPath, root, revset, { signal: options.signal, snapshot: true });
  } catch (error) {
    if (isStaleError(error)) {
      return {
        status: "failed",
        message: "The working copy is stale. Run `jj workspace update-stale` in the workspace, then try again.",
      };
    }
    throw error;
  }
  if (resolved.status === "failed") return resolved;
  const { revision, commitId } = resolved;
  if (mode === "edit" && revision.immutable) {
    return {
      status: "failed",
      message: `${shortText(revision)} is immutable, so it cannot be edited. Start a new change on it instead.`,
    };
  }
  if (!(mode === "edit" && revision.workingCopy)) {
    try {
      await runJj(jjPath, mode === "new" ? ["new", commitId] : ["edit", commitId], {
        cwd: root,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted || !(error instanceof JjError) || error.missingBinary) throw error;
      return { status: "failed", message: messageOf(error) };
    }
  }
  const [current] = await runJjJsonLines<Revision>(
    jjPath,
    ["log", "--no-graph", "-r", "@", "-T", `${revisionTemplate("self")} ++ "\\n"`],
    { cwd: root, signal: options.signal, ignoreWorkingCopy: true },
  );
  if (current === undefined) throw new JjError("The workspace has no working-copy commit.", "");
  return {
    status: "moved",
    workingCopy: { changeId: current.changeId, shortId: current.shortId, description: current.description },
  };
}

function shortText(revision: Revision): string {
  return `${revision.shortId.prefix}${revision.shortId.rest}`;
}
