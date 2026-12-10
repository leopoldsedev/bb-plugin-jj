import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useRpcQuery as useRpcQuery,
  type JsonValue,
  type PluginEnvironmentProviderInputsProps,
} from "@get-bb/plugin-sdk/app";
import {
  BRANCH_PICKER_CONTENT_CLASS_NAME,
  BranchPickerNavigation,
  BranchPickerRow,
  BranchPickerSearch,
  BranchPickerSectionHeader,
} from "@/components/ui/branch-picker-primitives";
import { Button } from "@/components/ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import { Icon } from "@/components/ui/icon";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@/components/ui/option-display";
import { blurActiveKeyboardInputWithin } from "@/components/ui/overlay-trigger";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { rpcContract, type Target, type TargetScope } from "../contracts";
import { jjCheckoutInputsSchema, type JjCheckoutInputs } from "../inputs";
import { CheckoutOwnerNotice } from "./checkout-owner";
import { ChangeId, Description, shortIdText } from "./format";
import { HintButton } from "./hint-button";
import { filterTargets, firstTargetHighlight, TargetRows, targetLabel, useTargets } from "./target-list";

const CURRENT_INPUTS: JjCheckoutInputs = { kind: "current" };
const CURRENT_ROW_VALUE = "checkout:current";
const FULL_CHANGE_ID = /^[k-z]{32}$/;

export function parseCheckoutInputs(value: JsonValue | null): JjCheckoutInputs {
  const parsed = jjCheckoutInputsSchema.safeParse(value ?? undefined);
  return parsed.success ? parsed.data : CURRENT_INPUTS;
}

function revsetLabel(revset: string): string {
  return FULL_CHANGE_ID.test(revset) ? revset.slice(0, 8) : revset;
}

