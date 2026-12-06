import { constants as fsConstants, type Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import { isInside, messageOf, runJjJsonLines } from "./jj";

export const WORKTREE_INCLUDE_FILE_NAME = ".worktreeinclude";
const SKIPPED_DIRECTORIES = new Set([".jj", ".git"]);

function hasPattern(contents: string): boolean {
  return contents
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith("#"));
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
}

function toPosix(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

async function readIncludeFile(sourceRoot: string): Promise<string | null> {
  try {
    return await fs.readFile(path.join(sourceRoot, WORKTREE_INCLUDE_FILE_NAME), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function trackedFiles(jjPath: string | null, sourceRoot: string, signal?: AbortSignal): Promise<Set<string>> {
  const paths = await runJjJsonLines<string>(jjPath, ["file", "list", "-T", 'json(path) ++ "\\n"'], {
    cwd: sourceRoot,
    signal,
    ignoreWorkingCopy: true,
  });
  return new Set(paths.map((filePath) => toPosix(path.relative(sourceRoot, path.resolve(sourceRoot, filePath)))));
}

export async function readDirectory(directory: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
}

async function collect(
  sourceRoot: string,
  relativeDir: string,
  matcher: Ignore,
  matchAll: boolean,
  out: string[],
  signal?: AbortSignal,
): Promise<void> {
  for (const entry of await readDirectory(path.join(sourceRoot, relativeDir))) {
    signal?.throwIfAborted();
    if (relativeDir === "" && SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const relative = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      await collect(sourceRoot, relative, matcher, matchAll || matcher.ignores(`${relative}/`), out, signal);
    } else if (matchAll || matcher.ignores(relative)) {
      out.push(relative);
    }
  }
}

export async function listIncludedFiles(args: {
  jjPath: string | null;
  sourceRoot: string;
  contents: string;
  signal?: AbortSignal;
}): Promise<string[]> {
  const candidates: string[] = [];
  await collect(args.sourceRoot, "", ignore().add(args.contents), false, candidates, args.signal);
  if (candidates.length === 0) return [];
  const tracked = await trackedFiles(args.jjPath, args.sourceRoot, args.signal);
  return candidates.filter((candidate) => !tracked.has(candidate)).sort();
}

export async function copyWorktreeIncludeFiles(args: {
  jjPath: string | null;
  sourceRoot: string;
  targetRoot: string;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; copied: string[]; skipped: string[] }> {
  const contents = await readIncludeFile(args.sourceRoot);
  if (contents === null || !hasPattern(contents)) return { ran: false, copied: [], skipped: [] };

  const relativePaths = await listIncludedFiles({
    jjPath: args.jjPath,
    sourceRoot: args.sourceRoot,
    contents,
    signal: args.signal,
  });
  if (relativePaths.length === 0) return { ran: true, copied: [], skipped: [] };

  let targetRealPath: string;
  try {
    targetRealPath = await fs.realpath(args.targetRoot);
  } catch (error) {
    return { ran: true, copied: [], skipped: [`${args.targetRoot}: ${messageOf(error)}`] };
  }

  const copied: string[] = [];
  const skipped: string[] = [];
  for (const relativePath of relativePaths) {
    args.signal?.throwIfAborted();
    const sourceFile = path.join(args.sourceRoot, relativePath);
    const targetFile = path.join(targetRealPath, relativePath);
    try {
      if ((await fs.lstat(sourceFile)).isSymbolicLink()) {
        skipped.push(`${relativePath}: symlink`);
        continue;
      }
      await fs.mkdir(path.dirname(targetFile), { recursive: true });
      if (!isInside(targetRealPath, await fs.realpath(path.dirname(targetFile)))) {
        skipped.push(`${relativePath}: destination escapes the workspace`);
        continue;
      }
      await fs.copyFile(sourceFile, targetFile, fsConstants.COPYFILE_EXCL);
      copied.push(relativePath);
    } catch (error) {
      skipped.push(
        errorCode(error) === "EEXIST" ? `${relativePath}: already exists in the workspace` : `${relativePath}: ${messageOf(error)}`,
      );
    }
  }
  return { ran: true, copied, skipped };
}
