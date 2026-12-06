import path from "node:path";
import { z } from "zod";
import { restoreTargetSchema, WORKSPACE_NAME_PREFIX } from "./contracts";

export const DEFAULT_BASE_REVSET = "{checkout}@-";

export const baseRevsetSettingSchema = z
  .string()
  .trim()
  .min(1, "Enter a revset, for example {checkout}@-")
  .max(4096);

export const jjPathSettingSchema = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => value === "" || path.isAbsolute(value), "Enter an absolute path to the jj binary, or leave it empty");

export const DEFAULT_GRAPH_COMMAND = "jj log";
export const DEFAULT_GRAPH_MAX_COMMITS = 500;

export const graphCommandSettingSchema = z.string().trim().min(1, "Enter a jj log command").max(4096);

export const graphMaxCommitsSettingSchema = z.number().int().min(10).max(10_000);

export function normalizeJjPath(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export function managedWorkspaceName(key: string): string {
  return `${WORKSPACE_NAME_PREFIX}${key}`;
}

export function isManagedWorkspaceName(name: string): boolean {
  return name.startsWith(WORKSPACE_NAME_PREFIX);
}

const BARE_SYMBOL = /^[A-Za-z0-9_](?:[A-Za-z0-9_./-]*[A-Za-z0-9_])?$/;

export function revsetSymbol(name: string): string {
  return BARE_SYMBOL.test(name) ? name : JSON.stringify(name);
}

export function resolveBaseRevset(template: string, names: { checkout: string; parent: string | null }): string {
  const checkout = revsetSymbol(names.checkout);
  const parent = names.parent === null ? checkout : revsetSymbol(names.parent);
  return template.replaceAll("{checkout}", checkout).replaceAll("{parent}", parent);
}

export const workspaceRecordSchema = z.object({
  workspaceName: z.string().min(1),
  repoPath: z.string().min(1).nullable(),
  hostId: z.string().min(1),
  adopted: z.boolean(),
  restore: restoreTargetSchema.nullable().catch(null),
});
export type WorkspaceRecord = z.infer<typeof workspaceRecordSchema>;

export function recordKey(pathKey: string): string {
  return `workspace:${pathKey}`;
}

export function parseWorkspaceRecord(value: unknown): WorkspaceRecord | null {
  const parsed = workspaceRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
