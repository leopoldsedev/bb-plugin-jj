import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract, type EnvironmentDiff, type EnvironmentStatus, type JjWorkspaceStatus } from "../contracts";

export function useJjStatus(environmentId: string | null, enabled = true) {
  const query = useRpcQuery({
    contract: rpcContract,
    method: "status",
    input: { environmentId: environmentId ?? "none" },
    enabled: enabled && environmentId !== null,
  });
  const data: EnvironmentStatus | undefined = environmentId === null ? undefined : query.data;
  return { ...query, data };
}

export function useJjWorkspace(environmentId: string | null, enabled = true): JjWorkspaceStatus | null {
  const { data } = useJjStatus(environmentId, enabled);
  return data?.kind === "jj" ? data : null;
}

export function useThreadEnvironmentId(threadId: string, environment: { id: string } | null): string | null {
  const query = useRpcQuery({
    contract: rpcContract,
    method: "threadEnvironment",
    input: { threadId },
    enabled: environment === null,
  });
  return environment?.id ?? query.data?.environmentId ?? null;
}

export function useJjDiff(environmentId: string | null, enabled: boolean) {
  const query = useRpcQuery({
    contract: rpcContract,
    method: "diff",
    input: { environmentId: environmentId ?? "none" },
    enabled: enabled && environmentId !== null,
  });
  const data: EnvironmentDiff | undefined = environmentId === null ? undefined : query.data;
  return { ...query, data };
}
