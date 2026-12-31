import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, Flame, RefreshCw, Shield, Sparkles, Users } from "lucide-react";
import type { PeachTeam } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { formatPowerCompact } from "@/features/game/rankings";
import { formatHolyBeastBadge } from "@/features/game/rankings/duelMetrics";
import {
  formatLosslessPower,
  formatShanghaiDateTime,
  formatWarError,
  isValidPeachOpponentMemberId,
} from "@/features/game/warAnalytics";
import { ApiClientError } from "@/lib/api-client";
import {
  fetchPeachLineups,
  formatPeachTeamInline,
} from "./peachLineupBatch";
export { PeachLineupSpotlightCard } from "./PeachLineupSpotlightCard";

export interface PeachAutoLineupsState {
  loading: boolean;
  error: string | null;
  staleReport: boolean;
  checkedAt: string | null;
  byMember: Record<string, PeachTeam | null>;
  totalMembers: number;
  resolvedCount: number;
  reload: () => void;
  setMemberTeam: (memberId: string, team: PeachTeam | null) => void;
}

export function usePeachAutoLineups(params: {
  enabled: boolean;
  roleId: string;
  reportId: string;
  updatedAt: string;
  memberIds: readonly string[];
}): PeachAutoLineupsState {
  const { enabled, roleId, reportId, updatedAt, memberIds } = params;
  const validIds = useMemo(
    () =>
      memberIds
        .filter((id) => isValidPeachOpponentMemberId(id))
        .slice(0, 50),
    [memberIds]
  );
  const validKey = validIds.join(",");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleReport, setStaleReport] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [byMember, setByMember] = useState<Record<string, PeachTeam | null>>(
    {}
  );
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const runBatch = useCallback(() => {
    if (!enabled || validIds.length === 0) return;
    seqRef.current += 1;
    const reqSeq = seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    setStaleReport(false);

    void fetchPeachLineups(
      roleId,
      { reportId, expectedUpdatedAt: updatedAt, memberIds: validIds },
      ctrl.signal
    )
      .then((res) => {
        if (seqRef.current !== reqSeq || ctrl.signal.aborted) return;
        const map: Record<string, PeachTeam | null> = {};
        for (const item of res.items) {
          map[item.memberId] = item.team;
        }
        setByMember(map);
        setCheckedAt(res.checkedAt);
        setLoading(false);
      })
      .catch((err) => {
        if (seqRef.current !== reqSeq || ctrl.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setLoading(false);
        setStaleReport(err instanceof ApiClientError && err.status === 409);
        setError(formatWarError(err, "peachLineup"));
      });
  }, [enabled, roleId, reportId, updatedAt, validKey]);

  useEffect(() => {
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setByMember({});
    setCheckedAt(null);
    setError(null);
    setStaleReport(false);
    setLoading(false);
    if (enabled && validIds.length > 0) {
      runBatch();
    }
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [enabled, roleId, reportId, updatedAt, validKey, runBatch]);

  const setMemberTeam = useCallback(
    (memberId: string, team: PeachTeam | null) => {
      setByMember((prev) => ({ ...prev, [memberId]: team }));
    },
    []
  );

  const resolvedCount = useMemo(
    () =>
      validIds.reduce(
        (sum, id) => (byMember[id] ? sum + 1 : sum),
        0
      ),
    [validIds, byMember]
  );

  return {
    loading,
    error,
    staleReport,
    checkedAt,
    byMember,
    totalMembers: validIds.length,
    resolvedCount,
    reload: runBatch,
    setMemberTeam,
  };
}

export function PeachAutoLineupBar({
  autoState,
  onRefreshReport,
}: {
  autoState: PeachAutoLineupsState;
  onRefreshReport?: () => void;
}) {
  if (autoState.totalMembers === 0) return null;

  return (
    <div className="space-y-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[var(--ink-secondary)]">
          <Shield className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
          <span className="font-semibold text-[var(--ink-primary)]">
            对手当前阵容自动查询
          </span>
          {autoState.loading ? (
            <span className="font-mono text-[var(--accent-primary)]">
              正在单连接批量查询（共 {autoState.totalMembers} 人）...
            </span>
          ) : autoState.checkedAt ? (
            <span className="font-mono tabular-nums text-[var(--ink-muted)]">
              已获取 {autoState.resolvedCount} / {autoState.totalMembers} 人 ·{" "}
              {formatShanghaiDateTime(autoState.checkedAt)}
            </span>
          ) : (
            <span className="text-[var(--ink-muted)]">
              待查询（共 {autoState.totalMembers} 名对手）
            </span>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={autoState.loading}
          onClick={autoState.reload}
        >
          <RefreshCw
            className={`h-3 w-3 ${autoState.loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          {autoState.loading ? "批量查询中..." : "刷新对手阵容"}
        </Button>
      </div>

      {autoState.error && (
        <Alert tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>自动批量查询未完成：{autoState.error}</span>
            <div className="flex items-center gap-1.5">
              {autoState.staleReport && onRefreshReport && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={onRefreshReport}
                >
                  重新读取战报
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={autoState.loading}
                onClick={autoState.reload}
              >
                重试
              </Button>
            </div>
          </div>
        </Alert>
      )}
    </div>
  );
}

export function PeachInlineLineupCell({
  memberId,
  canQuery,
  hasEntry,
  team,
  batchLoading,
  singleLoading,
  isActiveMember,
  onQuery,
  onInspect,
}: {
  memberId: string | null;
  canQuery: boolean;
  hasEntry: boolean;
  team: PeachTeam | null | undefined;
  batchLoading: boolean;
  singleLoading: boolean;
  isActiveMember: boolean;
  onQuery: () => void;
  onInspect: (team: PeachTeam) => void;
}) {
  if (!canQuery || !memberId) {
    return <span className="text-[10px] text-[var(--ink-muted)]">不可查</span>;
  }

  if (team) {
    const summary = formatPeachTeamInline(team);
    return (
      <div className="min-w-[195px] space-y-1 text-left font-sans">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            {summary.lineupType !== "其他" && (
              <Badge tone="accent" className="px-1.5 py-0 text-[10px]">
                {summary.lineupType}
              </Badge>
            )}
            {summary.teamPower && (
              <span
                title={formatLosslessPower(summary.teamPower)}
                className="font-mono text-[10px] font-semibold text-[var(--ink-primary)] tabular-nums"
              >
                {formatPowerCompact(summary.teamPower)}
              </span>
            )}
            {summary.redQuenchTotal !== null && (
              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--status-danger-soft)] px-1 py-0 font-mono text-[10px] font-semibold text-[var(--status-danger)] tabular-nums">
                <Flame className="h-2.5 w-2.5" aria-hidden="true" />
                {summary.redQuenchTotal}红
              </span>
            )}
            {summary.holyBeastCount !== null && (
              <span
                title={`已激活四圣武将 ${summary.holyBeastCount}/${summary.heroes.length}`}
                className="inline-flex items-center gap-0.5 rounded bg-[var(--status-warn-soft)] px-1 py-0 font-mono text-[10px] font-semibold text-[var(--status-warn)] tabular-nums"
              >
                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                四圣{summary.holyBeastCount}/{summary.heroes.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onInspect(team)}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-fill)]"
          >
            <Eye className="h-3 w-3" aria-hidden="true" />
            详情
          </button>
        </div>
        <div className="whitespace-normal break-words text-[11px] leading-[15px] text-[var(--ink-secondary)]">
          {summary.heroes.map((h, i) => {
            const hb = formatHolyBeastBadge(h);
            return (
              <span key={h.heroId}>
                {i > 0 && " · "}
                <span className="text-[var(--ink-primary)]">{h.name}</span>
                {h.redQuench !== undefined && (
                  <span
                    title={`红淬 ${h.redQuench}`}
                    className="font-mono text-[10px] text-[var(--status-danger)] tabular-nums"
                  >
                    ({h.redQuench})
                  </span>
                )}
                {hb?.active && (
                  <span
                    title={hb.title}
                    className="font-mono text-[10px] font-semibold text-[var(--status-warn)] tabular-nums"
                  >
                    [四圣{hb.level}]
                  </span>
                )}
              </span>
            );
          })}
        </div>
      </div>
    );
  }

  if (batchLoading && !hasEntry) {
    return (
      <span className="font-mono text-[10px] text-[var(--ink-muted)]">
        自动查询中...
      </span>
    );
  }

  if (hasEntry && team === null) {
    return (
      <div className="inline-flex items-center gap-1.5">
        <span className="text-[10px] text-[var(--ink-muted)]">未查到</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={singleLoading}
          onClick={onQuery}
        >
          {singleLoading && isActiveMember ? "查询中..." : "重查"}
        </Button>
      </div>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={singleLoading}
      onClick={onQuery}
    >
      <Users className="h-3 w-3" aria-hidden="true" />
      {singleLoading && isActiveMember ? "查询中..." : "查询当前阵容"}
    </Button>
  );
}
