import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { BaseDescription, DiscoveredWorkspace, RestoreTarget } from "./contracts";
import {
  currentWorkspace,
  describeRevisions,
  isInside,
  isMissingRevisionError,
  isNoSuchWorkspaceError,
  isStaleError,
  JjError,
  listWorkspaceEntries,
  messageOf,
  realpathOrResolved,
  repoDirOf,
  runJj,
  runJjJsonLines,
  samePath,
  workspaceRoot,
  type WorkspaceEntry,
} from "./jj";
import { isManagedWorkspaceName, resolveBaseRevset, revsetSymbol } from "./settings";
import { copyWorktreeIncludeFiles, readDirectory, WORKTREE_INCLUDE_FILE_NAME } from "./worktree-include";

const SAFE_SEGMENT = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const MAX_SEGMENT_BYTES = 200;
const INCLUDE_TRANSCRIPT_LIMIT = 20;

export type ProgressSink = (entry: { type: "step" | "output"; text: string }) => void;

export class WorkspaceFailure extends Error {}

export function workspacesRoot(dataDir: string): string {
  return path.join(dataDir, "workspaces");
}

export function pathKeyRoot(dataDir: string, pathKey: string): string {
  if (pathKey === "." || pathKey === ".." || !SAFE_SEGMENT.test(pathKey) || path.basename(pathKey) !== pathKey) {
    throw new WorkspaceFailure("A workspace path key must be a single safe path segment.");
  }
  return path.join(workspacesRoot(dataDir), pathKey);
}

export function repoDirName(sourceRoot: string): string {
  const base = path.basename(sourceRoot.replace(/\/+$/u, "")) || "repo";
  if (
    base !== "." &&
    base !== ".." &&
    SAFE_SEGMENT.test(base) &&
    !base.endsWith(".") &&
    Buffer.byteLength(base, "utf8") <= MAX_SEGMENT_BYTES
  ) {
    return base;
  }
  const suffix = createHash("sha256").update(base, "utf8").digest("hex").slice(0, 16);
  const readable = base
    .normalize("NFKD")
    .replace(/\p{Mark}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "")
    .slice(0, MAX_SEGMENT_BYTES - suffix.length - 1);
  return `${readable || "repo"}-${suffix}`;
}

export function workspaceTargetPath(dataDir: string, pathKey: string, sourceRoot: string): string {
  return path.join(pathKeyRoot(dataDir, pathKey), repoDirName(sourceRoot));
}

