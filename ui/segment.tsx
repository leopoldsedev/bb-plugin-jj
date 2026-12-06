import { useEffect, useRef } from "react";
import type {
  ExperimentalThreadContextSegmentInput,
  ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { AnimatedDisclosureBody, SectionToggleButton } from "@/components/ui/prompt-stack-disclosure";
import type { JjWorkspaceStatus } from "../contracts";
import { FileStatusIcon, fileName, filesLabel, folderOf, shortIdText, Tally, totalsOf } from "./format";
import { useOpenDiffFile } from "./info";
import { useJjWorkspace, useThreadEnvironmentId } from "./queries";

const TOGGLE_ID = "thread-prompt-banner-jj-toggle";
const BODY_ID = "thread-prompt-banner-jj-body";

type SegmentPart = "summary" | "details";

const pendingFocus = new Map<string, "trigger" | "collapse">();

function useFocusHandoff(threadId: string, target: "trigger" | "collapse", isExpanded: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (pendingFocus.get(threadId) !== target) return;
    pendingFocus.delete(threadId);
    ref.current?.focus();
  }, [isExpanded, target, threadId]);
  return ref;
}

export function useJjChangesSegmentVisible({ threadId, environment }: ExperimentalThreadContextSegmentInput): boolean {
  const workspace = useJjWorkspace(useThreadEnvironmentId(threadId, environment));
  return workspace !== null && workspace.files.length > 0;
}

function SegmentView({
  part,
  workspace,
  threadId,
  segments,
  isExpanded,
  onToggle,
}: ExperimentalThreadContextSegmentProps & { part: SegmentPart; workspace: JjWorkspaceStatus }) {
  const focusRef = useFocusHandoff(threadId, part === "summary" ? "trigger" : "collapse", isExpanded);
  const openDiffFile = useOpenDiffFile();
  const totals = totalsOf(workspace.files);
  const id = shortIdText(workspace.workingCopy.shortId);
  if (part === "summary") {
    return (
      <SectionToggleButton
        buttonRef={focusRef}
        fillRow
        id={TOGGLE_ID}
        controlsId={BODY_ID}
        icon={<Icon name="FileDiff" className="size-3.5 shrink-0" aria-hidden="true" />}
        label={
          <>
            <span className="font-mono">@ {id}</span> · {filesLabel(totals.files)}{" "}
            <Tally added={totals.added} removed={totals.removed} />
          </>
        }
        compactLabel={<Tally added={totals.added} removed={totals.removed} />}
        hideLabelInCompact={segments.length > 2}
        ariaLabel={`jj changes in @ ${id}: ${filesLabel(totals.files)}, ${totals.added} added and ${totals.removed} removed lines`}
        isExpanded={isExpanded}
        onToggle={() => {
          if (!isExpanded) pendingFocus.set(threadId, "collapse");
          onToggle();
        }}
      />
    );
  }
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={BODY_ID}
      labelledBy={TOGGLE_ID}
      isExpanded={isExpanded}
      collapseLabel="Collapse jj changes"
      collapseRef={focusRef}
      onCollapse={() => {
        pendingFocus.set(threadId, "trigger");
        onToggle();
      }}
    >
      <ul className="max-h-32 overflow-y-auto px-3 pt-1 pb-2">
        {workspace.files.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-state-hover"
              title={file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
              onClick={() => openDiffFile(file.path)}
            >
              <FileStatusIcon file={file} />
              <span className="shrink-0 text-foreground">{fileName(file.path)}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground [direction:rtl] text-left">
                <bdi dir="ltr">{folderOf(file.path) ?? ""}</bdi>
              </span>
              <Tally added={file.added} removed={file.removed} />
            </button>
          </li>
        ))}
      </ul>
    </AnimatedDisclosureBody>
  );
}

function SegmentContent(props: ExperimentalThreadContextSegmentProps & { part: SegmentPart }) {
  const workspace = useJjWorkspace(useThreadEnvironmentId(props.threadId, props.environment));
  if (workspace === null || workspace.files.length === 0) return null;
  return <SegmentView {...props} workspace={workspace} />;
}

export function jjChangesSegmentPart(part: SegmentPart) {
  return function JjChangesSegmentPart(props: ExperimentalThreadContextSegmentProps) {
    return <SegmentContent {...props} part={part} />;
  };
}
