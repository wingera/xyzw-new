import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Flag, Gift, RefreshCw, Swords, Users } from "lucide-react";
import { formatHeroLabel } from "@xyzw/shared";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { useAutoFetch } from "@/lib/useAutoFetch";
import { PeachDuelSeries } from "./DuelSeriesControls";
import { fetchCampRecordsRaw, fetchGameContactsRaw, fetchPeachLiveRaw, fetchSaltGroupsRaw } from "@/features/game/api";
import { isAbortError } from "@/features/game/campPreview";
import {
  buildCampRecordsRequest,
  buildGameContactsRequest,
  buildSaltGroupsRequest,
  CAMP_RECORDS_KIND_LABELS,
  formatNullableInteger,
  formatNullableText,
  formatReadQueryError,
  parseSafeContactTargetId,
  PEACH_LIVE_STATUS_META,
  SALT_GROUPS_STATUS_META,
  validateCampRecordsResponse,
  validateGameContactsResponse,
  validatePeachLiveResponse,
  validateSaltGroupsResponse,
  type CampRecords,
  type CampRecordsKind,
  type GameContacts,
  type GameContactsSource,
  type PeachLive,
  type SaltGroups,
} from "@/features/game/gameQueries";
import { formatPowerCompact, formatPowerDisplay } from "@/features/game/rankings";
import {
  getMostRecentShanghaiWeekday,
  getTodayShanghaiDate,
} from "@/features/game/reportCanvasExport";
import { WeekdayDatePicker } from "@/features/game/components/war/WeekdayDatePicker";
import {
  ALLIANCE_BADGE_CLASS,
  ALLIANCE_INFERENCE_DISCLAIMER,
  formatAllianceHint,
  formatShanghaiDateTime,
} from "@/features/game/warAnalytics";

/* ==================== 1. 营地记录（POST /camp/records） ==================== */

