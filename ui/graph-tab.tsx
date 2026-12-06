import { Fragment, useEffect, useMemo, useState } from "react";
import {
  experimental_Diff as Diff,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useTabVisible as useTabVisible,
  Markdown,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { rpcContract, type GraphCommit, type GraphResult } from "../contracts";
import { copyId, FileStatusIcon, omittedMessage, Tally } from "./format";
import { layoutGraph, type GraphRow, type LaneSegment } from "./graph-layout";
import "./graph.css";

type LoadedGraph = Extract<GraphResult, { kind: "graph" }>;

const ROW_HEIGHT = 40;
const NODE_Y = 11;
const LANE_WIDTH = 14;
const GRAPH_PAD = 9;
const LANE_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#14b8a6", "#ef4444", "#84cc16"];

const laneX = (lane: number) => GRAPH_PAD + lane * LANE_WIDTH;
const laneColor = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length]!;

function relativeTime(timestamp: string, now: number): string {
  const then = Date.parse(timestamp);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  const units: [number, string][] = [
    [60, "minute"],
    [3600, "hour"],
    [86400, "day"],
    [604800, "week"],
    [2629800, "month"],
    [31557600, "year"],
  ];
  let unit = units[0]!;
  for (const candidate of units) if (seconds >= candidate[0]) unit = candidate;
  const value = Math.floor(seconds / unit[0]);
  return `${value} ${unit[1]}${value === 1 ? "" : "s"} ago`;
}

