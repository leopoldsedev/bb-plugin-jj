import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_Diff as Diff,
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_useTabVisible as useTabVisible,
  useBbNavigate,
  type ExperimentalFixedTabTargetContract,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { EmptyStatePanel } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { diffTabTargetSchema, JJ_DIFF_TAB_ID, type DiffFile, type DiffTabTarget } from "../contracts";
import { ChangeId, Description, FileStatusIcon, filesLabel, omittedMessage, Tally, totalsOf } from "./format";
import { HintButton } from "./hint-button";
import { useJjDiff, useJjStatus, useJjWorkspace } from "./queries";

type ViewMode = "unified" | "split";

const VIEW_STORAGE_KEY = "jj-workspace.diff-view";

export const jjDiffTabTarget: ExperimentalFixedTabTargetContract<DiffTabTarget> = {
  validate(value: JsonValue): value is DiffTabTarget {
    return diffTabTargetSchema.safeParse(value).success;
  },
};

const JJ_DIFF_TAB_REFERENCE = {
  id: JJ_DIFF_TAB_ID,
  context: { kind: "thread" },
  availability: "fixed",
  experimental_target: jjDiffTabTarget,
} as const;

function readViewMode(): ViewMode {
  try {
    return globalThis.localStorage?.getItem(VIEW_STORAGE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

function useViewMode(): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setMode] = useState<ViewMode>(readViewMode);
  return [
    mode,
    (next) => {
      setMode(next);
      try {
        globalThis.localStorage?.setItem(VIEW_STORAGE_KEY, next);
      } catch {
        return;
      }
    },
  ];
}

export function useJjDiffTabVisible({ environment }: ExperimentalThreadTabProps): boolean {
  return useJjWorkspace(environment?.id ?? null) !== null;
}

export function JjDiffTab({ environment }: ExperimentalThreadTabProps) {
  if (environment === null) return null;
  return <EnvironmentDiff key={environment.id} environmentId={environment.id} />;
}


function FileCard({
  environmentId,
  file,
  view,
  collapsed,
  onToggle,
  highlighted,
  cardRef,
}: {
  environmentId: string;
  file: DiffFile;
  view: ViewMode;
  collapsed: boolean;
  onToggle(): void;
  highlighted: boolean;
  cardRef(element: HTMLDivElement | null): void;
}) {
  const navigate = useBbNavigate();
  return (
    <div
      ref={cardRef}
      className={cn(
        "overflow-hidden rounded-md border border-border bg-background",
        highlighted && "ring-1 ring-ring",
      )}
    >
      <div className="sticky top-0 z-10 flex min-w-0 items-center gap-2 border-b border-border bg-background px-2 py-1 text-xs">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          <Icon
            name={collapsed ? "ChevronRight" : "ChevronDown"}
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <FileStatusIcon file={file} />
          <span className="min-w-0 truncate font-mono" title={file.path}>
            {file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
          </span>
        </button>
        <Tally added={file.added} removed={file.removed} />
        {file.status === "removed" ? null : (
          <HintButton
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 w-6 shrink-0 p-0"
            hint="Open file"
            aria-label={`Open ${file.path}`}
            onClick={() =>
              navigate.experimental_openFilePreview({
                target: { kind: "workspace", environmentId, path: file.path },
                location: null,
              })
            }
          >
            <Icon name="ExternalLink" className="size-3.5" aria-hidden="true" />
          </HintButton>
        )}
      </div>
      {collapsed ? null : file.patch === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{omittedMessage(file)}</p>
      ) : (
        <Diff patch={file.patch} path={file.path} view={view} />
      )}
    </div>
  );
}

function EnvironmentDiff({ environmentId }: { environmentId: string }) {
  const isLive = useTabVisible();
  const status = useJjStatus(environmentId, isLive);
  const diff = useJjDiff(environmentId, isLive);
  const [view, setView] = useViewMode();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const cards = useRef(new Map<string, HTMLDivElement>());
  const tabTarget = useFixedTabTarget(JJ_DIFF_TAB_REFERENCE);
  const [highlightedPath, setHighlightedPath] = useState<string | null>(null);

  const files = diff.data?.kind === "jj" ? diff.data.files : [];
  const totals = useMemo(() => totalsOf(files), [files]);
  const targetPath = tabTarget?.target.path ?? null;

  useEffect(() => {
    if (targetPath === null || !files.some((file) => file.path === targetPath)) return;
    setCollapsed((current) => {
      if (!current.has(targetPath)) return current;
      const next = new Set(current);
      next.delete(targetPath);
      return next;
    });
    setHighlightedPath(targetPath);
    requestAnimationFrame(() => cards.current.get(targetPath)?.scrollIntoView({ block: "start" }));
    tabTarget?.clear();
  }, [targetPath, tabTarget?.sequence, files]);

  if (diff.data === undefined) {
    if (diff.error !== null) {
      return (
        <EmptyStatePanel className="m-4 rounded-lg" role="status">
          <div className="flex flex-col items-center gap-3 text-center">
            <span>{diff.error.message}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void diff.refetch()}>
              Retry
            </Button>
          </div>
        </EmptyStatePanel>
      );
    }
    return <p className="m-4 text-xs text-muted-foreground">Loading jj diff…</p>;
  }
  if (diff.data.kind === "none") return null;
  if (diff.data.kind === "unavailable") {
    return (
      <EmptyStatePanel className="m-4 rounded-lg" role="status">
        {diff.data.message}
      </EmptyStatePanel>
    );
  }
  const workspace = status.data?.kind === "jj" ? status.data : null;
  const allCollapsed = files.length > 0 && files.every((file) => collapsed.has(file.path));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {workspace === null ? null : (
            <>
              <span className="font-mono text-muted-foreground">@</span>
              <ChangeId id={workspace.workingCopy.shortId} />
              <span className="min-w-0 truncate">
                <Description text={workspace.workingCopy.description} />
              </span>
            </>
          )}
        </span>
        <span className="shrink-0 text-muted-foreground">{filesLabel(totals.files)}</span>
        <Tally added={totals.added} removed={totals.removed} />
        <div className="flex shrink-0 items-center rounded-md border border-border">
          {(["unified", "split"] as const).map((mode) => (
            <HintButton
              key={mode}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={view === mode}
              hint={mode === "unified" ? "Unified view" : "Split view"}
              className={cn("h-6 w-6 p-0", view === mode && "bg-state-hover text-foreground")}
              onClick={() => setView(mode)}
            >
              <Icon name={mode === "unified" ? "Rows2" : "Columns2"} className="size-3.5" aria-hidden="true" />
            </HintButton>
          ))}
        </div>
        <HintButton
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 w-6 shrink-0 p-0"
          disabled={files.length === 0}
          hint={allCollapsed ? "Expand all files" : "Collapse all files"}
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(files.map((file) => file.path)))}
        >
          <Icon name={allCollapsed ? "ChevronDown" : "ChevronRight"} className="size-3.5" aria-hidden="true" />
        </HintButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {workspace?.stale ? (
          <p className="mb-2 text-xs text-destructive">
            The working copy is stale; run <code>jj workspace update-stale</code> in the workspace.
          </p>
        ) : null}
        {diff.data.truncated ? (
          <p className="mb-2 text-xs text-muted-foreground">Some diffs are too large to show here.</p>
        ) : null}
        {files.length === 0 ? (
          <EmptyStatePanel>No changes in the working copy.</EmptyStatePanel>
        ) : (
          <div className="flex flex-col gap-3">
            {files.map((file) => (
              <FileCard
                key={file.path}
                environmentId={environmentId}
                file={file}
                view={view}
                collapsed={collapsed.has(file.path)}
                highlighted={highlightedPath === file.path}
                onToggle={() =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (next.has(file.path)) next.delete(file.path);
                    else next.add(file.path);
                    return next;
                  })
                }
                cardRef={(element) => {
                  if (element === null) cards.current.delete(file.path);
                  else cards.current.set(file.path, element);
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
