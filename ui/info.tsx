import { useCallback } from "react";
import {
  experimental_DetailRow as DetailRow,
  experimental_InfoList as InfoList,
  experimental_InfoListRow as InfoListRow,
  experimental_InfoSection as InfoSection,
  experimental_useAppPanel as useAppPanel,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { JJ_DIFF_TAB_ID, type ChangeSummary, type JjWorkspaceStatus } from "../contracts";
import {
  ChangeId,
  copyId,
  Description,
  FileStatusIcon,
  fileName,
  folderOf,
  shortIdText,
  Tally,
  totalsOf,
} from "./format";
import { MoveAtButton } from "./move-at";
import { useJjWorkspace } from "./queries";

export const JJ_DIFF_TAB = { id: JJ_DIFF_TAB_ID, context: { kind: "thread" }, availability: "fixed" } as const;

export function useOpenDiffFile() {
  const panel = useAppPanel();
  return useCallback(
    (path: string) => panel.openTab({ tab: JJ_DIFF_TAB, target: { kind: "file", path } }),
    [panel],
  );
}

function ChangeLine({ change }: { change: ChangeSummary }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        className="shrink-0 cursor-pointer rounded-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        title={`Copy change ID ${change.changeId}`}
        aria-label={`Copy change ID ${shortIdText(change.shortId)}`}
        onClick={() => copyId("change ID", change.changeId)}
      >
        <ChangeId id={change.shortId} />
      </button>
      <span className="min-w-0 truncate" title={change.description || undefined}>
        <Description text={change.description} />
      </span>
      {change.conflict ? <span className="shrink-0 text-destructive">conflict</span> : null}
    </span>
  );
}

function WorkspaceRows({ workspace }: { workspace: JjWorkspaceStatus }) {
  const bookmarks = [
    ...workspace.workingCopy.bookmarks.map((name) => ({ name, on: "@" })),
    ...workspace.parents.flatMap((parent) => parent.bookmarks.map((name) => ({ name, on: "@-" }))),
  ];
  return (
    <>
      <DetailRow label="jj workspace" icon="FolderGit" align="start">
        <span className="flex min-w-0 flex-col">
          <span className="min-w-0 truncate">
            {workspace.name}
            {workspace.stale ? <span className="text-destructive"> · stale</span> : null}
          </span>
          <span className="min-w-0 truncate text-left text-muted-foreground [direction:rtl]" title={workspace.root}>
            <bdi dir="ltr">{workspace.root}</bdi>
          </span>
        </span>
      </DetailRow>
      <DetailRow label="@" icon="Edit">
        <ChangeLine change={workspace.workingCopy} />
      </DetailRow>
      <DetailRow label="@-" icon="GitMerge" align="start">
        <span className="flex min-w-0 flex-col">
          {workspace.parents.map((parent) => (
            <ChangeLine key={parent.changeId} change={parent} />
          ))}
        </span>
      </DetailRow>
      {bookmarks.length === 0 ? null : (
        <DetailRow label="Bookmarks" icon="GitBranch" align="start">
          <span className="flex min-w-0 flex-wrap gap-x-2">
            {bookmarks.map((bookmark) => (
              <span key={`${bookmark.on}:${bookmark.name}`} className="min-w-0 truncate">
                {bookmark.name} <span className="text-muted-foreground">({bookmark.on})</span>
              </span>
            ))}
          </span>
        </DetailRow>
      )}
    </>
  );
}

export function JjInfoRows({ environment }: ExperimentalThreadInfoProps) {
  const workspace = useJjWorkspace(environment?.id ?? null);
  return workspace === null ? null : <WorkspaceRows workspace={workspace} />;
}

function ChangesSection({
  threadId,
  environmentId,
  workspace,
}: {
  threadId: string;
  environmentId: string;
  workspace: JjWorkspaceStatus;
}) {
  const openDiffFile = useOpenDiffFile();
  const totals = totalsOf(workspace.files);
  return (
    <InfoSection
      label="Changes in @"
      count={workspace.files.length}
      accessory={totals.files === 0 ? null : <Tally added={totals.added} removed={totals.removed} />}
      trailing={<MoveAtButton threadId={threadId} environmentId={environmentId} />}
    >
      {workspace.files.length === 0 ? (
        <p className="py-1 text-xs text-muted-foreground">
          <Icon name="Check" className="mr-1 inline size-3" aria-hidden="true" />
          No changes in the working copy.
        </p>
      ) : (
        <InfoList
          items={workspace.files}
          getKey={(file) => file.path}
          renderItem={(file) => (
            <InfoListRow
              leading={<FileStatusIcon file={file} />}
              name={fileName(file.path)}
              title={file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
              {...(folderOf(file.path) === undefined ? {} : { context: folderOf(file.path) })}
              trailing={<Tally added={file.added} removed={file.removed} />}
              onSelect={() => openDiffFile(file.path)}
            />
          )}
        />
      )}
      {workspace.filesTruncated ? (
        <p className="py-1 text-xs text-muted-foreground">Only the first {workspace.files.length} files are listed.</p>
      ) : null}
    </InfoSection>
  );
}

export function JjChangesInfoSection({ threadId, environment }: ExperimentalThreadInfoProps) {
  const workspace = useJjWorkspace(environment?.id ?? null);
  if (environment === null || workspace === null) return null;
  return <ChangesSection threadId={threadId} environmentId={environment.id} workspace={workspace} />;
}