export function CampRecordsCard({
  roleId,
  compact = false,
  autoLoad = false,
  initialData,
}: {
  roleId: string;
  compact?: boolean;
  autoLoad?: boolean;
  initialData?: CampRecords | null;
}) {
  const [kind, setKind] = useState<CampRecordsKind>(
    initialData?.kind ?? "attack"
  );
  const [drawPage, setDrawPage] = useState<number>(
    initialData?.kind === "draw" ? initialData.page : 1
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CampRecords | null>(initialData ?? null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (initialData) return;
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setData(null);
    setError(null);
    setLoading(false);
    setDrawPage(1);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [roleId, initialData]);

  const runQuery = async (targetKind: CampRecordsKind, page = 1) => {
    seqRef.current += 1;
    const mySeq = seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const req = buildCampRecordsRequest(targetKind, page);
      const raw = await fetchCampRecordsRaw(roleId, req, ctrl.signal);
      if (mySeq !== seqRef.current) return;
      const checked = validateCampRecordsResponse(raw, {
        roleId,
        kind: targetKind,
        page: targetKind === "draw" ? page : undefined,
      });
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      setData(checked.data);
      if (checked.data.kind === "draw") {
        setDrawPage(checked.data.page);
      }
    } catch (err) {
      if (mySeq !== seqRef.current || isAbortError(err)) return;
      setError(formatReadQueryError(err, "查询营地记录"));
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  };

  useAutoFetch(autoLoad && !initialData ? `${roleId}:${kind}` : null, () => runQuery(kind, 1));
  const matchedData =
    data && data.roleId === roleId && data.kind === kind ? data : null;
  const Wrapper = compact ? "section" : Panel;

  return (
    <Wrapper
      className={
        compact
          ? "min-w-0 max-w-full space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5"
          : "min-w-0 max-w-full space-y-3 p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
          <Flag className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>篝火营地记录查询（只读）</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={loading}
          onClick={() => void runQuery(kind, kind === "draw" ? drawPage : 1)}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          {loading ? "查询中..." : `查询${CAMP_RECORDS_KIND_LABELS[kind]}`}
        </Button>
      </div>

      <Tabs<CampRecordsKind>
        value={kind}
        onValueChange={(next) => {
          setKind(next);
          setData(null);
          setError(null);
          if (next === "draw") setDrawPage(1);
        }}
        items={[
          { value: "attack", label: "个人进攻" },
          { value: "group", label: "分组榜" },
          { value: "player", label: "个人榜" },
          { value: "draw", label: "抽奖记录" },
        ]}
      />

      {kind === "attack" && (
        <p className="text-[11px] text-[var(--ink-muted)]">
          此视图仅展示当前角色的个人进攻记录，与全营战报来源不同，请勿相加统计。
        </p>
      )}

      {error && <Alert tone="danger">{error}</Alert>}

      {!matchedData ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/45 p-4 text-center text-[12px] text-[var(--ink-muted)]">
          点击右上角「查询{CAMP_RECORDS_KIND_LABELS[kind]}」按需读取数据（每分钟限流 12 次）。
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
            <span>查询时间：{formatShanghaiDateTime(matchedData.checkedAt)}</span>
            <span>共 {matchedData.items.length} 条</span>
          </div>

          {matchedData.kind === "attack" && (
            matchedData.items.length === 0 ? (
              <div className="rounded-[10px] bg-[var(--surface-fill)]/40 p-3 text-center text-[12px] text-[var(--ink-secondary)]">
                暂无个人进攻记录。
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] text-[12px]">
                {matchedData.items.map((row, idx) => (
                  <div
                    key={`${row.foughtAt}-${row.opponentId ?? idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          tone={
                            row.isWin === true
                              ? "ok"
                              : row.isWin === false
                                ? "danger"
                                : "neutral"
                          }
                        >
                          {row.isWin === true
                            ? "胜"
                            : row.isWin === false
                              ? "负"
                              : "未知"}
                        </Badge>
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {formatNullableText(row.name, "未知目标")}
                        </span>
                        {row.clubName && (
                          <span className="text-[11px] text-[var(--ink-secondary)]">
                            [{row.clubName}]
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {row.opponentId ? `对手 ID ${row.opponentId}` : ""}
                        {row.power ? ` · 战力 ${formatPowerCompact(row.power)}` : ""}
                        {row.difficulty !== null ? ` · 难度 ${row.difficulty}` : ""}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {formatShanghaiDateTime(row.foughtAt)}
                    </span>
                  </div>
                ))}
              </div>
            )
          )}

          {matchedData.kind === "group" && (
            <div
              role="region"
              tabIndex={0}
              aria-label="营地分组榜"
              className="max-h-64 overflow-auto rounded-[10px] border border-[var(--border-subtle)]"
            >
              <table className="w-full min-w-[440px] border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/45 text-[11px] text-[var(--ink-secondary)]">
                    <th className="px-3 py-1.5">排名</th>
                    <th className="px-3 py-1.5">俱乐部</th>
                    <th className="px-3 py-1.5">战力</th>
                    <th className="px-3 py-1.5">分组</th>
                    <th className="px-3 py-1.5 text-right">积分</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                  {matchedData.items.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center font-sans text-[var(--ink-secondary)]">
                        暂无分组榜数据
                      </td>
                    </tr>
                  ) : (
                    matchedData.items.map((row) => (
                      <tr key={row.clubId}>
                        <td className="px-3 py-1.5">
                          {row.rank !== null ? `#${row.rank}` : "未知"}
                        </td>
                        <td className="px-3 py-1.5 font-sans">
                          <div className="font-medium text-[var(--ink-primary)]">
                            {formatNullableText(row.name)}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                            团 ID {row.clubId}
                            {row.serverId ? ` · 区服 ${row.serverId}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-1.5" title={row.power ?? undefined}>
                          {row.power ? formatPowerCompact(row.power) : "未知"}
                        </td>
                        <td className="px-3 py-1.5">
                          {formatNullableInteger(row.division)}
                        </td>
                        <td className="px-3 py-1.5 text-right font-semibold text-[var(--accent-primary)]">
                          {formatNullableInteger(row.score)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {matchedData.kind === "player" && (
            <div className="space-y-2">
              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/40 px-3 py-2 text-[12px]">
                <span className="font-semibold text-[var(--ink-primary)]">
                  我的排名：
                </span>
                {matchedData.myRank ? (
                  <span className="font-mono tabular-nums">
                    {matchedData.myRank.rank !== null
                      ? `#${matchedData.myRank.rank}`
                      : "未上榜"}{" "}
                    · {formatNullableText(matchedData.myRank.name)} · 积分{" "}
                    {formatNullableInteger(matchedData.myRank.score)}
                  </span>
                ) : (
                  <span className="text-[var(--ink-muted)]">
                    暂未上榜（myRank 为 null）
                  </span>
                )}
              </div>
              <div
                role="region"
                tabIndex={0}
                aria-label="营地个人榜"
                className="max-h-64 overflow-auto rounded-[10px] border border-[var(--border-subtle)]"
              >
                <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/45 text-[11px] text-[var(--ink-secondary)]">
                      <th className="px-3 py-1.5">排名</th>
                      <th className="px-3 py-1.5">玩家 / 俱乐部</th>
                      <th className="px-3 py-1.5">战力</th>
                      <th className="px-3 py-1.5 text-right">积分</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                    {matchedData.items.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-4 text-center font-sans text-[var(--ink-secondary)]">
                          暂无个人榜数据
                        </td>
                      </tr>
                    ) : (
                      matchedData.items.map((row) => (
                        <tr key={row.playerId}>
                          <td className="px-3 py-1.5">
                            {row.rank !== null ? `#${row.rank}` : "未知"}
                          </td>
                          <td className="px-3 py-1.5 font-sans">
                            <div className="font-medium text-[var(--ink-primary)]">
                              {formatNullableText(row.name)}
                              {row.clubName ? (
                                <span className="ml-1 text-[11px] text-[var(--ink-muted)]">
                                  [{row.clubName}]
                                </span>
                              ) : null}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                              ID {row.playerId}
                              {row.serverId ? ` · 区服 ${row.serverId}` : ""}
                            </div>
                          </td>
                          <td className="px-3 py-1.5" title={row.power ?? undefined}>
                            {row.power ? formatPowerCompact(row.power) : "未知"}
                          </td>
                          <td className="px-3 py-1.5 text-right font-semibold text-[var(--accent-primary)]">
                            {formatNullableInteger(row.score)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {matchedData.kind === "draw" && (
            <div className="space-y-2">
              {matchedData.items.length === 0 ? (
                <div className="rounded-[10px] bg-[var(--surface-fill)]/40 p-3 text-center text-[12px] text-[var(--ink-secondary)]">
                  第 {matchedData.page} 页暂无抽奖记录。
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] text-[12px]">
                  {matchedData.items.map((row, idx) => (
                    <div
                      key={`${row.createdAt}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 font-mono tabular-nums"
                    >
                      <div>
                        <span className="text-[var(--ink-primary)]">
                          {row.reward
                            ? `type ${row.reward.type} / 物品 #${row.reward.itemId} × ${row.reward.quantity}`
                            : "奖励明细未知"}
                        </span>
                        {row.rewardIndex !== null && (
                          <span className="ml-2 text-[11px] text-[var(--ink-muted)]">
                            第 {row.rewardIndex + 1} 格
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {formatShanghaiDateTime(row.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-[var(--ink-muted)] tabular-nums">
                  第 {matchedData.page} 页{matchedData.last ? "（已至末页）" : ""}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={loading || matchedData.page <= 1}
                    onClick={() => void runQuery("draw", matchedData.page - 1)}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    上一页
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={loading || matchedData.last || matchedData.page >= 100}
                    onClick={() => void runQuery("draw", matchedData.page + 1)}
                  >
                    下一页
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Wrapper>
  );
}

/* ==================== 2. 盐场分组（POST /salt/groups） ==================== */

export function SaltGroupsCard({
  roleId,
  compact = false,
  autoLoad = false,
  initialData,
  todayShanghai,
}: {
  roleId: string;
  compact?: boolean;
  autoLoad?: boolean;
  initialData?: SaltGroups | null;
  todayShanghai?: string;
}) {
  const dateInputId = useId();
  const effectiveToday = todayShanghai ?? getTodayShanghaiDate();
  const latestSaturday = getMostRecentShanghaiWeekday(6, effectiveToday);
  const [date, setDate] = useState(initialData?.date ?? latestSaturday);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<SaltGroups | null>(initialData ?? null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (initialData) return;
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setData(null);
    setError(null);
    setLoading(false);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [roleId, initialData]);

  const handleQuery = async () => {
    const built = buildSaltGroupsRequest(date, effectiveToday);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    seqRef.current += 1;
    const mySeq = seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const raw = await fetchSaltGroupsRaw(roleId, built.request, ctrl.signal);
      if (mySeq !== seqRef.current) return;
      const checked = validateSaltGroupsResponse(raw, {
        roleId,
        date: built.request.date,
      });
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      setData(checked.data);
    } catch (err) {
      if (mySeq !== seqRef.current || isAbortError(err)) return;
      setError(formatReadQueryError(err, "查询盐场分组"));
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  };

  useAutoFetch(autoLoad && !initialData ? `${roleId}:${date}` : null, handleQuery);
  const matchedData =
    data && data.roleId === roleId && data.date === date ? data : null;
  const Wrapper = compact ? "section" : Panel;

  return (
    <Wrapper
      className={
        compact
          ? "min-w-0 max-w-full space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5"
          : "min-w-0 max-w-full space-y-3 p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
          <Swords className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>盐场分组查询（实时 / 历史）</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={dateInputId} className="sr-only">
            选择盐场分组查询上海周六日期
          </label>
          <WeekdayDatePicker
            id={dateInputId}
            weekday={6}
            maxDate={effectiveToday}
            value={date}
            onChange={(next) => {
              setDate(next);
              setError(null);
            }}
            ariaLabel="选择盐场分组查询周六日期"
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void handleQuery()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "查询中..." : "查盐场分组"}
          </Button>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {!matchedData ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/45 p-4 text-center text-[12px] text-[var(--ink-muted)]">
          仅限周六（已自动选中最近周六 {latestSaturday}，若本周六未到则显示上周六），点击「查盐场分组」查询；赛季分与当场分严格分栏，0 与未知分开展示。
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={matchedData.source === "live" ? "accent" : "neutral"}>
                {matchedData.source === "live" ? "实时分组 (live)" : "历史归档 (history)"}
              </Badge>
              <Badge tone={SALT_GROUPS_STATUS_META[matchedData.status].tone}>
                {SALT_GROUPS_STATUS_META[matchedData.status].label}
              </Badge>
              <span className="font-mono text-[var(--ink-muted)]">
                日期 {matchedData.date}
              </span>
            </div>
            <span className="font-mono text-[var(--ink-muted)] tabular-nums">
              查询于 {formatShanghaiDateTime(matchedData.checkedAt)}
            </span>
          </div>

          <p className="text-[11px] text-[var(--ink-muted)]">
            {SALT_GROUPS_STATUS_META[matchedData.status].description}{" "}
            {ALLIANCE_INFERENCE_DISCLAIMER}
          </p>

          {matchedData.status === "available" && matchedData.items.length > 0 && (
            <div
              role="region"
              tabIndex={0}
              aria-label="盐场分组表"
              className="max-h-72 overflow-auto rounded-[10px] border border-[var(--border-subtle)]"
            >
              <table className="w-full min-w-[540px] border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/45 text-[11px] text-[var(--ink-secondary)]">
                    <th className="px-3 py-1.5">排名</th>
                    <th className="px-3 py-1.5">俱乐部 & 联盟推断</th>
                    <th className="px-3 py-1.5">战力</th>
                    <th className="px-3 py-1.5 text-right">赛季分</th>
                    <th className="px-3 py-1.5 text-right">当场分</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                  {matchedData.items.map((club) => {
                    const isSelf =
                      matchedData.currentClubId !== null &&
                      club.clubId === matchedData.currentClubId;
                    const alliance = formatAllianceHint(club.alliance);
                    return (
                      <tr
                        key={club.clubId}
                        className={
                          isSelf ? "bg-[var(--accent-primary-soft)]/30" : undefined
                        }
                      >
                        <td className="px-3 py-2">
                          {club.rank !== null ? `#${club.rank}` : "未知"}
                        </td>
                        <td className="px-3 py-2 font-sans">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ink-primary)]">
                              {formatNullableText(club.name)}
                            </span>
                            {isSelf && <Badge tone="accent">本方</Badge>}
                            <Badge
                              tone={alliance.tone}
                              className={ALLIANCE_BADGE_CLASS}
                            >
                              {alliance.label}
                            </Badge>
                          </div>
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                            团 ID {club.clubId}
                            {club.serverId ? ` · 区服 ${club.serverId}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2" title={club.power ?? undefined}>
                          {club.power ? formatPowerCompact(club.power) : "未知"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {formatNullableInteger(club.seasonScore)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-[var(--accent-primary)]">
                          {formatNullableInteger(club.battleScore)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Wrapper>
  );
}

/* ==================== 3. 蟠桃实时（POST /peach/live） ==================== */

export function PeachLiveCard({
  roleId,
  compact = false,
  autoLoad = false,
  initialData,
}: {
  roleId: string;
  compact?: boolean;
  autoLoad?: boolean;
  initialData?: PeachLive | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PeachLive | null>(initialData ?? null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (initialData) return;
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setData(null);
    setError(null);
    setLoading(false);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [roleId, initialData]);

  const handleQuery = async () => {
    seqRef.current += 1;
    const mySeq = seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const raw = await fetchPeachLiveRaw(roleId, ctrl.signal);
      if (mySeq !== seqRef.current) return;
      const checked = validatePeachLiveResponse(raw, { roleId });
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      setData(checked.data);
    } catch (err) {
      if (mySeq !== seqRef.current || isAbortError(err)) return;
      setError(formatReadQueryError(err, "查询蟠桃实时态势"));
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  };

  useAutoFetch(autoLoad && !initialData ? roleId : null, handleQuery);
  const matchedData = data && data.roleId === roleId ? data : null;
  const Wrapper = compact ? "section" : Panel;

  return (
    <Wrapper
      className={
        compact
          ? "min-w-0 max-w-full space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5"
          : "min-w-0 max-w-full space-y-3 p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
          <Gift className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>蟠桃实时态势（只读，不覆盖历史月报）</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={loading}
          onClick={() => void handleQuery()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          {loading ? "查询中..." : "查询蟠桃实时"}
        </Button>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {!matchedData ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/45 p-4 text-center text-[12px] text-[var(--ink-muted)]">
          点击「查询蟠桃实时」拉取当前场次实时双方击杀与成员态势（不判定最终胜负，不改写历史月报）。
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={PEACH_LIVE_STATUS_META[matchedData.status].tone}>
                {PEACH_LIVE_STATUS_META[matchedData.status].label}
              </Badge>
              <span className="font-mono text-[var(--ink-muted)]">
                场次日期 {matchedData.date}
              </span>
            </div>
            <span className="font-mono text-[var(--ink-muted)] tabular-nums">
              查询于 {formatShanghaiDateTime(matchedData.checkedAt)}
            </span>
          </div>

          <Alert tone={matchedData.status === "available" ? "info" : "warn"}>
            {PEACH_LIVE_STATUS_META[matchedData.status].description}
          </Alert>

          {matchedData.status === "available" && (
            <PeachDuelSeries roleId={roleId} date={matchedData.date} opponent={matchedData.opponent} />
          )}
          {matchedData.status === "available" && (
            <div className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  { label: "本方实时态势", club: matchedData.own },
                  { label: "对手实时态势", club: matchedData.opponent },
                ] as const
              ).map(({ label, club }) => (
                <div
                  key={club.id}
                  className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-2 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {label}：{formatNullableText(club.name)}
                    </span>
                    <Badge tone="neutral" className="font-mono text-[10px]">
                      ID {club.id}
                    </Badge>
                  </div>
                  <div className="font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
                    成员 {club.memberCount} 人 · 当前击杀 {club.kills}
                    {club.revives !== undefined ? ` · 复活 ${club.revives}` : ""}
                  </div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[11px]">
                    {club.members.length === 0 ? (
                      <div className="p-2 text-center text-[var(--ink-muted)]">
                        暂无成员明细
                      </div>
                    ) : (
                      club.members.map((m, idx) => (
                        <div
                          key={`${m.id ?? m.name ?? idx}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 font-mono tabular-nums"
                        >
                          <span className="truncate font-sans text-[var(--ink-primary)]">
                            {formatNullableText(m.name, "未知成员")}
                          </span>
                          <span className="shrink-0 text-[var(--ink-secondary)]">
                            {m.kills} 杀
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Wrapper>
  );
}

/* ==================== 4. 好友与关注（POST /contacts） ==================== */

export function GameContactsCard({
  roleId,
  compact = false,
  autoLoad = false,
  onFillDuelTarget,
  initialData,
}: {
  roleId: string;
  compact?: boolean;
  autoLoad?: boolean;
  onFillDuelTarget?: (targetId: string, playerName: string | null, meta?: { server?: string | null; power?: string | null; avatarUrl?: string | null }) => void;
  initialData?: GameContacts | null;
}) {
  const [source, setSource] = useState<GameContactsSource>(
    initialData?.source ?? "friends"
  );
  const [friendScope, setFriendScope] = useState<"all" | "local" | "cross">("all");
  const [loading, setLoading] = useState(false);
  const [profileLoadingId, setProfileLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<GameContacts | null>(initialData ?? null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (initialData) return;
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setData(null);
    setError(null);
    setLoading(false);
    setProfileLoadingId(null);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [roleId, initialData]);

  const fetchContacts = async (
    nextSource: GameContactsSource,
    targetId?: number
  ) => {
    seqRef.current += 1;
    const mySeq = seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    if (targetId !== undefined) {
      setProfileLoadingId(String(targetId));
    } else {
      setLoading(true);
      setData(null);
    }
    setError(null);
    try {
      const req = buildGameContactsRequest(nextSource, targetId);
      const raw = await fetchGameContactsRaw(roleId, req, ctrl.signal);
      if (mySeq !== seqRef.current) return;
      const checked = validateGameContactsResponse(raw, {
        roleId,
        source: nextSource,
        targetId,
      });
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      setData(checked.data);
    } catch (err) {
      if (mySeq !== seqRef.current || isAbortError(err)) return;
      setError(formatReadQueryError(err, "查询好友与关注"));
    } finally {
      if (mySeq === seqRef.current) {
        setLoading(false);
        setProfileLoadingId(null);
      }
    }
  };

  useAutoFetch(autoLoad && !initialData ? `${roleId}:${source}` : null, () => fetchContacts(source));
  const matchedData =
    data && data.roleId === roleId && data.source === source ? data : null;
  const visibleContacts = (matchedData?.items ?? []).filter(item => {
    if (source !== "friends" || friendScope === "all" || !matchedData?.selfServerId) return true;
    const server = item.displayServerId ?? item.serverId;
    if (!server || !matchedData?.selfServerId) return false;
    const area = (id: string) => (BigInt(id) - 1n) / 500n;
    const sameArea = area(server) === area(matchedData.selfServerId);
    return friendScope === "local" ? sameArea : !sameArea;
  });
  const Wrapper = compact ? "section" : Panel;

  return (
    <Wrapper
      className={
        compact
          ? "min-w-0 max-w-full space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5"
          : "min-w-0 max-w-full space-y-3 p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
          <Users className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>好友与关注列表（含资料查看）</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={loading}
          onClick={() => void fetchContacts(source)}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          {loading
            ? "查询中..."
            : source === "friends"
              ? "查询好友列表"
              : "查询关注列表"}
        </Button>
      </div>

      <Tabs<GameContactsSource>
        value={source}
        onValueChange={(next) => {
          setSource(next);
          setData(null);
          setError(null);
        }}
        items={[
          { value: "friends", label: "游戏好友" },
          { value: "following", label: "关注列表" },
        ]}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {!matchedData ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/45 p-4 text-center text-[12px] text-[var(--ink-muted)]">
          点击右上角查询按钮读取{source === "friends" ? "好友" : "关注"}列表；点击列表内非本人且 ID 为安全整数的目标可查看玩家资料（不会自动发起切磋）。
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
            <span>
              本角色游戏 ID：<strong className="text-[var(--ink-primary)]">{matchedData.selfId}</strong> · 共{" "}
              {visibleContacts.length} 人
            </span>
            <span>查询于 {formatShanghaiDateTime(matchedData.checkedAt)}</span>
          </div>

          {source === "friends" && matchedData.selfServerId && (
            <Tabs<"all" | "local" | "cross"> value={friendScope} onValueChange={setFriendScope} items={[
              { value: "all", label: "全部好友" }, { value: "local", label: "同区好友" }, { value: "cross", label: "跨区好友" },
            ]} />
          )}
          {matchedData.profile && visibleContacts.some(item => item.playerId === matchedData.profile?.playerId) && (
            <div className="rounded-[12px] border border-[var(--accent-primary)]/35 bg-[var(--surface-canvas)] p-3 space-y-2 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="accent">已选资料</Badge>
                  {matchedData.profile.avatarUrl && <img src={matchedData.profile.avatarUrl} alt={matchedData.profile.name ?? matchedData.profile.playerId} referrerPolicy="no-referrer" loading="lazy" className="h-7 w-7 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover" />}
                  <span className="font-semibold text-[var(--ink-primary)]">
                    {formatNullableText(matchedData.profile.name)}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    ID {matchedData.profile.playerId}
                  </span>
                </div>
                {onFillDuelTarget &&
                  parseSafeContactTargetId(matchedData.profile.playerId) !== null && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        onFillDuelTarget(
                          matchedData.profile!.playerId,
                          matchedData.profile!.name,
                          { power: matchedData.profile!.power, avatarUrl: matchedData.profile!.avatarUrl ?? null }
                        )
                      }
                    >
                      填入切磋目标
                    </Button>
                  )}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
                <span>区服：{formatNullableText(matchedData.profile.serverName)}</span>
                <span>俱乐部：{formatNullableText(matchedData.profile.clubName)}</span>
                <span>等级：{formatNullableInteger(matchedData.profile.level)}</span>
                <span title={matchedData.profile.power ?? undefined}>
                  战力：
                  {matchedData.profile.power
                    ? formatPowerDisplay(matchedData.profile.power)
                    : "未知"}
                </span>
              </div>
              {matchedData.profile.heroes && matchedData.profile.heroes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {matchedData.profile.heroes.map((h) => (
                    <Badge key={`${h.slot}-${h.heroId}`} tone="neutral" className="font-mono text-[11px]">
                      {h.slot}号位 {formatHeroLabel(h.heroId)}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          )}

          {visibleContacts.length === 0 ? (
            <div className="rounded-[10px] bg-[var(--surface-fill)]/40 p-4 text-center text-[12px] text-[var(--ink-secondary)]">
              当前{source === "friends" ? "好友" : "关注"}列表为空。
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] text-[12px]">
              {visibleContacts.map((item) => {
                const isSelf = item.playerId === matchedData.selfId;
                const safeId = parseSafeContactTargetId(item.playerId);
                const canInspectProfile = !isSelf && safeId !== null;
                const isSelected = matchedData.profile?.playerId === item.playerId;
                return (
                  <div
                    key={item.playerId}
                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${
                      isSelected ? "bg-[var(--accent-primary-soft)]/35" : ""
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {item.avatarUrl ? <img src={item.avatarUrl} alt={item.name ?? item.playerId} referrerPolicy="no-referrer" loading="lazy" className="h-8 w-8 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover" /> : <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-fill)] text-[11px] font-semibold text-[var(--ink-secondary)]">{(item.name ?? item.playerId).slice(0, 1)}</div>}
                      <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {formatNullableText(item.name)}
                        </span>
                        {isSelf && <Badge tone="accent">本人</Badge>}
                        {item.online === true && <Badge tone="ok">在线</Badge>}
                        {item.online === false && <Badge tone="neutral">离线</Badge>}
                      </div>
                      <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                        <span>ID {item.playerId}</span>
                        <span>原始区服 {formatNullableText(item.serverId)}</span>
                        <span>展示区服 {formatNullableText(item.displayServerId)}</span>
                        <span>等级 {formatNullableInteger(item.level)}</span>
                        <span title={item.power ?? undefined}>
                          战力 {item.power ? formatPowerCompact(item.power) : "未知"}
                        </span>
                      </div>
                    </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {!isSelf && safeId === null ? (
                        <Badge tone="warn" className="text-[10px]">
                          超大整数 ID 不可查资料
                        </Badge>
                      ) : canInspectProfile ? (
                        <>{onFillDuelTarget && <Button type="button" size="sm" onClick={() => onFillDuelTarget(item.playerId, item.name ?? null, { server: item.displayServerId ?? item.serverId ?? null, power: item.power ?? null, avatarUrl: item.avatarUrl ?? null })}>切磋</Button>}<Button type="button" size="sm" variant="secondary" disabled={profileLoadingId === item.playerId} onClick={() => void fetchContacts(source, safeId)}>{profileLoadingId === item.playerId ? "读取中..." : "查资料"}</Button></>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Wrapper>
  );
}
