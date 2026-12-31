import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import {
  DuelSeriesLookupSchema,
  DuelSeriesSchema,
  StartDuelSeriesSchema,
  type DuelSeries,
} from "@xyzw/contracts";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Alert } from "@/components/ui/Alert";
import { generateResourceBatchRequestId } from "../resourceBatches";
import { parseSafeDuelTargetId } from "../rankings";
import { computeDuelSeriesStats } from "../rankings/duelMetrics";
import { captureElementToPng } from "../rankings/domScreenshot";

function isRunning(series?: DuelSeries | null) {
  return series?.status === "running" || series?.status === "stopping";
}
export function useDuelSeries(roleId: string) {
  const client = useQueryClient();
  const base =
    "/api/v1/game/roles/" + encodeURIComponent(roleId) + "/duel-series";
  const queryKey = ["game", "duel-series", roleId];
  const [count, setCount] = useState("1");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [unknown, setUnknown] = useState<string | null>(null);
  const operation = useRef(false);
  const query = useQuery({
    queryKey,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { series } = DuelSeriesLookupSchema.parse(
        await apiFetch<unknown>(base, { signal, cache: "no-store" }),
      );
      if (series && series.roleId !== roleId) throw new Error("切磋角色不一致");
      return series;
    },
    refetchInterval: (q) => (isRunning(q.state.data) ? 1300 : false),
  });
  const series = query.data;
  const active = isRunning(series);
  useEffect(() => {
    if (!series || isRunning(series)) return;
    for (const mode of ["duel", undefined] as const)
      void client.invalidateQueries({
        queryKey: queryKeys.gameBattleReports(roleId, mode),
      });
  }, [series?.requestId, series?.status, client, roleId]);
  useEffect(() => {
    setError("");
    setUnknown(null);
    setCount("1");
  }, [roleId]);

  const submit = async (selection?: DuelSeries["selection"]) => {
    if (operation.current || (selection && (active || unknown))) return;
    const id = selection
      ? generateResourceBatchRequestId()
      : (unknown ?? series?.requestId);
    if (!id) return;
    const checking = !selection && Boolean(unknown);
    const input =
      selection &&
      StartDuelSeriesSchema.safeParse({ requestId: id, selection });
    if (input && !input.success) {
      setError("请核对对手 ID 和切磋次数（1–500）。");
      return;
    }
    operation.current = true;
    setSending(true);
    setError("");
    try {
      await client.cancelQueries({ queryKey });
      const url = selection
        ? base
        : base + "/" + id + (checking ? "" : "/stop");
      const result = DuelSeriesSchema.parse(
        await apiFetch<unknown>(
          url,
          checking
            ? { cache: "no-store" }
            : {
                method: "POST",
                body: input?.success ? JSON.stringify(input.data) : undefined,
              },
        ),
      );
      if (result.roleId !== roleId || result.requestId !== id)
        throw new Error("回执角色或请求号不一致");
      setUnknown(null);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
    } catch (e) {
      if (checking && e instanceof ApiClientError && e.status === 404) {
        setUnknown(null);
        setError("服务端未查到本次请求，请核对最近战报后再开始。");
      } else if (
        selection &&
        (!(e instanceof ApiClientError) || e.status >= 500 || e.status < 400)
      ) {
        setUnknown(id);
        setError("提交结果待核对，请按原请求号查询。");
      } else
        setError(
          e instanceof ApiClientError
            ? e.message
            : "切磋请求失败，请重新查询进度。",
        );
      void query.refetch();
    } finally {
      setSending(false);
      operation.current = false;
    }
  };
  function start(target: string, single: () => void) {
    if (active || sending || unknown || operation.current) return;
    const targetId = parseSafeDuelTargetId(target);
    if (!targetId || !/^[1-9]\d{0,2}$/.test(count) || Number(count) > 500) {
      setError("请输入有效的对手 ID 和 1–500 的整数次数。");
      return;
    }
    setError("");
    if (count === "1") single();
    else void submit({ source: "player", count: Number(count), targetId });
  }
  return {
    count,
    setCount,
    start,
    submit,
    series,
    active,
    busy: active || sending || !!unknown,
    sending,
    unknown,
    error: error || (query.isError ? "读取切磋进度失败，请重查。" : ""),
    refresh: query.refetch,
  };
}

