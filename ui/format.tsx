import { toast } from "sonner";
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { DiffFile, FileChange, ShortId } from "../contracts";

export const NO_DESCRIPTION = "(no description set)";

export function copyId(kind: string, value: string) {
  void experimental_copyToClipboard({ text: value }).then((copied) =>
    copied ? toast.success(`Copied ${kind} ${value}`) : toast.error(`Couldn't copy the ${kind}`),
  );
}

export function omittedMessage(file: DiffFile): string {
  if (file.omitted === "binary") return "Binary file not shown.";
  if (file.omitted === "too-large") return "This diff is too large to show here.";
  if (file.status === "renamed" || file.status === "copied") return "Content unchanged.";
  return "No diff to show.";
}

export function shortIdText(id: ShortId): string {
  return `${id.prefix}${id.rest}`;
}

export function ChangeId({ id, className }: { id: ShortId; className?: string }) {
  return (
    <span className={cn("font-mono", className)}>
      <span className="font-semibold text-foreground">{id.prefix}</span>
      <span className="text-muted-foreground">{id.rest}</span>
    </span>
  );
}

export function Description({ text }: { text: string }) {
  return text === "" ? <span className="italic text-muted-foreground">{NO_DESCRIPTION}</span> : <>{text}</>;
}

interface StatusGlyph {
  icon: string;
  label: string;
  className: string;
}

const STATUS_GLYPHS: Record<FileChange["status"], StatusGlyph> = {
  modified: { icon: "DiffModified", label: "Modified", className: "text-subtle-foreground" },
  added: { icon: "DiffAdded", label: "Added", className: "text-diff-added" },
  removed: { icon: "DiffRemoved", label: "Deleted", className: "text-diff-removed" },
  renamed: { icon: "DiffRenamed", label: "Renamed", className: "text-subtle-foreground" },
  copied: { icon: "Copy", label: "Copied", className: "text-subtle-foreground" },
};
const CONFLICT_GLYPH: StatusGlyph = { icon: "DiffConflict", label: "Conflict", className: "text-destructive" };

export function statusGlyph(file: Pick<FileChange, "status" | "conflict">): StatusGlyph {
  return file.conflict ? CONFLICT_GLYPH : STATUS_GLYPHS[file.status];
}

export function FileStatusIcon({ file, className }: { file: Pick<FileChange, "status" | "conflict">; className?: string }) {
  const glyph = statusGlyph(file);
  return <Icon name={glyph.icon} aria-label={glyph.label} className={cn("size-3 shrink-0", glyph.className, className)} />;
}

export function fileName(path: string): string {
  return path.split("/").at(-1) ?? path;
}

export function folderOf(path: string): string | undefined {
  const index = path.lastIndexOf("/");
  return index <= 0 ? undefined : `${path.slice(0, index)}/`;
}

export interface Totals {
  files: number;
  added: number;
  removed: number;
}

export function totalsOf(files: readonly Pick<FileChange, "added" | "removed">[]): Totals {
  return files.reduce<Totals>(
    (sum, file) => ({ files: sum.files + 1, added: sum.added + file.added, removed: sum.removed + file.removed }),
    { files: 0, added: 0, removed: 0 },
  );
}

export function Tally({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums", className)}>
      <span className="text-diff-added">+{added}</span>
      <span className="text-diff-removed">−{removed}</span>
    </span>
  );
}

export function filesLabel(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}
