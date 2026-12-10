import { defineRpcContract, type ExperimentalHostSignals } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const JJ_WORKSPACE_PROVIDER_ID = "jj-workspace";
export const JJ_CHECKOUT_PROVIDER_ID = "jj-checkout";
export const WORKSPACE_NAME_PREFIX = "bb-";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const pathSchema = z.string().min(1).max(16_384);
const jjPathSchema = z.string().min(1).max(4096).nullable();
const workspaceNameSchema = z.string().min(1).max(1024);
const changeIdSchema = z.string().regex(/^[k-z]{1,64}$/);
const revsetSchema = z.string().trim().min(1).max(4096);

export const shortIdSchema = z.object({ prefix: z.string(), rest: z.string() }).strict();
export type ShortId = z.infer<typeof shortIdSchema>;

export const restoreTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("edit"), changeId: changeIdSchema }),
  z.object({ kind: z.literal("new"), parents: z.array(changeIdSchema).min(1).max(64) }),
]);
export type RestoreTarget = z.infer<typeof restoreTargetSchema>;

export const discoveredWorkspaceSchema = z
  .object({
    name: z.string(),
    path: z.string().nullable(),
    changeId: shortIdSchema,
    description: z.string(),
  })
  .strict();
export type DiscoveredWorkspace = z.infer<typeof discoveredWorkspaceSchema>;

export const baseDescriptionSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("resolved"),
      revset: z.string(),
      changeId: shortIdSchema,
      description: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("failed"), revset: z.string(), message: z.string() }).strict(),
]);
export type BaseDescription = z.infer<typeof baseDescriptionSchema>;

const commitSummarySchema = z
  .object({ changeId: z.string(), shortId: shortIdSchema, description: z.string() })
  .strict();
export type CommitSummary = z.infer<typeof commitSummarySchema>;

export const revisionSchema = commitSummarySchema
  .extend({ immutable: z.boolean(), workingCopy: z.boolean() })
  .strict();
export type Revision = z.infer<typeof revisionSchema>;

export const targetSchema = z
  .object({
    kind: z.enum(["bookmark", "remote-bookmark", "head"]),
    name: z.string().nullable(),
    revset: z.string(),
    revision: revisionSchema,
  })
  .strict();
export type Target = z.infer<typeof targetSchema>;

export const targetListSchema = z.object({ targets: z.array(targetSchema), truncated: z.boolean() }).strict();
export type TargetList = z.infer<typeof targetListSchema>;

export const resolvedRevisionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("resolved"), revset: z.string(), revision: revisionSchema }).strict(),
  z.object({ status: z.literal("failed"), revset: z.string(), message: z.string() }).strict(),
]);
export type ResolvedRevision = z.infer<typeof resolvedRevisionSchema>;

export const fileChangeSchema = z
  .object({
    path: z.string(),
    oldPath: z.string().nullable(),
    status: z.enum(["modified", "added", "removed", "renamed", "copied"]),
    conflict: z.boolean(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
  })
  .strict();
export type FileChange = z.infer<typeof fileChangeSchema>;

const changeSummarySchema = commitSummarySchema
  .extend({ bookmarks: z.array(z.string()), empty: z.boolean(), conflict: z.boolean() })
  .strict();
export type ChangeSummary = z.infer<typeof changeSummarySchema>;

export const jjStatusSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z
    .object({
      kind: z.literal("jj"),
      name: z.string(),
      root: z.string(),
      repoDir: z.string(),
      stale: z.boolean(),
      workingCopy: changeSummarySchema,
      parents: z.array(changeSummarySchema),
      files: z.array(fileChangeSchema),
      filesTruncated: z.boolean(),
    })
    .strict(),
]);
export type JjStatus = z.infer<typeof jjStatusSchema>;
export type JjWorkspaceStatus = Extract<JjStatus, { kind: "jj" }>;

export const diffFileSchema = fileChangeSchema
  .extend({ patch: z.string().nullable(), omitted: z.enum(["binary", "too-large"]).nullable() })
  .strict();
