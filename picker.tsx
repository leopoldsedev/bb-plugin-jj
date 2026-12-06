import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRpc, type JsonValue, type PluginEnvironmentProviderInputsProps } from "@get-bb/plugin-sdk/app";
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
import { messageOf, type BaseDescription, type DiscoveredWorkspace, type rpcContract, type TargetScope } from "./contracts";
import type { JjWorkspaceInputs } from "./inputs";
import { ChangeId, Description, NO_DESCRIPTION } from "./ui/format";
import { filterTargets, firstTargetHighlight, TargetRows, targetLabel, useTargets } from "./ui/target-list";

const NEW_INPUTS: JjWorkspaceInputs = { kind: "new" };

type Intent = "new" | "existing";

const NEW_ROW_VALUE = "intent:new";
const EXISTING_ROW_VALUE = "intent:existing";
const DEFAULT_ROW_VALUE = "start:default";
const FULL_CHANGE_ID = /^[k-z]{32}$/;

function workspaceRowValue(name: string): string {
  return `workspace:${name}`;
}

export function selectedExistingPath(value: JsonValue | null): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value.kind === "existing" && typeof value.path === "string" ? value.path : null;
}

export function selectedTarget(value: JsonValue | null): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value.kind !== "existing" && typeof value.target === "string" ? value.target : null;
}

function pathLabel(path: string): string {
  return path.split("/").filter(Boolean).slice(-2).join("/") || path;
}

function revsetLabel(revset: string): string {
  return FULL_CHANGE_ID.test(revset) ? revset.slice(0, 8) : revset;
}

interface WorkspacesState {
  key: string;
  workspaces: readonly DiscoveredWorkspace[];
  loading: boolean;
  error: boolean;
}

function emptyWorkspacesMessage(state: WorkspacesState | null): string {
  if (state === null) return "Select Existing workspace to load workspaces.";
  if (state.loading) return "Loading workspaces...";
  if (state.error) return "Could not load workspaces. Select Existing workspace to retry.";
  if (state.workspaces.length === 0) return "This repository has no other workspaces.";
  return "No matching workspaces.";
}