export function JjCheckoutInputsControl({ projectId, target, value, onChange }: PluginEnvironmentProviderInputsProps) {
  const hostId = target.kind === "existing-host" ? target.hostId : null;
  const scope = useMemo<TargetScope | null>(
    () => (projectId === null ? null : { kind: "project", projectId, hostId }),
    [projectId, hostId],
  );
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const inputs = parseCheckoutInputs(value);

  const state = useRpcQuery({
    contract: rpcContract,
    method: "checkoutState",
    input: { projectId: projectId ?? "none", hostId },
    enabled: projectId !== null,
  });
  const targetsQuery = useTargets(scope, open);

  const checkout = state.data?.status === "ready" ? state.data : null;
  const busy = checkout?.busy ?? false;
  const owner = checkout?.owner ?? null;

  const blockedReason =
    owner !== null
      ? `This checkout is in use by ${owner.label}.`
      : busy && inputs.kind !== "current"
        ? "Another thread is using this checkout, so @ cannot be moved now."
        : null;
  const movingTarget = inputs.kind === "current" ? null : inputs.target;
  useEffect(() => {
    onChange(blockedReason === null ? { status: "ready", value: inputs } : { status: "blocked", reason: blockedReason });
  }, [blockedReason, inputs.kind, movingTarget, onChange]);

  const allTargets = targetsQuery.data?.targets ?? [];
  const targetOptions = useMemo(() => filterTargets(allTargets, deferredQuery), [allTargets, deferredQuery]);
  const normalizedQuery = deferredQuery.trim();
  const searchHighlight =
    normalizedQuery === "" ? CURRENT_ROW_VALUE : busy ? undefined : firstTargetHighlight(targetOptions, deferredQuery);

  const chosenRevset = inputs.kind === "current" ? null : inputs.target;
  const knownTarget = allTargets.find((candidate) => candidate.revset === chosenRevset);
  const chosenLabel =
    chosenRevset === null
      ? null
      : (labels[chosenRevset] ?? (knownTarget === undefined ? revsetLabel(chosenRevset) : targetLabel(knownTarget)));
  const currentId = checkout === null ? null : shortIdText(checkout.workingCopy.shortId);
  const triggerPrefix = inputs.kind === "current" ? "Current:" : inputs.kind === "new" ? "New on:" : "Edit:";
  const triggerValue = inputs.kind === "current" ? (currentId ?? "@") : chosenLabel;
  const triggerTitle =
    inputs.kind === "current"
      ? checkout === null
        ? "Work in the checkout's current @"
        : `Work in the current @ ${currentId}: ${checkout.workingCopy.description || "(no description set)"}`
      : inputs.kind === "new"
        ? `Start a new change on ${inputs.target}`
        : `Edit ${inputs.target}`;

  const updateOpen = (nextOpen: boolean) => {
    if (!nextOpen) {
      blurActiveKeyboardInputWithin(inputRef.current);
      setQuery("");
    } else {
      void state.refetch();
    }
    setOpen(nextOpen);
  };
  const submit = (next: JjCheckoutInputs, label?: string) => {
    if (next.kind !== "current" && label !== undefined) {
      setLabels((current) => ({ ...current, [next.target]: label }));
    }
    onChange({ status: "ready", value: next });
    updateOpen(false);
  };

  const editAction = (row: Target) =>
    row.revision.immutable || row.revision.workingCopy ? null : (
      <HintButton
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 shrink-0 px-2 text-xs"
        hint={`Edit ${targetLabel(row)} itself (jj edit)`}
        aria-label={`Edit ${targetLabel(row)}`}
        onClick={() => submit({ kind: "edit", target: row.revset }, targetLabel(row))}
      >
        <Icon name="Edit" className="size-3.5" aria-hidden="true" />
        Edit
      </HintButton>
    );

  if (owner !== null) return <CheckoutOwnerNotice owner={owner} onOpen={() => void state.refetch()} />;

  return (
    <Popover open={open} onOpenChange={updateOpen}>
      <PopoverTrigger asChild disabled={projectId === null}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={projectId === null}
          aria-label="jj working copy"
          role="combobox"
          aria-expanded={open}
          className={cn(LIST_HOVER_TRANSITION, OPTION_BASE_CLASS_NAME, OPTION_INTERACTIVE_CLASS_NAME, OPTION_MUTED_CLASS_NAME)}
        >
          <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME} title={triggerTitle}>
            <Icon name="GitMerge" className={COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS} />
            <span className="flex min-w-0 items-baseline gap-1 truncate">
              <span data-promptbox-hide-compact="" className="shrink-0 text-muted-foreground">
                {triggerPrefix}
              </span>
              <span className="min-w-0 truncate font-medium text-foreground">{triggerValue}</span>
            </span>
          </span>
          <Icon name="ChevronDown" className={cn("shrink-0 text-muted-foreground", COARSE_POINTER_COMPACT_ICON_SIZE_CLASS)} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={16}
        mobileTitle="Work in:"
        autoFocusRef={inputRef}
        className={cn(BRANCH_PICKER_CONTENT_CLASS_NAME, "md:w-96 md:max-w-[min(24rem,calc(100vw-2rem))]")}
      >
        <BranchPickerNavigation highlight={searchHighlight} query={deferredQuery}>
          <BranchPickerSearch
            inputRef={inputRef}
            query={query}
            onQueryChange={setQuery}
            ariaLabel="Search revisions"
            placeholder="Search bookmarks and changes, or type a revset"
          />
          <div
            className="min-h-0 max-h-[60vh] overflow-y-auto overscroll-contain px-1 pb-1 pt-0 md:max-h-80"
            onWheel={(event) => event.stopPropagation()}
          >
            <BranchPickerSectionHeader label="Current:" sticky={false} />
            <BranchPickerRow
              value={CURRENT_ROW_VALUE}
              icon="GitMerge"
              selected={inputs.kind === "current"}
              title="Leave @ as it is"
              onSelect={() => submit(CURRENT_INPUTS)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                {checkout === null ? (
                  <span className="min-w-0 truncate text-muted-foreground">
                    {state.data?.status === "failed" ? state.data.message : "Reading @…"}
                  </span>
                ) : (
                  <>
                    <span className="min-w-0 truncate">
                      <ChangeId id={checkout.workingCopy.shortId} /> <Description text={checkout.workingCopy.description} />
                    </span>
                    {checkout.workingCopy.bookmarks.length === 0 ? null : (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {checkout.workingCopy.bookmarks.join(", ")}
                      </span>
                    )}
                  </>
                )}
              </span>
            </BranchPickerRow>
            <div className="my-1 h-px bg-border/60" />
            {busy ? (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                Another thread is using this checkout, so @ cannot be moved now.
              </p>
            ) : scope === null ? null : (
              <>
                <p className="px-2 pt-1 text-xs text-muted-foreground">
                  Pick a revision to start a new change on it, or Edit to work in that change itself.
                </p>
                <TargetRows
                  scope={scope}
                  targets={targetOptions}
                  truncated={targetsQuery.data?.truncated ?? false}
                  isLoading={targetsQuery.isLoading}
                  failed={targetsQuery.error !== null}
                  query={deferredQuery}
                  selectedRevset={chosenRevset}
                  verb="Start a new change on"
                  onSelect={(choice) => submit({ kind: "new", target: choice.revset }, choice.label)}
                  rowAction={editAction}
                />
              </>
            )}
          </div>
        </BranchPickerNavigation>
      </PopoverContent>
    </Popover>
  );
}