export type DiffFile = z.infer<typeof diffFileSchema>;

export const jjDiffSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z
    .object({
      kind: z.literal("jj"),
      root: z.string(),
      changeId: z.string(),
      files: z.array(diffFileSchema),
      truncated: z.boolean(),
    })
    .strict(),
]);
export type JjDiff = z.infer<typeof jjDiffSchema>;

export const localBookmarkSchema = z.object({ name: z.string(), synced: z.boolean(), conflict: z.boolean() }).strict();

export const remoteBookmarkSchema = z
  .object({
    name: z.string(),
    remote: z.string(),
    tracked: z.boolean(),
    ahead: z.number().int().nonnegative().nullable(),
    behind: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const localTagSchema = z.object({ name: z.string(), conflict: z.boolean() }).strict();

export const remoteTagSchema = z.object({ name: z.string(), remote: z.string(), tracked: z.boolean() }).strict();

export const parentEdgeSchema = z.object({ commitId: z.string(), elided: z.boolean() }).strict();

export const graphCommitSchema = z
  .object({
    commitId: z.string(),
    changeIdPrefix: z.string(),
    changeIdRest: z.string(),
    commitIdShort: z.string(),
    parents: z.array(parentEdgeSchema),
    missingParents: z.boolean(),
    description: z.string(),
    authorName: z.string(),
    authorEmail: z.string(),
    timestamp: z.string(),
    localBookmarks: z.array(localBookmarkSchema),
    remoteBookmarks: z.array(remoteBookmarkSchema),
    localTags: z.array(localTagSchema),
    remoteTags: z.array(remoteTagSchema),
    workspaces: z.array(z.string()),
    currentWorkingCopy: z.boolean(),
    empty: z.boolean(),
    conflict: z.boolean(),
    divergent: z.boolean(),
    immutable: z.boolean(),
    root: z.boolean(),
  })
  .strict();
export type GraphCommit = z.infer<typeof graphCommitSchema>;
export type LocalBookmark = z.infer<typeof localBookmarkSchema>;
export type RemoteBookmark = z.infer<typeof remoteBookmarkSchema>;
export type LocalTag = z.infer<typeof localTagSchema>;
export type RemoteTag = z.infer<typeof remoteTagSchema>;

export const graphWorkspaceSchema = z.object({ name: z.string().max(1024), root: pathSchema }).strict();
export type GraphWorkspace = z.infer<typeof graphWorkspaceSchema>;

const graphReadSchema = z
  .object({
    workspaceRoot: z.string(),
    commits: z.array(graphCommitSchema),
    workspaces: z.array(graphWorkspaceSchema),
    currentWorkspace: z.string().nullable(),
    truncated: z.boolean(),
  })
  .strict();
export type GraphRead = z.infer<typeof graphReadSchema>;

export const graphResultSchema = z.discriminatedUnion("kind", [
  graphReadSchema.extend({ kind: z.literal("graph"), hostId: z.string(), command: z.string() }).strict(),
  z.object({ kind: z.literal("unavailable"), command: z.string(), message: z.string() }).strict(),
]);
export type GraphResult = z.infer<typeof graphResultSchema>;

export const workspaceThreadsSchema = z.object({ workspace: z.string(), threadIds: z.array(z.string()) }).strict();
export type WorkspaceThreads = z.infer<typeof workspaceThreadsSchema>;

export const commitIdSchema = z.string().regex(/^[0-9a-f]{4,64}$/);

export const commitDiffSchema = z
  .object({
    commitId: z.string(),
    description: z.string(),
    files: z.array(diffFileSchema),
    truncated: z.boolean(),
  })
  .strict();
export type CommitDiff = z.infer<typeof commitDiffSchema>;

export const GRAPH_TAB_ID = "graph";
export const GRAPH_SETTINGS_TAG = "graph-settings";
export const WORKSPACE_THREADS_TAG = "workspace-threads";

export const moveModeSchema = z.enum(["new", "edit"]);
export type MoveMode = z.infer<typeof moveModeSchema>;

export const moveResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("moved"), workingCopy: commitSummarySchema }).strict(),
  z.object({ status: z.literal("failed"), message: z.string().min(1) }).strict(),
]);
export type MoveResult = z.infer<typeof moveResultSchema>;

