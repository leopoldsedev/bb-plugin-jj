import { describe, expect, it, vi } from "vitest";
import { parseWorkspaceEntries } from "./jj";
import { threadsAt, threadsByWorkspace, type ThreadDirectory } from "./workspace-threads";

describe("parseWorkspaceEntries", () => {
  it("keeps workspaces with or without a recorded root and skips lines jj could not render", () => {
    const entry = (name: string, root: string) =>
      `{"name":${JSON.stringify(name)},"root":${root},"current":false,"shortId":{"prefix":"k","rest":"x"},"description":""}`;
    const output = [
      entry("default", `"/repo"`),
      entry("old", "null"),
      entry("broken", "<Error: Cannot access /repo/.jj/repo/workspace_store/index>"),
      entry("tab\tname", `"/repo-ws"`),
      "",
    ].join("\n");
    expect(parseWorkspaceEntries(output).map(({ name, root }) => ({ name, root }))).toEqual([
      { name: "default", root: "/repo" },
      { name: "old", root: null },
      { name: "tab\tname", root: "/repo-ws" },
    ]);
  });
});

interface FakeEnvironment {
  id: string;
  hostId: string;
  path: string;
  status?: string;
}

interface FakeThread {
  id: string;
  environmentId: string;
  createdAt: number;
  archivedAt: number | null;
}

interface Page {
  limit: number;
  offset?: number;
}

function page<T>(rows: T[], { limit, offset = 0 }: Page): T[] {
  return rows.slice(offset, offset + limit);
}

function directory(environments: FakeEnvironment[], threads: FakeThread[]) {
  const listEnvironments = vi.fn(async ({ hostId, path, ...window }: { hostId?: string; path?: string } & Page) =>
    page(
      environments.filter((environment) => environment.hostId === hostId && environment.path === path),
      window,
    ),
  );
  const listThreads = vi.fn(
    async ({ environmentId, archived, ...window }: { environmentId?: string; archived?: boolean } & Page) =>
      page(
        threads
          .filter((thread) => thread.environmentId === environmentId)
          .filter((thread) => archived === undefined || (thread.archivedAt !== null) === archived)
          .map((thread) => ({ ...thread, deletedAt: null })),
        window,
      ),
  );
  const sdk = {
    environments: { list: listEnvironments },
    threads: { list: listThreads },
  } as unknown as ThreadDirectory;
  return { sdk, listEnvironments, listThreads };
}

describe("threadsByWorkspace", () => {
  it("maps each workspace root to its environments' unarchived threads in creation order", async () => {
    const { sdk, listThreads } = directory(
      [
        { id: "env_a", hostId: "host_1", path: "/repo" },
        { id: "env_b", hostId: "host_1", path: "/repo" },
        { id: "env_c", hostId: "host_1", path: "/repo-ws2" },
        { id: "env_other", hostId: "host_2", path: "/repo-ws2" },
      ],
      [
        { id: "thr_late", environmentId: "env_b", createdAt: 30, archivedAt: null },
        { id: "thr_early", environmentId: "env_a", createdAt: 10, archivedAt: null },
        { id: "thr_archived", environmentId: "env_a", createdAt: 20, archivedAt: 25 },
        { id: "thr_other_host", environmentId: "env_other", createdAt: 5, archivedAt: null },
      ],
    );
    const result = await threadsByWorkspace(
      sdk,
      "host_1",
      [
        { name: "default", root: "/repo" },
        { name: "ws2", root: "/repo-ws2" },
        { name: "ws3", root: "/repo-ws3" },
      ],
      () => undefined,
    );
    expect(result).toEqual([{ workspace: "default", threadIds: ["thr_early", "thr_late"] }]);
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ environmentId: "env_a", archived: false }));
  });

  it("reports a failed lookup and keeps the other workspaces", async () => {
    const { sdk, listEnvironments } = directory(
      [{ id: "env_a", hostId: "host_1", path: "/repo" }],
      [{ id: "thr_a", environmentId: "env_a", createdAt: 1, archivedAt: null }],
    );
    listEnvironments.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    const onError = vi.fn();
    const result = await threadsByWorkspace(
      sdk,
      "host_1",
      [
        { name: "broken", root: "/elsewhere" },
        { name: "default", root: "/repo" },
      ],
      onError,
    );
    expect(result).toEqual([{ workspace: "default", threadIds: ["thr_a"] }]);
    expect(onError).toHaveBeenCalledWith({ name: "broken", root: "/elsewhere" }, expect.any(Error));
  });
});

describe("threadsAt", () => {
  it("skips destroyed environments and lists a thread once", async () => {
    const { sdk } = directory(
      [
        { id: "env_a", hostId: "host_1", path: "/repo" },
        { id: "env_a", hostId: "host_1", path: "/repo" },
        { id: "env_gone", hostId: "host_1", path: "/repo", status: "destroyed" },
      ],
      [
        { id: "thr_a", environmentId: "env_a", createdAt: 1, archivedAt: null },
        { id: "thr_gone", environmentId: "env_gone", createdAt: 2, archivedAt: null },
      ],
    );
    const threads = await threadsAt(sdk, { hostId: "host_1", path: "/repo" });
    expect(threads.map((thread) => thread.id)).toEqual(["thr_a"]);
  });

  it("reads every page of environments and threads", async () => {
    const environments = Array.from({ length: 501 }, (_, index) => ({
      id: `env_${index}`,
      hostId: "host_1",
      path: "/repo",
      status: index === 500 ? "ready" : "destroyed",
    }));
    const threads = Array.from({ length: 1001 }, (_, index) => ({
      id: `thr_${index}`,
      environmentId: "env_500",
      createdAt: index,
      archivedAt: null,
    }));
    const { sdk } = directory(environments, threads);
    const found = await threadsAt(sdk, { hostId: "host_1", path: "/repo" });
    expect(found).toHaveLength(1001);
    expect(found.at(-1)?.id).toBe("thr_1000");
  });
});
