import type {
  GraphCommit,
  GraphRead,
  GraphWorkspace,
  LocalBookmark,
  LocalTag,
  RemoteBookmark,
  RemoteTag,
} from "./contracts";
import { CommandError, sanitizeLogArgs } from "./graph-command";
import {
  findCurrentEntry,
  listWorkspaceEntries,
  runJj,
  runJjJsonLines,
  streamJjJsonLines,
  workspaceRoot,
  type WorkspaceEntry,
} from "./jj";

const RECORD_MARKER = "\u001e";
const MAX_ELIDED_QUERIES = 64;
const ELIDED_CONCURRENCY = 8;

const bool = (expr: string) => `json(${expr})`;

export const GRAPH_TEMPLATE = [
  `"\\x1e{"`,
  `"\\"c\\":" ++ json(commit_id)`,
  `",\\"cs\\":" ++ json(commit_id.short(8))`,
  `",\\"p\\":[" ++ parents.map(|p| json(p.commit_id())).join(",") ++ "]"`,
  `",\\"chp\\":" ++ json(change_id.shortest(8).prefix())`,
  `",\\"chr\\":" ++ json(change_id.shortest(8).rest())`,
  `",\\"d\\":" ++ json(description.first_line())`,
  `",\\"an\\":" ++ json(author.name())`,
  `",\\"ae\\":" ++ json(author.email())`,
  `",\\"t\\":" ++ json(author.timestamp())`,
  `",\\"lb\\":[" ++ local_bookmarks.map(|b| "[" ++ json(b.name()) ++ "," ++ json(b.synced()) ++ "," ++ json(b.conflict()) ++ "]").join(",") ++ "]"`,
  `",\\"rb\\":[" ++ remote_bookmarks.map(|b| "[" ++ json(b.name()) ++ "," ++ json(b.remote()) ++ "," ++ json(b.tracked()) ++ "," ++ if(b.tracked(), json(b.tracking_ahead_count().lower()), "null") ++ "," ++ if(b.tracked(), json(b.tracking_behind_count().lower()), "null") ++ "]").join(",") ++ "]"`,
  `",\\"lt\\":[" ++ local_tags.map(|t| "[" ++ json(t.name()) ++ "," ++ json(t.conflict()) ++ "]").join(",") ++ "]"`,
  `",\\"rt\\":[" ++ remote_tags.map(|t| "[" ++ json(t.name()) ++ "," ++ json(t.remote()) ++ "," ++ json(t.tracked()) ++ "]").join(",") ++ "]"`,
  `",\\"wc\\":[" ++ working_copies.map(|w| json(w.name())).join(",") ++ "]"`,
  `",\\"cur\\":" ++ ${bool("current_working_copy")}`,
  `",\\"e\\":" ++ ${bool("empty")}`,
  `",\\"cf\\":" ++ ${bool("conflict")}`,
  `",\\"dv\\":" ++ ${bool("divergent")}`,
  `",\\"im\\":" ++ ${bool("immutable")}`,
  `",\\"r\\":" ++ ${bool("root")}`,
  `"}\\n"`,
].join(" ++ ");

interface RawRecord {
  c: string;
  cs: string;
  p: string[];
  chp: string;
  chr: string;
  d: string;
  an: string;
  ae: string;
  t: string;
  lb: [string, boolean, boolean][];
  rb: [string, string, boolean, number | null, number | null][];
  lt: [string, boolean][];
  rt: [string, string, boolean][];
  wc: string[];
  cur: boolean;
  e: boolean;
  cf: boolean;
  dv: boolean;
  im: boolean;
  r: boolean;
}

interface ParsedRecord {
  commit: Omit<GraphCommit, "parents" | "missingParents">;
  parentIds: string[];
}

function parseRecord(raw: RawRecord): ParsedRecord {
  const localBookmarks: LocalBookmark[] = raw.lb.map(([name, synced, conflict]) => ({ name, synced, conflict }));
  const remoteBookmarks: RemoteBookmark[] = raw.rb
    .filter(([, remote]) => remote !== "git")
    .map(([name, remote, tracked, ahead, behind]) => ({ name, remote, tracked, ahead, behind }));
  const localTags: LocalTag[] = raw.lt.map(([name, conflict]) => ({ name, conflict }));
  const remoteTags: RemoteTag[] = raw.rt
    .filter(([, remote]) => remote !== "git")
    .map(([name, remote, tracked]) => ({ name, remote, tracked }));
  return {
    parentIds: raw.p,
    commit: {
      commitId: raw.c,
      commitIdShort: raw.cs,
      changeIdPrefix: raw.chp,
      changeIdRest: raw.chr,
      description: raw.d,
      authorName: raw.an,
      authorEmail: raw.ae,
      timestamp: raw.t,
      localBookmarks,
      remoteBookmarks,
      localTags,
      remoteTags,
      workspaces: raw.wc,
      currentWorkingCopy: raw.cur,
      empty: raw.e,
      conflict: raw.cf,
      divergent: raw.dv,
      immutable: raw.im,
      root: raw.r,
    },
  };
}