export const JJ_DIFF_TAB_ID = "jj-diff";

export const diffTabTargetSchema = z.object({ kind: z.literal("file"), path: z.string().min(1).max(16_384) }).strict();
export type DiffTabTarget = z.infer<typeof diffTabTargetSchema>;

const progressSchema = z
  .object({
    operationId: z.string().min(1),
    type: z.enum(["step", "output"]),
    text: z.string(),
  })
  .strict();

const failedSchema = z.object({ status: z.literal("failed"), message: z.string().min(1) }).strict();

export const hostContract = defineRpcContract({
  probe: {
    input: z.object({ jjPath: jjPathSchema, sourcePath: pathSchema }).strict(),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("available") }).strict(),
      z.object({ status: z.literal("unavailable"), message: z.string().min(1) }).strict(),
    ]),
  },
  describeBase: {
    input: z
      .object({
        jjPath: jjPathSchema,
        sourcePath: pathSchema,
        baseRevset: z.string().min(1).max(4096),
        parentWorkspace: workspaceNameSchema.nullable(),
      })
      .strict(),
    output: baseDescriptionSchema,
  },
  listWorkspaces: {
    input: z.object({ jjPath: jjPathSchema, sourcePath: pathSchema }).strict(),
    output: z.object({ workspaces: z.array(discoveredWorkspaceSchema) }).strict(),
  },
  resolveExisting: {
    input: z.object({ jjPath: jjPathSchema, sourcePath: pathSchema, path: pathSchema }).strict(),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("resolved"), path: z.string(), name: z.string() }).strict(),
      failedSchema,
    ]),
  },
  listTargets: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema }).strict(),
    output: targetListSchema,
  },
  resolveRevision: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema, revset: revsetSchema }).strict(),
    output: resolvedRevisionSchema,
  },
  create: {
    input: z
      .object({
        operationId: z.string().min(1),
        jjPath: jjPathSchema,
        sourcePath: pathSchema,
        pathKey: z.string().min(1).max(256),
        workspaceName: workspaceNameSchema,
        baseRevset: revsetSchema,
        target: revsetSchema.nullable(),
        parentWorkspace: workspaceNameSchema.nullable(),
        restore: restoreTargetSchema.nullable(),
      })
      .strict(),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("created"), path: z.string(), repoPath: z.string() }).strict(),
      failedSchema,
    ]),
  },
  prepareRemoval: {
    input: z
      .object({
        jjPath: jjPathSchema,
        path: pathSchema,
        workspaceName: workspaceNameSchema,
        repoPath: pathSchema.nullable(),
      })
      .strict(),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("ready"), target: restoreTargetSchema.nullable() }).strict(),
      failedSchema,
    ]),
  },
  remove: {
    input: z
      .object({
        operationId: z.string().min(1),
        jjPath: jjPathSchema,
        pathKey: z.string().min(1).max(256),
        path: pathSchema.nullable(),
        workspaceName: workspaceNameSchema.nullable(),
        repoPath: pathSchema.nullable(),
      })
      .strict(),
    output: z.discriminatedUnion("status", [z.object({ status: z.literal("removed") }).strict(), failedSchema]),
  },
  status: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema }).strict(),
    output: jjStatusSchema,
  },
  diff: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema }).strict(),
    output: jjDiffSchema,
  },
  moveAt: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema, revset: revsetSchema, mode: moveModeSchema }).strict(),
    output: moveResultSchema,
  },
  graph: {
    input: z
      .object({
        jjPath: jjPathSchema,
        path: pathSchema,
        args: z.array(z.string().max(16_384)).min(1).max(256),
        maxCommits: z.number().int().min(1).max(10_000),
      })
      .strict(),
    output: graphReadSchema,
  },
  commitDiff: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema, commitId: commitIdSchema }).strict(),
    output: commitDiffSchema,
  },
  watch: {
    input: z.object({ jjPath: jjPathSchema, path: pathSchema }).strict(),
    output: z.object({ repoDir: z.string() }).strict(),
  },
});

