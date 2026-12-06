import { useEffect, useMemo, useState, type ReactNode } from "react";
import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { BranchPickerRow, BranchPickerSectionHeader } from "@/components/ui/branch-picker-primitives";
import { rpcContract, type Revision, type Target, type TargetScope } from "../contracts";
import { ChangeId, Description, shortIdText } from "./format";

const REVSET_DEBOUNCE_MS = 300;

export interface TargetChoice {
  revset: string;
  label: string;
  revision: Revision | null;
}

export function targetRowValue(target: Target): string {
  return `target:${target.kind}:${target.revset}`;
}

export const REVSET_ROW_VALUE = "target:revset";

export function targetLabel(target: Target): string {
  return target.name ?? shortIdText(target.revision.shortId);
}

function matches(target: Target, query: string): boolean {
  if (query === "") return true;
  return [target.name ?? "", target.revision.changeId, target.revision.description].some((field) =>
    field.toLowerCase().includes(query),
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function useTargets(scope: TargetScope | null, enabled: boolean) {
  return useRpcQuery({
    contract: rpcContract,
    method: "targets",
    input: { scope: scope ?? { kind: "environment", environmentId: "none" } },
    enabled: enabled && scope !== null,
  });
}

export function filterTargets(targets: readonly Target[], query: string): Target[] {
  const normalized = query.trim().toLowerCase();
  return targets.filter((target) => matches(target, normalized));
}

export function firstTargetHighlight(targets: readonly Target[], query: string): string | undefined {
  if (targets[0] !== undefined) return targetRowValue(targets[0]);
  return query.trim() === "" ? undefined : REVSET_ROW_VALUE;
}

function RevisionLine({ revision }: { revision: Revision }) {
  return (
    <span className="min-w-0 truncate text-xs text-muted-foreground">
      <ChangeId id={revision.shortId} /> <Description text={revision.description} />
    </span>
  );
}

const SECTIONS: { kind: Target["kind"]; label: string; icon: string }[] = [
  { kind: "bookmark", label: "Bookmarks:", icon: "GitBranch" },
  { kind: "remote-bookmark", label: "Remote bookmarks:", icon: "Cloud" },
  { kind: "head", label: "Unnamed heads:", icon: "Circle" },
];

export function TargetRows({
  scope,
  targets,
  truncated,
  isLoading,
  failed,
  query,
  selectedRevset,
  verb,
  onSelect,
  rowAction,
}: {
  scope: TargetScope;
  targets: readonly Target[];
  truncated: boolean;
  isLoading: boolean;
  failed: boolean;
  query: string;
  selectedRevset: string | null;
  verb: string;
  onSelect(choice: TargetChoice): void;
  rowAction?(target: Target): ReactNode;
}) {
  const grouped = useMemo(
    () => SECTIONS.map((section) => ({ ...section, rows: targets.filter((target) => target.kind === section.kind) })),
    [targets],
  );
  const revsetQuery = query.trim();
  return (
    <>
      {grouped.map((section) =>
        section.rows.length === 0 ? null : (
          <div key={section.kind}>
            <BranchPickerSectionHeader label={section.label} />
            {section.rows.map((target) => {
              const action = rowAction?.(target);
              const row = (
                <BranchPickerRow
                  key={targetRowValue(target)}
                  value={targetRowValue(target)}
                  icon={section.icon}
                  selected={target.revset === selectedRevset}
                  title={`${verb} ${targetLabel(target)}`}
                  onSelect={() => onSelect({ revset: target.revset, label: targetLabel(target), revision: target.revision })}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    {target.name === null ? (
                      <span className="min-w-0 truncate">
                        <ChangeId id={target.revision.shortId} /> <Description text={target.revision.description} />
                      </span>
                    ) : (
                      <>
                        <span className="min-w-0 truncate">{target.name}</span>
                        <RevisionLine revision={target.revision} />
                      </>
                    )}
                  </span>
                </BranchPickerRow>
              );
              return action === undefined || action === null ? (
                row
              ) : (
                <div key={targetRowValue(target)} className="group/target flex min-w-0 items-center gap-1">
                  <div className="min-w-0 flex-1">{row}</div>
                  {action}
                </div>
              );
            })}
          </div>
        ),
      )}
      {targets.length === 0 && revsetQuery === "" ? (
        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
          {isLoading ? "Loading revisions..." : failed ? "Could not load revisions." : "No bookmarks or heads found."}
        </p>
      ) : null}
      {truncated ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">Showing the first revisions only; search or enter a revset.</p>
      ) : null}
      {revsetQuery === "" ? null : (
        <RevsetRow scope={scope} revset={revsetQuery} verb={verb} selectedRevset={selectedRevset} onSelect={onSelect} />
      )}
    </>
  );
}

function RevsetRow({
  scope,
  revset,
  verb,
  selectedRevset,
  onSelect,
}: {
  scope: TargetScope;
  revset: string;
  verb: string;
  selectedRevset: string | null;
  onSelect(choice: TargetChoice): void;
}) {
  const debounced = useDebounced(revset, REVSET_DEBOUNCE_MS);
  const settled = debounced === revset;
  const resolved = useRpcQuery({
    contract: rpcContract,
    method: "resolveRevision",
    input: { scope, revset: debounced },
    enabled: debounced !== "",
  });
  const result = settled && resolved.data?.revset === revset ? resolved.data : undefined;
  return (
    <>
      <BranchPickerSectionHeader label="Revset:" />
      <BranchPickerRow
        value={REVSET_ROW_VALUE}
        icon="Code"
        disabled={result?.status !== "resolved"}
        selected={revset === selectedRevset}
        title={result?.status === "failed" ? result.message : `${verb} ${revset}`}
        onSelect={() => {
          if (result?.status === "resolved") onSelect({ revset, label: revset, revision: result.revision });
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="min-w-0 truncate font-mono">{revset}</span>
          {result === undefined ? (
            <span className="text-xs text-muted-foreground">Resolving…</span>
          ) : result.status === "resolved" ? (
            <RevisionLine revision={result.revision} />
          ) : (
            <span className="min-w-0 truncate text-xs text-destructive">{result.message}</span>
          )}
        </span>
      </BranchPickerRow>
    </>
  );
}
