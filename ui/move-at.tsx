import { useDeferredValue, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useRpc } from "@get-bb/plugin-sdk/app";
import {
  BRANCH_PICKER_CONTENT_CLASS_NAME,
  BranchPickerNavigation,
  BranchPickerSearch,
} from "@/components/ui/branch-picker-primitives";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { blurActiveKeyboardInputWithin } from "@/components/ui/overlay-trigger";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { messageOf, type MoveMode, type rpcContract, type Target, type TargetScope } from "../contracts";
import { shortIdText } from "./format";
import { HintButton } from "./hint-button";
import { filterTargets, firstTargetHighlight, TargetRows, targetLabel, useTargets, type TargetChoice } from "./target-list";

function MoveAtContent({
  scope,
  inputRef,
  onMove,
}: {
  scope: TargetScope;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onMove(choice: TargetChoice, mode: MoveMode): void;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const targetsQuery = useTargets(scope, true);
  const targets = useMemo(
    () => filterTargets(targetsQuery.data?.targets ?? [], deferredQuery),
    [targetsQuery.data, deferredQuery],
  );
  const editAction = (target: Target) =>
    target.revision.immutable || target.revision.workingCopy ? null : (
      <HintButton
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 shrink-0 px-2 text-xs"
        hint={`Edit ${targetLabel(target)} itself (jj edit)`}
        aria-label={`Edit ${targetLabel(target)}`}
        onClick={() => onMove({ revset: target.revset, label: targetLabel(target), revision: target.revision }, "edit")}
      >
        <Icon name="Edit" className="size-3.5" aria-hidden="true" />
        Edit
      </HintButton>
    );
  return (
    <BranchPickerNavigation highlight={firstTargetHighlight(targets, deferredQuery)} query={deferredQuery}>
      <BranchPickerSearch
        inputRef={inputRef}
        query={query}
        onQueryChange={setQuery}
        ariaLabel="Search revisions"
        placeholder="Search bookmarks and changes, or type a revset"
      />
      <div
        className="min-h-0 max-h-[60vh] overflow-y-auto overscroll-contain px-1 pb-1 pt-0 md:h-80"
        onWheel={(event) => event.stopPropagation()}
      >
        <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground">
          Pick a revision to start a new change on it, or Edit to work in that change itself.
        </p>
        <TargetRows
          scope={scope}
          targets={targets}
          truncated={targetsQuery.data?.truncated ?? false}
          isLoading={targetsQuery.isLoading}
          failed={targetsQuery.error !== null}
          query={deferredQuery}
          selectedRevset={null}
          verb="Start a new change on"
          onSelect={(choice) => onMove(choice, "new")}
          rowAction={editAction}
        />
      </div>
    </BranchPickerNavigation>
  );
}

export function MoveAtButton({ threadId, environmentId }: { threadId: string; environmentId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const scope = useMemo<TargetScope>(() => ({ kind: "environment", environmentId }), [environmentId]);

  const updateOpen = (next: boolean) => {
    if (!next) blurActiveKeyboardInputWithin(inputRef.current);
    setOpen(next);
  };

  const move = (choice: TargetChoice, mode: MoveMode) => {
    updateOpen(false);
    setPending(true);
    rpc
      .call("moveAt", { threadId, revset: choice.revset, mode })
      .then(
        (result) => {
          if (result.status === "failed") {
            toast.error(result.message);
            return;
          }
          const id = shortIdText(result.workingCopy.shortId);
          toast.success(mode === "edit" ? `Now editing ${id}` : `Started new change ${id} on ${choice.label}`);
        },
        (error: unknown) => toast.error(`Could not move @: ${messageOf(error)}`),
      )
      .finally(() => setPending(false));
  };

  return (
    <Popover open={open} onOpenChange={updateOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending}
          className="h-6 gap-1 px-1.5 text-xs text-muted-foreground"
          aria-label="Move this thread's working copy (@) to another revision"
        >
          <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
          {pending ? "Moving…" : "Move @"}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={16}
        mobileTitle="Move @ to:"
        autoFocusRef={inputRef}
        className={cn(BRANCH_PICKER_CONTENT_CLASS_NAME, "md:w-96 md:max-w-[min(24rem,calc(100vw-2rem))]")}
      >
        {open ? <MoveAtContent scope={scope} inputRef={inputRef} onMove={move} /> : null}
      </PopoverContent>
    </Popover>
  );
}