export const hostSignals = {
  progress: { payload: progressSchema },
  changed: { payload: z.object({ repoDir: z.string() }).strict() },
} satisfies ExperimentalHostSignals;

const idSchema = z.string().min(1).max(256);

export const targetScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project"), projectId: idSchema, hostId: idSchema.nullable() }).strict(),
  z.object({ kind: z.literal("environment"), environmentId: idSchema }).strict(),
]);
export type TargetScope = z.infer<typeof targetScopeSchema>;

const unavailableSchema = z.object({ kind: z.literal("unavailable"), message: z.string() }).strict();

export const checkoutOwnerSchema = z.object({ environmentId: z.string(), label: z.string() }).strict();
export type CheckoutOwner = z.infer<typeof checkoutOwnerSchema>;

export const environmentStatusSchema = z.union([jjStatusSchema, unavailableSchema]);
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;

export const environmentDiffSchema = z.union([jjDiffSchema, unavailableSchema]);
export type EnvironmentDiff = z.infer<typeof environmentDiffSchema>;

export function environmentTag(environmentId: string): string {
  return `jj:${environmentId}`;
}

export function threadTag(threadId: string): string {
  return `thread:${threadId}`;
}

export const rpcContract = defineRpcContract({
  describeBase: {
    input: z.object({ projectId: idSchema, hostId: idSchema.nullable() }).strict(),
    output: baseDescriptionSchema,
  },
  listExistingWorkspaces: {
    input: z.object({ projectId: idSchema, hostId: idSchema }).strict(),
    output: z.object({ workspaces: z.array(discoveredWorkspaceSchema) }).strict(),
  },
  targets: {
    input: z.object({ scope: targetScopeSchema }).strict(),
    output: targetListSchema,
  },
  resolveRevision: {
    input: z.object({ scope: targetScopeSchema, revset: revsetSchema }).strict(),
    output: resolvedRevisionSchema,
  },
  status: {
    input: z.object({ environmentId: idSchema }).strict(),
    output: environmentStatusSchema,
    tags: ({ environmentId }) => [environmentTag(environmentId)],
  },
  diff: {
    input: z.object({ environmentId: idSchema }).strict(),
    output: environmentDiffSchema,
    tags: ({ environmentId }) => [environmentTag(environmentId)],
  },
  moveAt: {
    input: z.object({ threadId: idSchema, revset: revsetSchema, mode: moveModeSchema }).strict(),
    output: moveResultSchema,
  },
  checkoutState: {
    input: z.object({ projectId: idSchema, hostId: idSchema.nullable() }).strict(),
    output: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("ready"),
          workingCopy: changeSummarySchema,
          busy: z.boolean(),
          owner: checkoutOwnerSchema.nullable(),
        })
        .strict(),
      z.object({ status: z.literal("failed"), message: z.string() }).strict(),
    ]),
  },
  threadEnvironment: {
    input: z.object({ threadId: idSchema }).strict(),
    output: z.object({ environmentId: z.string().nullable() }).strict(),
    tags: ({ threadId }) => [threadTag(threadId)],
  },
  graph: {
    input: z.object({ environmentId: idSchema }).strict(),
    output: graphResultSchema,
    tags: ({ environmentId }) => [environmentTag(environmentId), GRAPH_SETTINGS_TAG],
  },
  commitDiff: {
    input: z.object({ environmentId: idSchema, commitId: commitIdSchema }).strict(),
    output: commitDiffSchema,
  },
  workspaceThreads: {
    input: z.object({ hostId: idSchema, workspaces: z.array(graphWorkspaceSchema).max(256) }).strict(),
    output: z.object({ workspaces: z.array(workspaceThreadsSchema) }).strict(),
    tags: () => [WORKSPACE_THREADS_TAG],
  },
});
