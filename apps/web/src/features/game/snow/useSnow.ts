import { useEffect } from "react";
import { queryKeys } from "@/lib/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SnowBatchSchema,
  SnowOverviewSchema,
  SnowStateSchema,
  snowRunning,
  type StartSnowBatch,
} from "@xyzw/contracts";
import { apiFetch } from "@/lib/api-client";
import { useH5Window } from "../h5Window";
import { newestSnowOverview, snowViewState, type SnowViewState } from "./snowInventory";

export function useSnow(roleId: string) {
  const client = useQueryClient();
  const h5 = useH5Window(roleId)?.active ?? false;
  const url = "/api/v1/game/roles/" + roleId + "/snow";
  const key = ["game", roleId, "snow"] as const;
  const post = (path: string, body: object) =>
    apiFetch<unknown>(url + path, {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
    });
  function owned<T extends { roleId: string }>(data: T) {
    if (data.roleId !== roleId) throw new Error("活动角色不一致，请重新打开窗口");
    return data;
  }
  const state = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const data = owned(
        SnowStateSchema.parse(await apiFetch<unknown>(url, { signal, cache: "no-store" })),
      );
      return snowViewState(data, client.getQueryData<SnowViewState>(key));
    },
    refetchInterval: (q) => (snowRunning(q.state.data?.batch) ? 1000 : false),
    staleTime: 0,
    retry: false,
  });
  const batch = state.data?.batch;
  const running = snowRunning(batch);
  const unresolved = !!batch?.inFlight || batch?.claims?.at(-1)?.confirmed === false;
  const control = useMutation({
    retry: false,
    mutationFn: async (input: StartSnowBatch | string) => {
      const stop = typeof input === "string";
      const raw = stop
        ? await post("/batches/" + input + "/stop", {})
        : await post("/batches", input);
      const result = owned(SnowBatchSchema.parse(raw));
      if (result.input.requestId !== (stop ? input : input.requestId))
        throw new Error("批次信息不一致，请刷新核对");
      return result;
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: key, exact: true });
    },
  });
  const live = useQuery({
    queryKey: [...key, "overview"],
    queryFn: async () => {
      const overview = owned(SnowOverviewSchema.parse(await post("/overview", {})));
      await client.invalidateQueries({ queryKey: key, exact: true });
      return overview;
    },
    enabled: !h5 && state.isSuccess && state.isFetchedAfterMount && !running && !unresolved,
    staleTime: 30000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useEffect(() => {
    if (batch?.completed && !running) {
      void client.invalidateQueries({ queryKey: queryKeys.gameResources(roleId) });
      void client.invalidateQueries({ queryKey: queryKeys.gameResourceLogs(roleId) });
    }
  }, [client, roleId, running, batch?.input.requestId, batch?.completed]);
  const overview = newestSnowOverview(roleId, live.data, state.data?.lastOverview);
  const busy = running || live.isFetching || control.isPending;
  const missingRead = batch?.status === "interrupted" && !batch.overview;
  const needsCheck =
    (unresolved || missingRead) && (!live.data || live.data.sampledAt <= batch.updatedAt);
  const disabled =
    busy ||
    h5 ||
    !!needsCheck ||
    !overview ||
    (!overview.claimed && live.isPending) ||
    live.isError ||
    state.isError ||
    control.isError ||
    !state.isFetchedAfterMount;
  const refresh = async () => {
    control.reset();
    const latest = await state.refetch();
    if (!h5 && latest.isSuccess && !snowRunning(latest.data.batch))
      await live.refetch({ cancelRefetch: false });
  };
  return {
    batch,
    running,
    busy,
    disabled,
    overview,
    h5,
    refresh,
    control,
    loading: state.isLoading || live.isFetching,
    logs: state.data?.logs ?? [],
    totals: state.data?.totals,
    error: state.error ?? control.error ?? live.error,
  };
}