type Controls = ReturnType<typeof useDuelSeries>;
export function DuelSeriesControls({
  control,
  disabled,
  peach = false,
  hideCountInput = false,
  targetIdFilter,
  includeChildrenInCapture = false,
  children,
}: {
  control: Controls;
  disabled?: boolean;
  peach?: boolean;
  hideCountInput?: boolean;
  targetIdFilter?: number;
  includeChildrenInCapture?: boolean;
  children?: ReactNode;
}) {
  const { series, active, busy, count, setCount } = control;
  const captureContainerRef = useRef<HTMLDivElement | null>(null);
  const seriesCardRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    tone: "ok" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setExportFeedback(null);
    setExporting(false);
  }, [series?.requestId, series?.status]);

  const rounds = series?.rounds ?? [];
  const selection = series?.selection;
  const stats = series ? computeDuelSeriesStats(series) : null;
  const showSeries = Boolean(
    series &&
      (active || peach === (selection?.source === "peach")) &&
      (targetIdFilter === undefined ||
        (selection?.source === "player" &&
          selection.targetId === targetIdFilter))
  );

  const handleExportScreenshot = async () => {
    if (!series || exporting) return;
    const targetEl =
      includeChildrenInCapture && children && captureContainerRef.current
        ? captureContainerRef.current
        : seriesCardRef.current;
    if (!targetEl) return;

    setExporting(true);
    setExportFeedback(null);
    try {
      const targetTag =
        series.selection.source === "player"
          ? `对手-${series.selection.targetId}`
          : `蟠桃园-${series.selection.date}`;
      const res = await captureElementToPng(targetEl, {
        filename: `切磋战果-${targetTag}-${series.createdAt.slice(0, 10)}`,
      });
      if (!mountedRef.current) return;
      setExportFeedback({
        tone: "ok",
        message: `已保存切磋战果截图（${res.filename}）。`,
      });
    } catch (error) {
      if (!mountedRef.current) return;
      setExportFeedback({
        tone: "danger",
        message:
          error instanceof Error && error.message
            ? error.message
            : "生成切磋战果截图失败，请稍后重试。",
      });
    } finally {
      if (mountedRef.current) {
        setExporting(false);
      }
    }
  };

  const progressPct =
    stats && stats.total > 0
      ? Math.min(100, Math.round((stats.completed / stats.total) * 100))
      : 0;
  const statusLabel = series
    ? {
        running: "切磋中",
        stopping: "当前场结束后停止",
        completed: "切磋完成",
        stopped: "已停止",
        interrupted: "切磋中断",
      }[series.status]
    : "";

  return (
    <div className="min-w-0 space-y-2.5 text-[13px]">
      {!peach && !hideCountInput && (
        <label className="flex items-center gap-3">
          <span className="shrink-0">切磋次数</span>
          <input
            type="range"
            className="min-w-0 flex-1 accent-[var(--accent-primary)]"
            min={1}
            max={500}
            aria-label="调整切磋次数"
            value={Number(count) || 1}
            disabled={busy || disabled}
            onChange={(e) => setCount(e.target.value)}
          />
          <Input
            className="h-9 w-20"
            aria-label="切磋次数"
            type="number"
            inputMode="numeric"
            min={1}
            max={500}
            step={1}
            value={count}
            disabled={busy || disabled}
            onChange={(e) => setCount(e.target.value)}
          />
        </label>
      )}
      {control.error && (
        <Alert tone="warn">
          {control.error}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={control.sending}
            onClick={() =>
              void (control.unknown ? control.submit() : control.refresh())
            }
          >
            重查进度
          </Button>
        </Alert>
      )}
      {(children || showSeries) && (
        <div ref={captureContainerRef} className="min-w-0 space-y-2.5">
          {children}
          {showSeries && series && stats && (
            <section
              ref={seriesCardRef}
              className="space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-white p-3.5 dark:bg-[var(--surface-panel)]"
            >
              <div
                className="flex flex-wrap items-center justify-between gap-2"
                aria-live="polite"
              >
                <div className="flex flex-wrap items-baseline gap-2">
                  <strong className="text-[14px] font-bold text-[var(--ink-primary)]">
                    切磋结果总结
                  </strong>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                    {selection?.source === "player"
                      ? `对手 ${selection.targetId}`
                      : "蟠桃园"}{" "}
                    · {stats.completed}/{stats.total} 场
                  </span>
                </div>
                <span className="font-mono text-[12px] font-bold tabular-nums">
                  <span className="text-[var(--accent-primary)]">
                    {stats.wins} 胜
                  </span>
                  <span className="mx-1 text-[var(--ink-muted)]">·</span>
                  <span className="text-[var(--status-danger)]">
                    {stats.losses} 负
                  </span>
                  {stats.unknown > 0 && (
                    <span className="ml-1.5 font-normal text-[var(--ink-muted)]">
                      · 待核对 {stats.unknown}
                    </span>
                  )}
                </span>
              </div>

              {stats.completed > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      胜 / 负
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums">
                      {stats.wins} / {stats.losses}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      胜率
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums">
                      {stats.winRateText}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      我方掉将率
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums">
                      {stats.selfDropRateText}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      敌方掉将率
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums">
                      {stats.opponentDropRateText}
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span
                    className={`font-semibold ${
                      series.status === "completed"
                        ? "text-[var(--accent-primary)]"
                        : series.status === "interrupted"
                          ? "text-[var(--status-warn)]"
                          : "text-[var(--ink-primary)]"
                    }`}
                  >
                    {statusLabel}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {stats.completed} / {stats.total} 场
                    </span>
                    {!active && rounds.length > 0 && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={exporting}
                        data-capture-ignore="true"
                        onClick={() => void handleExportScreenshot()}
                      >
                        <Download className="h-3.5 w-3.5" />
                        {exporting ? "生成截图中..." : "下载战果图片"}
                      </Button>
                    )}
                    {active && (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        data-capture-ignore="true"
                        disabled={
                          series.status === "stopping" || control.sending
                        }
                        onClick={() => void control.submit()}
                      >
                        {series.status === "stopping"
                          ? "正在停止…"
                          : "停止切磋"}
                      </Button>
                    )}
                  </div>
                </div>
                <div
                  role="progressbar"
                  aria-label="切磋进度"
                  aria-valuenow={stats.completed}
                  aria-valuemin={0}
                  aria-valuemax={stats.total}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] dark:bg-[var(--surface-fill)]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {exportFeedback && (
                <div data-capture-ignore="true">
                  <Alert tone={exportFeedback.tone}>
                    {exportFeedback.message}
                  </Alert>
                </div>
              )}

              {series.message && (
                <Alert tone="warn">
                  {series.message}
                  {series.inFlight ? " · 对手 " + series.inFlight : ""}
                </Alert>
              )}

              {rounds.length > 0 && (
                <details open={active}>
                  <summary className="cursor-pointer text-[12px] font-semibold text-[var(--ink-primary)]">
                    战斗日志 · {rounds.length} 条
                  </summary>
                  <ol className="mt-1.5 max-h-40 divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-2.5 text-[12px] tabular-nums dark:bg-[var(--surface-elevated)]">
                    {rounds
                      .slice()
                      .reverse()
                      .map((r, i) => (
                        <li
                          className="flex items-center justify-between gap-2 py-1.5"
                          key={r.reportId}
                        >
                          <span className="font-mono text-[var(--ink-muted)]">
                            #{rounds.length - i} · {r.targetId}
                          </span>
                          <span className="font-mono text-[var(--ink-secondary)]">
                            掉将 {r.selfDefeated ?? "—"} :{" "}
                            {r.opponentDefeated ?? "—"}
                          </span>
                          <span
                            className={`font-semibold ${
                              r.outcome === "win"
                                ? "text-[var(--accent-primary)]"
                                : r.outcome === "loss"
                                  ? "text-[var(--status-danger)]"
                                  : "text-[var(--ink-secondary)]"
                            }`}
                          >
                            {r.outcome === "win"
                              ? "胜利"
                              : r.outcome === "loss"
                                ? "失败"
                                : "结果未知"}
                          </span>
                        </li>
                      ))}
                  </ol>
                </details>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export function PeachDuelSeries({
  roleId,
  opponent,
  date,
  reportId,
}: {
  roleId: string;
  opponent: { id?: string | null; members: Array<{ id?: string | null }> };
  date: string;
  reportId?: string;
}) {
  const control = useDuelSeries(roleId);
  const ids = [
    ...new Set(
      opponent.members.flatMap((m) => {
        const id = parseSafeDuelTargetId(m.id ?? "");
        return id === null ? [] : [id];
      }),
    ),
  ];
  const club = opponent.id;
  return (
    <div className="space-y-2">
      <DuelSeriesControls control={control} peach />
      {!control.active && (
        <Button
          type="button"
          size="sm"
          disabled={!club || !ids.length || control.busy}
          onClick={() =>
            club &&
            void control.submit({
              source: "peach",
              date,
              reportId,
              opponentClubId: club,
              targetIds: ids,
            })
          }
        >
          切磋全部（{ids.length} 场）
        </Button>
      )}
    </div>
  );
}