function completionPath(target: string): string {
  return `${target}.completed`;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function readMarker(marker: string): Promise<string | null> {
  try {
    return (await fs.readFile(marker, "utf8")).trim();
  } catch {
    return null;
  }
}

function summarize(paths: string[]): string {
  const shown = paths.slice(0, INCLUDE_TRANSCRIPT_LIMIT).join(", ");
  return paths.length > INCLUDE_TRANSCRIPT_LIMIT ? `${shown}, and ${paths.length - INCLUDE_TRANSCRIPT_LIMIT} more` : shown;
}

export async function probe(args: { jjPath: string | null; sourcePath: string; signal?: AbortSignal }) {
  try {
    await runJj(args.jjPath, ["--version"], { cwd: args.sourcePath, signal: args.signal });
  } catch (error) {
    if (error instanceof JjError && error.missingBinary) {
      return { status: "unavailable", message: error.message } as const;
    }
    return { status: "unavailable", message: `jj could not run on this machine: ${messageOf(error)}` } as const;
  }
  try {
    await workspaceRoot(args.jjPath, args.sourcePath, args.signal);
  } catch {
    return {
      status: "unavailable",
      message: `The project checkout ${args.sourcePath} is not inside a jj repository. Run \`jj git init --colocate\` there first.`,
    } as const;
  }
  return { status: "available" } as const;
}

interface RepoContext {
  sourceRoot: string;
  checkoutName: string;
  entries: WorkspaceEntry[];
}

async function repoContext(jjPath: string | null, sourcePath: string, signal?: AbortSignal): Promise<RepoContext> {
  const { name, root, entries } = await currentWorkspace(jjPath, sourcePath, signal);
  return { sourceRoot: root, checkoutName: name, entries };
}

function isAdoptable(context: RepoContext, managedRoot: string, name: string, root: string | null): boolean {
  return (
    name !== context.checkoutName && !isManagedWorkspaceName(name) && (root === null || !isInside(managedRoot, root))
  );
}

function baseRevsetFor(context: RepoContext, template: string, parentWorkspace: string | null): string {
  const parent =
    parentWorkspace !== null && context.entries.some((entry) => entry.name === parentWorkspace) ? parentWorkspace : null;
  return resolveBaseRevset(template, { checkout: context.checkoutName, parent });
}

export async function describeBase(args: {
  jjPath: string | null;
  sourcePath: string;
  baseRevset: string;
  parentWorkspace: string | null;
  signal?: AbortSignal;
}): Promise<BaseDescription> {
  let revset = args.baseRevset;
  try {
    const context = await repoContext(args.jjPath, args.sourcePath, args.signal);
    revset = baseRevsetFor(context, args.baseRevset, args.parentWorkspace);
    const commits = await describeRevisions(args.jjPath, context.sourceRoot, revset, args.signal);
    if (commits.length !== 1) {
      return {
        status: "failed",
        revset,
        message:
          commits.length === 0
            ? `The base revset ${revset} resolves to no revision.`
            : `The base revset ${revset} resolves to ${commits.length} revisions; it must resolve to one.`,
      };
    }
    const [commit] = commits as [(typeof commits)[number]];
    return { status: "resolved", revset, changeId: commit.shortId, description: commit.description };
  } catch (error) {
    if (args.signal?.aborted) throw error;
    return { status: "failed", revset, message: messageOf(error) };
  }
}

export async function listAdoptable(args: {
  jjPath: string | null;
  sourcePath: string;
  dataDir: string;
  signal?: AbortSignal;
}): Promise<DiscoveredWorkspace[]> {
  const context = await repoContext(args.jjPath, args.sourcePath, args.signal);
  const managedRoot = await realpathOrResolved(workspacesRoot(args.dataDir));
  return context.entries
    .filter((entry) => isAdoptable(context, managedRoot, entry.name, entry.root))
    .map((entry) => ({ name: entry.name, path: entry.root, changeId: entry.shortId, description: entry.description }));
}

export async function resolveExisting(args: {
  jjPath: string | null;
  sourcePath: string;
  path: string;
  dataDir: string;
  signal?: AbortSignal;
}): Promise<{ status: "resolved"; path: string; name: string } | { status: "failed"; message: string }> {
  const fail = (message: string) => ({ status: "failed", message }) as const;
  if (!path.isAbsolute(args.path)) return fail(`${args.path} is not an absolute path.`);
  const context = await repoContext(args.jjPath, args.sourcePath, args.signal);
  const candidate = await realpathOrResolved(args.path);
  let root: string;
  try {
    root = await workspaceRoot(args.jjPath, candidate, args.signal);
  } catch {
    return fail(`${args.path} is not a jj workspace.`);
  }
  if (!(await samePath(root, candidate))) {
    return fail(`${args.path} is inside the jj workspace ${root}; select the workspace root.`);
  }
  const [ownRepo, theirRepo] = await Promise.all([repoDirOf(context.sourceRoot), repoDirOf(root)]);
  if (!(await samePath(ownRepo, theirRepo))) return fail(`${args.path} is a workspace of a different jj repository.`);
  let name: string;
  try {
    name = (await currentWorkspace(args.jjPath, root, args.signal)).name;
  } catch {
    return fail(`${args.path} is not a registered workspace of this repository.`);
  }
  if (!context.entries.some((entry) => entry.name === name)) {
    return fail(`${args.path} is not a registered workspace of this repository.`);
  }
  if (name === context.checkoutName) {
    return fail(`${args.path} is the project checkout itself; use the project checkout environment for it.`);
  }
  const managedRoot = await realpathOrResolved(workspacesRoot(args.dataDir));
  if (!isAdoptable(context, managedRoot, name, root)) {
    return fail(`${name} is a workspace that bb manages for another thread.`);
  }
  return { status: "resolved", path: root, name };
}

async function forgetWorkspaces(
  jjPath: string | null,
  cwd: string,
  names: string[],
  signal?: AbortSignal,
): Promise<void> {
  if (names.length === 0) return;
  try {
    await runJj(jjPath, ["workspace", "forget", ...names], { cwd, signal, ignoreWorkingCopy: true });
  } catch (error) {
    if (isNoSuchWorkspaceError(error)) return;
    throw error;
  }
}

async function removeTree(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
  await fs.rm(completionPath(target), { force: true });
}

async function removeDirectoryIfEmpty(directory: string): Promise<void> {
  const link = await fs.lstat(directory).then((stat) => stat.isSymbolicLink(), () => false);
  const real = link ? await fs.realpath(directory).catch(() => null) : directory;
  if (real !== null) {
    try {
      await fs.rmdir(real);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return;
      throw error;
    }
  }
  if (link) await fs.rm(directory, { force: true });
}

async function revisionArgs(
  jjPath: string | null,
  context: RepoContext,
  args: { baseRevset: string; target: string | null; parentWorkspace: string | null; restore: RestoreTarget | null },
  signal?: AbortSignal,
): Promise<{ revisions: string[]; label: string }> {
  if (args.restore === null && args.target !== null) return { revisions: [args.target], label: args.target };
  if (args.restore === null) {
    const revset = baseRevsetFor(context, args.baseRevset, args.parentWorkspace);
    return { revisions: [revset], label: revset };
  }
  const ids = args.restore.kind === "edit" ? [args.restore.changeId] : args.restore.parents;
  let found: { changeId: string; immutable: boolean }[];
  try {
    found = await runJjJsonLines(
      jjPath,
      [
        "log",
        "--no-graph",
        "-r",
        ids.map((id) => `present(${id})`).join(" | "),
        "-T",
        '"{\\"changeId\\":" ++ json(change_id) ++ ",\\"immutable\\":" ++ json(immutable) ++ "}\\n"',
      ],
      { cwd: context.sourceRoot, signal, ignoreWorkingCopy: true },
    );
  } catch (error) {
    throw new WorkspaceFailure(`Cannot restore the workspace: ${messageOf(error)}`);
  }
  const missing = ids.find((id) => !found.some((commit) => commit.changeId === id));
  if (missing !== undefined) {
    throw new WorkspaceFailure(
      `Cannot restore the workspace: change ${missing.slice(0, 12)}, which it was on, no longer exists (it was abandoned or squashed away).`,
    );
  }
  if (args.restore.kind === "edit" && found.some((commit) => commit.immutable)) {
    throw new WorkspaceFailure(
      `Cannot restore the workspace: change ${args.restore.changeId.slice(0, 12)} held its uncommitted edits but is now immutable, so it cannot be edited again. Start a new workspace on it instead.`,
    );
  }
  return { revisions: ids, label: ids.map((id) => id.slice(0, 12)).join(", ") };
}

export async function createWorkspace(args: {
  jjPath: string | null;
  sourcePath: string;
  dataDir: string;
  pathKey: string;
  workspaceName: string;
  baseRevset: string;
  target: string | null;
  parentWorkspace: string | null;
  restore: RestoreTarget | null;
  onProgress: ProgressSink;
  signal?: AbortSignal;
}): Promise<{ path: string; repoPath: string }> {
  const { jjPath, signal, onProgress } = args;
  const context = await repoContext(jjPath, args.sourcePath, signal);
  const target = workspaceTargetPath(args.dataDir, args.pathKey, context.sourceRoot);
  const marker = completionPath(target);

  const existing = context.entries.find((entry) => entry.name === args.workspaceName);
  if (
    existing !== undefined &&
    (await readMarker(marker)) === args.workspaceName &&
    (await samePath(existing.root, target)) &&
    (await exists(path.join(target, ".jj")))
  ) {
    return { path: target, repoPath: context.sourceRoot };
  }

  if (existing !== undefined || (await exists(target))) {
    onProgress({ type: "step", text: `Removing the workspace ${args.workspaceName} an earlier attempt left behind` });
    if (existing !== undefined) await forgetWorkspaces(jjPath, context.sourceRoot, [args.workspaceName], signal);
    await removeTree(target);
  }
  await fs.rm(marker, { force: true });

  const { revisions, label } = await revisionArgs(jjPath, context, args, signal);
  await fs.mkdir(path.dirname(target), { recursive: true });

  onProgress({ type: "step", text: `Creating jj workspace ${args.workspaceName} from ${label}` });
  const revisionFlags = revisions.flatMap((revision) => ["-r", revision]);
  try {
    const result = await runJj(jjPath, ["workspace", "add", "--name", args.workspaceName, ...revisionFlags, target], {
      cwd: context.sourceRoot,
      signal,
    });
    const output = result.stderr.trim();
    if (output !== "") onProgress({ type: "output", text: output });

    if (args.restore?.kind === "edit") {
      onProgress({ type: "step", text: `Checking out change ${args.restore.changeId.slice(0, 12)} with its edits` });
      const edited = await runJj(jjPath, ["edit", args.restore.changeId], { cwd: target, signal });
      const editOutput = edited.stderr.trim();
      if (editOutput !== "") onProgress({ type: "output", text: editOutput });
    }

    await copyIncludes({ jjPath, sourceRoot: context.sourceRoot, targetRoot: target, onProgress, signal });
    await fs.writeFile(marker, `${args.workspaceName}\n`, "utf8");
    onProgress({ type: "step", text: `Created jj workspace ${args.workspaceName}` });
    return { path: target, repoPath: context.sourceRoot };
  } catch (error) {
    await forgetWorkspaces(jjPath, context.sourceRoot, [args.workspaceName]).catch(() => undefined);
    await removeTree(target).catch(() => undefined);
    throw error;
  }
}

async function copyIncludes(args: {
  jjPath: string | null;
  sourceRoot: string;
  targetRoot: string;
  onProgress: ProgressSink;
  signal?: AbortSignal;
}): Promise<void> {
  let result;
  try {
    result = await copyWorktreeIncludeFiles(args);
  } catch (error) {
    if (args.signal?.aborted) throw error;
    args.onProgress({ type: "output", text: `Skipped ${WORKTREE_INCLUDE_FILE_NAME}: ${messageOf(error)}` });
    return;
  }
  if (!result.ran) return;
  for (const skipped of result.skipped.slice(0, INCLUDE_TRANSCRIPT_LIMIT)) {
    args.onProgress({ type: "output", text: `Skipped ${skipped}` });
  }
  if (result.skipped.length > INCLUDE_TRANSCRIPT_LIMIT) {
    args.onProgress({ type: "output", text: `Skipped ${result.skipped.length - INCLUDE_TRANSCRIPT_LIMIT} more file(s)` });
  }
  if (result.copied.length > 0) {
    args.onProgress({ type: "output", text: `Copied ${result.copied.length} file(s): ${summarize(result.copied)}` });
  }
  args.onProgress({
    type: "step",
    text: `Copied ${result.copied.length} file(s) from ${WORKTREE_INCLUDE_FILE_NAME}`,
  });
}

const STATE_TEMPLATE =
  '"{\\"changeId\\":" ++ json(change_id) ++ ",\\"empty\\":" ++ json(empty && !description) ++ ",\\"parents\\":" ++ json(parents.map(|c| c.change_id())) ++ "}\\n"';

interface WorkingCopyState {
  changeId: string;
  empty: boolean;
  parents: string[];
}

async function readState(
  jjPath: string | null,
  cwd: string,
  revset: string,
  options: { snapshot: boolean; signal?: AbortSignal },
): Promise<WorkingCopyState | null> {
  const [state] = await runJjJsonLines<WorkingCopyState>(jjPath, ["log", "--no-graph", "-r", revset, "-T", STATE_TEMPLATE], {
    cwd,
    signal: options.signal,
    ignoreWorkingCopy: !options.snapshot,
  });
  return state ?? null;
}

async function snapshotState(jjPath: string | null, workspacePath: string, signal?: AbortSignal) {
  try {
    return await readState(jjPath, workspacePath, "@", { snapshot: true, signal });
  } catch (error) {
    if (!isStaleError(error)) throw error;
    await runJj(jjPath, ["workspace", "update-stale"], { cwd: workspacePath, signal });
    return readState(jjPath, workspacePath, "@", { snapshot: true, signal });
  }
}

function targetFromState(state: WorkingCopyState | null): RestoreTarget | null {
  if (state === null) return null;
  if (state.empty && state.parents.length > 0) return { kind: "new", parents: state.parents };
  return { kind: "edit", changeId: state.changeId };
}

export async function prepareRemoval(args: {
  jjPath: string | null;
  path: string;
  workspaceName: string;
  repoPath: string | null;
  signal?: AbortSignal;
}): Promise<RestoreTarget | null> {
  if (await exists(path.join(args.path, ".jj"))) {
    try {
      return targetFromState(await snapshotState(args.jjPath, args.path, args.signal));
    } catch (error) {
      if (isNoSuchWorkspaceError(error)) return null;
      throw error;
    }
  }
  if (args.repoPath === null || !(await exists(args.repoPath))) return null;
  try {
    return targetFromState(
      await readState(args.jjPath, args.repoPath, `${revsetSymbol(args.workspaceName)}@`, {
        snapshot: false,
        signal: args.signal,
      }),
    );
  } catch (error) {
    if (isMissingRevisionError(error) || isNoSuchWorkspaceError(error)) return null;
    throw error;
  }
}

async function childDirectories(directory: string): Promise<string[]> {
  return (await readDirectory(directory))
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(directory, entry.name));
}