interface Options {
  signal?: AbortSignal;
}

async function expandAlias(jjPath: string | null, cwd: string, args: string[], signal?: AbortSignal): Promise<string[]> {
  let current = args;
  const seen = new Set<string>();
  while (current[0] !== "log") {
    const name = current[0]!;
    if (seen.has(name)) throw new CommandError(`The jj alias \`${name}\` is recursive.`);
    seen.add(name);
    const [expansion] = await runJjJsonLines<unknown>(
      jjPath,
      ["config", "list", `aliases.${name}`, "-T", 'json(value) ++ "\\n"'],
      { cwd, signal, ignoreWorkingCopy: true },
    );
    if (expansion === undefined) throw new CommandError(`\`jj ${name}\` is neither \`log\` nor a configured jj alias.`);
    if (!Array.isArray(expansion) || expansion.length === 0 || !expansion.every((item) => typeof item === "string")) {
      throw new CommandError(`The jj alias \`${name}\` is not a list of arguments.`);
    }
    current = [...(expansion as string[]), ...current.slice(1)];
  }
  return current;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await fn(items[index]!);
      }
    }),
  );
  return results;
}

async function resolveEdges(
  jjPath: string | null,
  cwd: string,
  records: ParsedRecord[],
  signal?: AbortSignal,
): Promise<GraphCommit[]> {
  const visible = new Set(records.map((record) => record.commit.commitId));
  const visibleRevset = records.map((record) => record.commit.commitId).join("|");
  const missing: { recordIndex: number; parentId: string }[] = [];
  records.forEach((record, recordIndex) => {
    for (const parentId of record.parentIds) {
      if (!visible.has(parentId)) missing.push({ recordIndex, parentId });
    }
  });

  const queried = missing.slice(0, MAX_ELIDED_QUERIES);
  const ancestors = await mapLimited(queried, ELIDED_CONCURRENCY, async ({ parentId }) => {
    const { stdout } = await runJj(
      jjPath,
      ["log", "--no-graph", "-r", `heads(::${parentId} & (${visibleRevset}))`, "-T", 'commit_id ++ "\\n"'],
      { cwd, signal, ignoreWorkingCopy: true },
    );
    return stdout.split("\n").filter((id) => visible.has(id));
  });

  const elidedByRecord = new Map<number, string[]>();
  queried.forEach(({ recordIndex }, index) => {
    const list = elidedByRecord.get(recordIndex) ?? [];
    list.push(...ancestors[index]!);
    elidedByRecord.set(recordIndex, list);
  });
  const missingByRecord = new Map<number, number>();
  missing.forEach(({ recordIndex }) => missingByRecord.set(recordIndex, (missingByRecord.get(recordIndex) ?? 0) + 1));

  return records.map((record, recordIndex) => {
    const parents: GraphCommit["parents"] = [];
    const seen = new Set<string>();
    for (const parentId of record.parentIds) {
      if (visible.has(parentId) && !seen.has(parentId)) {
        seen.add(parentId);
        parents.push({ commitId: parentId, elided: false });
      }
    }
    const elided = elidedByRecord.get(recordIndex) ?? [];
    for (const ancestorId of elided) {
      if (seen.has(ancestorId)) continue;
      seen.add(ancestorId);
      parents.push({ commitId: ancestorId, elided: true });
    }
    const missingCount = missingByRecord.get(recordIndex) ?? 0;
    return { ...record.commit, parents, missingParents: missingCount > 0 && elided.length === 0 };
  });
}

async function graphWorkspaces(
  jjPath: string | null,
  root: string,
  signal?: AbortSignal,
): Promise<{ workspaces: GraphWorkspace[]; current: string | null }> {
  let entries: WorkspaceEntry[];
  try {
    entries = await listWorkspaceEntries(jjPath, root, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return { workspaces: [], current: null };
  }
  const current = await findCurrentEntry(entries, root);
  const workspaces = entries.flatMap((entry) => (entry.root === null ? [] : [{ name: entry.name, root: entry.root }]));
  return { workspaces, current: current?.name ?? null };
}

export async function readGraph(
  jjPath: string | null,
  path: string,
  args: string[],
  maxCommits: number,
  options: Options = {},
): Promise<GraphRead> {
  const root = await workspaceRoot(jjPath, path, options.signal);
  const logArgs = sanitizeLogArgs(await expandAlias(jjPath, root, args, options.signal));
  const [{ items, truncated }, { workspaces, current }] = await Promise.all([
    streamJjJsonLines<RawRecord>(jjPath, [...logArgs, "-T", GRAPH_TEMPLATE], {
      cwd: root,
      signal: options.signal,
      ignoreWorkingCopy: true,
      limit: maxCommits,
      marker: RECORD_MARKER,
    }),
    graphWorkspaces(jjPath, root, options.signal),
  ]);
  const commits = await resolveEdges(jjPath, root, items.map(parseRecord), options.signal);
  return { workspaceRoot: root, commits, workspaces, currentWorkspace: current, truncated };
}