function segmentPath(segment: LaneSegment, y1: number, y2: number): string {
  const x1 = laneX(segment.fromLane);
  const x2 = laneX(segment.toLane);
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

function GraphCell({ row, commit, width }: { row: GraphRow; commit: GraphCommit; width: number }) {
  const x = laneX(row.lane);
  const color = laneColor(
    row.top.find((segment) => segment.toLane === row.lane && segment.fromLane === row.lane)?.colorLane ??
      row.bottom.find((segment) => segment.fromLane === row.lane)?.colorLane ??
      row.lane,
  );
  const lines = [
    ...row.top.map((segment) => ({ segment, d: segmentPath(segment, 0, NODE_Y) })),
    ...row.bottom.map((segment) => ({ segment, d: segmentPath(segment, NODE_Y, ROW_HEIGHT) })),
  ];

  return (
    <svg className="jjg-graph" width={width} height={ROW_HEIGHT} aria-hidden="true">
      {lines.map(({ segment, d }, index) => (
        <path
          key={index}
          d={d}
          fill="none"
          stroke={laneColor(segment.colorLane)}
          strokeWidth={1.75}
          strokeDasharray={segment.dashed ? "2 3" : undefined}
          strokeLinecap="round"
        />
      ))}
      {row.missingStub && (
        <path
          d={`M ${x} ${NODE_Y} L ${x} ${ROW_HEIGHT - 8}`}
          stroke={color}
          strokeWidth={1.75}
          strokeDasharray="2 3"
          strokeLinecap="round"
        />
      )}
      <Node commit={commit} x={x} color={color} />
    </svg>
  );
}

function Node({ commit, x, color }: { commit: GraphCommit; x: number; color: string }) {
  if (commit.conflict) {
    return (
      <g stroke="var(--jjg-conflict)" strokeWidth={2.25} strokeLinecap="round">
        <circle cx={x} cy={NODE_Y} r={6} fill="var(--background)" strokeWidth={1.5} />
        <path d={`M ${x - 3} ${NODE_Y - 3} L ${x + 3} ${NODE_Y + 3} M ${x + 3} ${NODE_Y - 3} L ${x - 3} ${NODE_Y + 3}`} />
      </g>
    );
  }
  if (commit.currentWorkingCopy) {
    return (
      <g>
        <circle cx={x} cy={NODE_Y} r={7} fill="var(--background)" stroke={color} strokeWidth={2} />
        <circle cx={x} cy={NODE_Y} r={3.5} fill={color} />
      </g>
    );
  }
  if (commit.workspaces.length > 0) {
    return <circle cx={x} cy={NODE_Y} r={6} fill="var(--background)" stroke={color} strokeWidth={2} strokeDasharray="3 2" />;
  }
  if (commit.immutable) {
    return (
      <path
        d={`M ${x} ${NODE_Y - 5.5} L ${x + 5.5} ${NODE_Y} L ${x} ${NODE_Y + 5.5} L ${x - 5.5} ${NODE_Y} Z`}
        fill={color}
      />
    );
  }
  return <circle cx={x} cy={NODE_Y} r={4.5} fill="var(--background)" stroke={color} strokeWidth={2} />;
}

interface Tracking {
  ahead: number;
  behind: number;
}

function trackingByBookmark(commits: readonly GraphCommit[]): Map<string, Tracking> {
  const result = new Map<string, Tracking>();
  for (const commit of commits) {
    for (const remote of commit.remoteBookmarks) {
      if (!remote.tracked || remote.ahead === null || remote.behind === null) continue;
      const current = result.get(remote.name) ?? { ahead: 0, behind: 0 };
      current.ahead = Math.max(current.ahead, remote.ahead);
      current.behind = Math.max(current.behind, remote.behind);
      result.set(remote.name, current);
    }
  }
  return result;
}

function ThreadPills({ threadIds }: { threadIds: readonly string[] | undefined }) {
  return threadIds?.map((threadId) => (
    <span key={threadId} className="jjg-thread">
      <Markdown content={`@thread:${threadId}`} />
    </span>
  ));
}

function Badges({
  commit,
  tracking,
  threads,
  currentWorkspace,
}: {
  commit: GraphCommit;
  tracking: Map<string, Tracking>;
  threads: Map<string, string[]>;
  currentWorkspace: string | null;
}) {
  const localNames = new Set(commit.localBookmarks.map((bookmark) => bookmark.name));
  const remotes = commit.remoteBookmarks.filter((remote) => !localNames.has(remote.name) || !remote.tracked);
  const localTagNames = new Set(commit.localTags.map((tag) => tag.name));
  const remoteTags = commit.remoteTags.filter((remote) => !localTagNames.has(remote.name) || !remote.tracked);
  const showCurrentOnly = commit.currentWorkingCopy && commit.workspaces.length === 0;

  return (
    <>
      {commit.localBookmarks.map((bookmark) => {
        const track = tracking.get(bookmark.name);
        return (
          <span key={bookmark.name} className="jjg-pill jjg-bookmark" title={bookmark.synced ? undefined : "Differs from a remote"}>
            {bookmark.name}
            {bookmark.conflict ? "??" : bookmark.synced ? "" : "*"}
            {track && track.ahead > 0 && <span className="jjg-track">↑{track.ahead}</span>}
            {track && track.behind > 0 && <span className="jjg-track">↓{track.behind}</span>}
          </span>
        );
      })}
      {remotes.map((remote) => (
        <span key={`${remote.name}@${remote.remote}`} className="jjg-pill jjg-remote">
          {remote.name}@{remote.remote}
        </span>
      ))}
      {commit.localTags.map((tag) => (
        <span key={tag.name} className="jjg-pill jjg-tag" title="Tag">
          {tag.name}
          {tag.conflict ? "??" : ""}
        </span>
      ))}
      {remoteTags.map((remote) => (
        <span key={`${remote.name}@${remote.remote}`} className="jjg-pill jjg-remote jjg-tag-remote" title="Remote tag">
          {remote.name}@{remote.remote}
        </span>
      ))}
      {commit.workspaces.map((name) => (
        <Fragment key={name}>
          <span className={`jjg-pill jjg-workspace${commit.currentWorkingCopy ? " jjg-current" : ""}`}>{name}@</span>
          <ThreadPills threadIds={threads.get(name)} />
        </Fragment>
      ))}
      {showCurrentOnly && (
        <>
          <span className="jjg-pill jjg-workspace jjg-current">@</span>
          {currentWorkspace !== null && <ThreadPills threadIds={threads.get(currentWorkspace)} />}
        </>
      )}
    </>
  );
}

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function ChangeIdButton({ commit }: { commit: GraphCommit }) {
  return (
    <button
      type="button"
      className="jjg-id-button jjg-change"
      title="Copy change ID"
      onClick={() => copyId("change ID", commit.changeIdPrefix + commit.changeIdRest)}
    >
      <span className="jjg-change-prefix">{commit.changeIdPrefix}</span>
      <span className="jjg-change-rest">{commit.changeIdRest}</span>
    </button>
  );
}

function CommitIdButton({ commit }: { commit: GraphCommit }) {
  return (
    <button
      type="button"
      className="jjg-id-button jjg-commit-id"
      title="Copy commit ID"
      onClick={() => copyId("commit ID", commit.commitIdShort)}
    >
      {commit.commitIdShort}
    </button>
  );
}

function CommitRow({
  commit,
  row,
  graphWidth,
  tracking,
  threads,
  currentWorkspace,
  now,
  onOpen,
}: {
  commit: GraphCommit;
  row: GraphRow;
  graphWidth: number;
  tracking: Map<string, Tracking>;
  threads: Map<string, string[]>;
  currentWorkspace: string | null;
  now: number;
  onOpen: (commit: GraphCommit) => void;
}) {
  return (
    <div
      className={`jjg-row${commit.currentWorkingCopy ? " jjg-row-current" : ""}`}
      style={{ height: ROW_HEIGHT }}
      title={commit.immutable ? "Immutable" : undefined}
    >
      <GraphCell row={row} commit={commit} width={graphWidth} />
      <div className="jjg-text">
        <div className="jjg-line">
          <ChangeIdButton commit={commit} />
          {commit.divergent && (
            <span className="jjg-flag-divergent" title="Divergent">
              ??
            </span>
          )}
          {commit.root ? (
            <span className="jjg-muted">root()</span>
          ) : (
            <>
              <span className="jjg-author" title={`${commit.authorName} <${commit.authorEmail}>`}>
                {commit.authorEmail || commit.authorName}
              </span>
              <span className="jjg-meta" title={relativeTime(commit.timestamp, now)}>
                {formatTimestamp(commit.timestamp)}
              </span>
            </>
          )}
          <Badges commit={commit} tracking={tracking} threads={threads} currentWorkspace={currentWorkspace} />
          <CommitIdButton commit={commit} />
          {commit.conflict && <span className="jjg-flag jjg-flag-conflict">conflict</span>}
        </div>
        {!commit.root && (
          <div className="jjg-line">
            {commit.empty && <span className="jjg-flag jjg-flag-empty">(empty)</span>}
            <button
              type="button"
              className={`jjg-description jjg-description-button${commit.description ? "" : " jjg-muted jjg-italic"}`}
              title={commit.description || undefined}
              onClick={() => onOpen(commit)}
            >
              {commit.description || "(no description set)"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CommitDiffView({
  environmentId,
  commit,
  onBack,
}: {
  environmentId: string;
  commit: GraphCommit;
  onBack: () => void;
}) {
  const { data: diff, error } = useRpcQuery({
    contract: rpcContract,
    method: "commitDiff",
    input: { environmentId, commitId: commit.commitId },
  });

  return (
    <div className="jjg-panel">
      <div className="jjg-toolbar">
        <button className="jjg-icon-button" onClick={onBack} aria-label="Back to graph" title="Back to graph">
          <Icon name="ArrowLeft" aria-hidden="true" />
        </button>
        <ChangeIdButton commit={commit} />
        <CommitIdButton commit={commit} />
      </div>
      <div className="jjg-scroll">
        <div className="jjg-diff-header">
          <pre className="jjg-full-description">{diff ? diff.description || "(no description set)" : commit.description}</pre>
          <div className="jjg-muted">
            {commit.authorName} &lt;{commit.authorEmail}&gt; · {new Date(commit.timestamp).toLocaleString()}
          </div>
        </div>
        {error && !diff && (
          <div className="jjg-error" role="alert">
            {error.message}
          </div>
        )}
        {!diff && !error && <div className="jjg-empty">Loading diff…</div>}
        {diff && diff.files.length === 0 && <div className="jjg-empty">No changes.</div>}
        {diff?.files.map((file) => (
          <details key={file.path} className="jjg-file" open>
            <summary className="jjg-file-summary">
              <FileStatusIcon file={file} />
              <span className="jjg-file-path">{file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}</span>
              <Tally added={file.added} removed={file.removed} />
            </summary>
            {file.patch === null ? (
              <div className="jjg-empty">{omittedMessage(file)}</div>
            ) : (
              <Diff patch={file.patch} path={file.path} />
            )}
          </details>
        ))}
        {diff?.truncated && <div className="jjg-empty">Some files are not shown because the diff is too large.</div>}
      </div>
    </div>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useWorkspaceThreads(graph: LoadedGraph | null, enabled: boolean): Map<string, string[]> {
  const query = useRpcQuery({
    contract: rpcContract,
    method: "workspaceThreads",
    input: { hostId: graph?.hostId || "none", workspaces: graph?.workspaces ?? [] },
    enabled: enabled && graph !== null && graph.hostId !== "" && graph.workspaces.length > 0,
  });
  const entries = graph === null ? undefined : query.data?.workspaces;
  return useMemo(() => new Map((entries ?? []).map((entry) => [entry.workspace, entry.threadIds])), [entries]);
}

function GraphPanel({ environmentId }: { environmentId: string }) {
  const visible = useTabVisible();
  const query = useRpcQuery({ contract: rpcContract, method: "graph", input: { environmentId }, enabled: visible });
  const [selected, setSelected] = useState<GraphCommit | null>(null);
  const now = useNow();

  const result = query.data;
  const graph = result?.kind === "graph" ? result : null;
  const commits = useMemo(() => graph?.commits ?? [], [graph]);
  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const tracking = useMemo(() => trackingByBookmark(commits), [commits]);
  const threads = useWorkspaceThreads(graph, visible);
  const graphWidth = useMemo(
    () => GRAPH_PAD * 2 + Math.max(0, rows.reduce((max, row) => Math.max(max, row.width), 1) - 1) * LANE_WIDTH,
    [rows],
  );

  if (selected) return <CommitDiffView environmentId={environmentId} commit={selected} onBack={() => setSelected(null)} />;

  return (
    <div className="jjg-panel">
      <div className="jjg-toolbar">
        <strong className="jjg-title">jj</strong>
        <code className="jjg-command" title={result?.command}>
          {result?.command ?? ""}
        </code>
        <button
          className="jjg-icon-button"
          onClick={() => void query.refetch()}
          aria-label="Refresh"
          title="Refresh"
          disabled={query.isFetching}
        >
          <Icon name="RotateCcw" aria-hidden="true" className={query.isFetching ? "jjg-spin" : undefined} />
        </button>
      </div>
      <div className="jjg-scroll">
        {query.error && !result && (
          <div className="jjg-error" role="alert">
            {query.error.message}
          </div>
        )}
        {result?.kind === "unavailable" && (
          <div className="jjg-error" role="alert">
            {result.message}
          </div>
        )}
        {!result && !query.error && <div className="jjg-empty">Loading…</div>}
        {commits.map((commit, index) => (
          <CommitRow
            key={commit.commitId}
            commit={commit}
            row={rows[index]!}
            graphWidth={graphWidth}
            tracking={tracking}
            threads={threads}
            currentWorkspace={graph?.currentWorkspace ?? null}
            now={now}
            onOpen={setSelected}
          />
        ))}
        {graph?.truncated && (
          <div className="jjg-empty">
            Showing the first {commits.length} commits. Raise “jj graph maximum commits” in the plugin settings to see more.
          </div>
        )}
      </div>
    </div>
  );
}

export function JjGraphTab({ environment }: ExperimentalThreadTabProps) {
  if (environment === null) {
    return (
      <div className="jjg-panel">
        <div className="jjg-empty">This thread has no environment.</div>
      </div>
    );
  }
  return <GraphPanel key={environment.id} environmentId={environment.id} />;
}
