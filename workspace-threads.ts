import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { GraphWorkspace, WorkspaceThreads } from "./contracts";

export type ThreadDirectory = Pick<BbPluginApi["sdk"], "environments" | "threads">;

export interface Location {
  hostId: string;
  path: string;
}

export type DirectoryThread = Awaited<ReturnType<ThreadDirectory["threads"]["list"]>>[number];
export type DirectoryEnvironment = Awaited<ReturnType<ThreadDirectory["environments"]["list"]>>[number];

const PAGE_SIZE = 500;

async function allPages<T>(page: (window: { limit: number; offset: number }) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const batch = await page({ limit: PAGE_SIZE, offset });
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

export async function environmentsAt(sdk: Pick<ThreadDirectory, "environments">, location: Location): Promise<DirectoryEnvironment[]> {
  const rows = await allPages((window) =>
    sdk.environments.list({ hostId: location.hostId, path: location.path, ...window }),
  );
  return rows.filter(
    (environment) =>
      environment.status !== "destroyed" && environment.hostId === location.hostId && environment.path === location.path,
  );
}

export async function threadsAt(sdk: ThreadDirectory, location: Location): Promise<DirectoryThread[]> {
  const environments = await environmentsAt(sdk, location);
  const threadLists = await Promise.all(
    environments.map((environment) =>
      allPages((window) => sdk.threads.list({ environmentId: environment.id, archived: false, ...window })),
    ),
  );
  const byId = new Map<string, DirectoryThread>();
  for (const thread of threadLists.flat()) {
    if (thread.archivedAt === null && thread.deletedAt === null) byId.set(thread.id, thread);
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export async function threadsByWorkspace(
  sdk: ThreadDirectory,
  hostId: string,
  workspaces: readonly GraphWorkspace[],
  onError: (workspace: GraphWorkspace, error: unknown) => void,
): Promise<WorkspaceThreads[]> {
  const results = await Promise.all(
    workspaces.map(async (workspace) => {
      try {
        const threads = await threadsAt(sdk, { hostId, path: workspace.root });
        return { workspace: workspace.name, threadIds: threads.map((thread) => thread.id) };
      } catch (error) {
        onError(workspace, error);
        return { workspace: workspace.name, threadIds: [] };
      }
    }),
  );
  return results.filter((entry) => entry.threadIds.length > 0);
}