export function JjWorkspaceInputsControl({ projectId, target, value, onChange }: PluginEnvironmentProviderInputsProps) {
  const hostId = target.kind === "existing-host" ? target.hostId : null;
  const scopeKey = `${projectId ?? ""}\u0000${hostId ?? ""}`;
  const scope = useMemo<TargetScope | null>(
    () => (projectId === null ? null : { kind: "project", projectId, hostId }),
    [projectId, hostId],
  );
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionsScrollRef = useRef<HTMLDivElement>(null);
  const [base, setBase] = useState<{ key: string; result: BaseDescription } | null>(null);
  const [baseRefresh, setBaseRefresh] = useState(0);
  const [workspacesState, setWorkspacesState] = useState<WorkspacesState | null>(null);
  const workspacesRequest = useRef(0);
  const [labels, setLabels] = useState<Record<string, string>>({});

  const existingPath = selectedExistingPath(value);
  const startRevset = selectedTarget(value);
  const selectedIntent: Intent = existingPath === null ? "new" : "existing";
  const [intent, setIntent] = useState<Intent>(selectedIntent);
  const targetsQuery = useTargets(scope, open && intent === "new");

  useEffect(() => {
    if (value === null) onChange({ status: "ready", value: NEW_INPUTS });
  }, [value, onChange]);

  useEffect(() => {
    if (projectId === null) return;
    let active = true;
    void rpc.call("describeBase", { projectId, hostId }).then(
      (result) => {
        if (active) setBase({ key: scopeKey, result });
      },
      (error: unknown) => {
        if (active) setBase({ key: scopeKey, result: { status: "failed", revset: "", message: messageOf(error) } });
      },
    );
    return () => {
      active = false;
    };
  }, [rpc, projectId, hostId, baseRefresh]);

  useRealtime("settings-changed", () => setBaseRefresh((current) => current + 1));

  const refreshWorkspaces = useCallback(async () => {
    const request = ++workspacesRequest.current;
    if (projectId === null || hostId === null) {
      setWorkspacesState(null);
      return;
    }
    setWorkspacesState({ key: scopeKey, workspaces: [], loading: true, error: false });
    try {
      const result = await rpc.call("listExistingWorkspaces", { projectId, hostId });
      if (request === workspacesRequest.current) {
        setWorkspacesState({ key: scopeKey, workspaces: result.workspaces, loading: false, error: false });
      }
    } catch {
      if (request === workspacesRequest.current) {
        setWorkspacesState({ key: scopeKey, workspaces: [], loading: false, error: true });
      }
    }
  }, [rpc, projectId, hostId]);

  useEffect(() => {
    if (open) setIntent(selectedIntent);
  }, [open, selectedIntent]);

  useEffect(() => {
    if (optionsScrollRef.current) optionsScrollRef.current.scrollTop = 0;
  }, [intent, query]);

  const scopedBase = base?.key === scopeKey ? base.result : null;
  const scopedWorkspaces = workspacesState?.key === scopeKey ? workspacesState : null;
  const workspaces = scopedWorkspaces?.workspaces ?? [];
  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const workspaceOptions = workspaces.filter((workspace) =>
    [workspace.name, workspace.path ?? "", workspace.description].some((field) =>
      field.toLowerCase().includes(normalizedQuery),
    ),
  );
  const allTargets = targetsQuery.data?.targets ?? [];
  const targetOptions = useMemo(() => filterTargets(allTargets, deferredQuery), [allTargets, deferredQuery]);
  const existingWorkspace = workspaces.find((workspace) => workspace.path === existingPath);
  const firstSelectableWorkspace = workspaceOptions.find((workspace) => workspace.path !== null);
  const searchHighlight =
    intent === "existing"
      ? firstSelectableWorkspace === undefined
        ? undefined
        : workspaceRowValue(firstSelectableWorkspace.name)
      : normalizedQuery === ""
        ? DEFAULT_ROW_VALUE
        : firstTargetHighlight(targetOptions, deferredQuery);

  const defaultRevset = scopedBase?.revset || "base revset";
  const knownTarget = allTargets.find((candidate) => candidate.revset === startRevset);
  const startLabel =
    startRevset === null
      ? defaultRevset
      : (labels[startRevset] ?? (knownTarget === undefined ? revsetLabel(startRevset) : targetLabel(knownTarget)));
  const triggerPrefix = existingPath === null ? "From:" : "Reuse:";
  const triggerValue = existingPath === null ? startLabel : (existingWorkspace?.name ?? pathLabel(existingPath));
  const defaultTitle =
    scopedBase?.status === "resolved"
      ? `New jj workspace from ${scopedBase.revset}: ${scopedBase.description || NO_DESCRIPTION}`
      : scopedBase?.status === "failed"
        ? scopedBase.message
        : "New jj workspace";
  const triggerTitle =
    existingPath ?? (startRevset === null ? defaultTitle : `New jj workspace from ${startRevset}`);

  const updateOpen = (nextOpen: boolean) => {
    if (!nextOpen) {
      blurActiveKeyboardInputWithin(inputRef.current);
      setQuery("");
    } else {
      setBaseRefresh((current) => current + 1);
      if (selectedIntent === "existing") void refreshWorkspaces();
    }
    setOpen(nextOpen);
  };
  const submit = (next: JjWorkspaceInputs) => {
    onChange({ status: "ready", value: next });
    updateOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={updateOpen}>
      <PopoverTrigger asChild disabled={projectId === null}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={projectId === null}
          aria-label="jj workspace"
          role="combobox"
          aria-expanded={open}
          className={cn(LIST_HOVER_TRANSITION, OPTION_BASE_CLASS_NAME, OPTION_INTERACTIVE_CLASS_NAME, OPTION_MUTED_CLASS_NAME)}
        >
          <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME} title={triggerTitle}>
            <Icon name="FolderGit" className={COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS} />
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
        className={cn(BRANCH_PICKER_CONTENT_CLASS_NAME, "md:w-80 md:max-w-[min(20rem,calc(100vw-2rem))]")}
      >
        <BranchPickerNavigation highlight={searchHighlight} query={deferredQuery}>
          <BranchPickerSearch
            inputRef={inputRef}
            query={query}
            onQueryChange={setQuery}
            ariaLabel={intent === "new" ? "Search revisions" : "Search workspaces"}
            placeholder={intent === "new" ? "Search bookmarks and changes, or type a revset" : "Search workspaces"}
          />
          <div
            ref={optionsScrollRef}
            className="min-h-0 max-h-[60vh] overflow-y-auto overscroll-contain px-1 pb-1 pt-0 md:h-80"
            onWheel={(event) => event.stopPropagation()}
          >
            <BranchPickerSectionHeader label="Work in:" sticky={false} />
            <BranchPickerRow
              value={NEW_ROW_VALUE}
              icon="Plus"
              selected={intent === "new"}
              title="Create a jj workspace for this thread"
              onSelect={() => {
                setIntent("new");
                setQuery("");
              }}
            >
              <span className="min-w-0 flex-1 truncate">New workspace</span>
            </BranchPickerRow>
            <BranchPickerRow
              value={EXISTING_ROW_VALUE}
              icon="FolderGit"
              disabled={projectId === null || hostId === null}
              selected={intent === "existing"}
              title="Use a jj workspace of this repository that you already have"
              onSelect={() => {
                setIntent("existing");
                setQuery("");
                void refreshWorkspaces();
              }}
            >
              <span className="min-w-0 flex-1 truncate">Existing workspace</span>
            </BranchPickerRow>
            <div className="my-1 h-px bg-border/60" />
            {intent === "new" ? (
              <>
                <BranchPickerSectionHeader label="Start from:" />
                {normalizedQuery === "" ? (
                  <BranchPickerRow
                    value={DEFAULT_ROW_VALUE}
                    icon="GitMerge"
                    selected={existingPath === null && startRevset === null}
                    title={defaultTitle}
                    onSelect={() => submit(NEW_INPUTS)}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="min-w-0 truncate">
                        Default: <span className="font-mono">{defaultRevset}</span>
                      </span>
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {scopedBase === null ? (
                          "Resolving…"
                        ) : scopedBase.status === "resolved" ? (
                          <>
                            <ChangeId id={scopedBase.changeId} /> <Description text={scopedBase.description} />
                          </>
                        ) : (
                          <span className="text-destructive">{scopedBase.message}</span>
                        )}
                      </span>
                    </span>
                  </BranchPickerRow>
                ) : null}
                {scope === null ? null : (
                  <TargetRows
                    scope={scope}
                    targets={targetOptions}
                    truncated={targetsQuery.data?.truncated ?? false}
                    isLoading={targetsQuery.isLoading}
                    failed={targetsQuery.error !== null}
                    query={deferredQuery}
                    selectedRevset={existingPath === null ? startRevset : null}
                    verb="Start a new workspace on"
                    onSelect={(choice) => {
                      setLabels((current) => ({ ...current, [choice.revset]: choice.label }));
                      submit({ kind: "new", target: choice.revset });
                    }}
                  />
                )}
              </>
            ) : (
              <>
                <BranchPickerSectionHeader label="Existing workspace:" />
                {workspaceOptions.length === 0 ? (
                  <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                    {emptyWorkspacesMessage(scopedWorkspaces)}
                  </p>
                ) : null}
                {workspaceOptions.map((workspace) => (
                  <BranchPickerRow
                    key={workspace.name}
                    value={workspaceRowValue(workspace.name)}
                    icon="FolderGit"
                    selected={workspace.path !== null && workspace.path === existingPath}
                    disabled={workspace.path === null}
                    title={workspace.path ?? `${workspace.name} has no recorded path`}
                    onSelect={() => {
                      if (workspace.path !== null) submit({ kind: "existing", path: workspace.path });
                    }}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="min-w-0 truncate font-medium">{workspace.name}</span>
                      <span className="min-w-0 truncate text-left text-xs text-muted-foreground [direction:rtl]">
                        <bdi dir="ltr">{workspace.path ?? "no recorded path"}</bdi>
                      </span>
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        <ChangeId id={workspace.changeId} /> <Description text={workspace.description} />
                      </span>
                    </span>
                  </BranchPickerRow>
                ))}
              </>
            )}
          </div>
        </BranchPickerNavigation>
      </PopoverContent>
    </Popover>
  );
}