export async function removeWorkspace(args: {
  jjPath: string | null;
  dataDir: string;
  pathKey: string;
  path: string | null;
  workspaceName: string | null;
  repoPath: string | null;
  onProgress: ProgressSink;
  signal?: AbortSignal;
}): Promise<void> {
  const { jjPath, signal } = args;
  const keyRoot = pathKeyRoot(args.dataDir, args.pathKey);
  const realKeyRoot = await realpathOrResolved(keyRoot);
  const targets = args.path === null ? await childDirectories(keyRoot) : [args.path];
  const realTargets = await Promise.all(targets.map((target) => realpathOrResolved(target)));

  let repoCwd: string | null = null;
  for (const candidate of [args.repoPath, ...targets]) {
    if (candidate !== null && (await exists(path.join(candidate, ".jj")))) {
      repoCwd = candidate;
      break;
    }
  }

  if (repoCwd !== null) {
    const entries = await listWorkspaceEntries(jjPath, repoCwd, signal);
    const owned = entries
      .filter((entry) => {
        const named =
          args.workspaceName === null ? isManagedWorkspaceName(entry.name) : entry.name === args.workspaceName;
        if (!named) return false;
        if (entry.root === null) return args.workspaceName !== null;
        return isInside(realKeyRoot, entry.root) || realTargets.includes(entry.root);
      })
      .map((entry) => entry.name);
    if (owned.length > 0) {
      args.onProgress({ type: "step", text: `Forgetting jj workspace ${owned.join(", ")}` });
      await forgetWorkspaces(jjPath, repoCwd, owned, signal);
    }
  }

  for (const [index, target] of targets.entries()) {
    signal?.throwIfAborted();
    if (!isInside(realKeyRoot, realTargets[index]!)) {
      throw new WorkspaceFailure(`Refusing to delete ${target}: it is outside this plugin's workspace directory.`);
    }
    args.onProgress({ type: "step", text: `Deleting ${target}` });
    await removeTree(target);
  }
  await removeDirectoryIfEmpty(keyRoot);
}
