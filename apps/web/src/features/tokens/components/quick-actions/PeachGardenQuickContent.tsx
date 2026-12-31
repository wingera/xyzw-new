import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { ApiClientError } from "@/lib/api-client";
import { useAutoFetch } from "@/lib/useAutoFetch";
import { useRoleActionMutation } from "@/features/game/api";
import { PeachLiveCard } from "@/features/game/components/GameReadQueriesPanel";
import { WeekdayDatePicker } from "@/features/game/components/war/WeekdayDatePicker";
import { WarMonthlyReportView } from "@/features/game/components/WarMonthlyReportView";
import {
  getMostRecentShanghaiWeekday,
  getRecentWeekdaysFromDate,
  getTodayShanghaiDate,
} from "@/features/game/reportCanvasExport";
import {
  ANNOUNCEMENT_SYNC_WARNING,
  formatWarSyncNotice,
} from "@/features/game/warAnalytics";
import type { QuickActionProps } from "./quickActionShared";
import {
  ReportListSection,
  type SelectedQuickReport,
} from "./QuickReportListSection";

export function PeachGardenContent({ role, onClose }: QuickActionProps) {
  const todayShanghai = getTodayShanghaiDate();
  const recentSundays = getRecentWeekdaysFromDate(todayShanghai, 0, 4);
  const [viewTab, setViewTab] = useState<"list" | "monthly" | "live">("list");
  const [date, setDate] = useState(() =>
    getMostRecentShanghaiWeekday(0, todayShanghai)
  );
  const [includeAnnouncements, setIncludeAnnouncements] = useState(false);
  const [monthlyMonth, setMonthlyMonth] = useState<string>(() =>
    getTodayShanghaiDate().slice(0, 7)
  );
  const [selectedReport, setSelectedReport] =
    useState<SelectedQuickReport | null>(null);
  const [notice, setNotice] = useState<{
    tone: "ok" | "danger";
    message: string;
  } | null>(null);
  const actionMutation = useRoleActionMutation(role.id);

  const handleSync = async (silentSuccess = false, overrideDate?: string) => {
    setNotice(null);
    const targetDate = (overrideDate ?? date).trim() || undefined;
    try {
      const res = await actionMutation.mutateAsync({
        actionId: "peach",
        date: targetDate,
        ...(includeAnnouncements ? { includeAnnouncements: true } : {}),
      });
      const count = res.count ?? 0;
      if (!silentSuccess) {
        setNotice({
          tone: "ok",
          message: formatWarSyncNotice({
            label: "蟠桃园战报",
            count,
            includeAnnouncements,
          }),
        });
      }
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "同步蟠桃战报失败",
      });
    }
  };

  useAutoFetch(
    viewTab === "list" ? `${role.id}:${date}` : null,
    () => handleSync(true, date)
  );

  return (
    <div className="min-w-0 max-w-full space-y-3.5">
      <div className="relative overflow-hidden rounded-[16px] border border-white/20 bg-gradient-to-r from-[var(--accent-hero-from)] via-[var(--accent-hero-via)] to-[var(--accent-hero-to)] p-4 text-white shadow-[0_10px_24px_rgba(20,87,64,0.16)]">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="text-[10px] font-bold tracking-[0.14em] text-white/70 uppercase">
              PEACH GARDEN
            </div>
            <h3 className="m-0 mt-0.5 text-[18px] font-bold text-white">
              蟠桃园 · {role.name}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <WeekdayDatePicker
              weekday={0}
              maxDate={todayShanghai}
              value={date}
              onChange={setDate}
              ariaLabel="选择蟠桃园战报周日日期"
              variant="hero"
            />
            <button
              type="button"
              disabled={actionMutation.isPending}
              onClick={() => void handleSync()}
              className="inline-flex h-[34px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[9px] border border-white/50 bg-white/15 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-white/25 disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${actionMutation.isPending ? "animate-spin" : ""}`}
              />
              <span>{actionMutation.isPending ? "刷新中..." : "刷新"}</span>
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-white/75">最近周日：</span>
            {recentSundays.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDate(d)}
                className={`cursor-pointer rounded-full px-2.5 py-0.5 font-mono transition-colors ${
                  date === d
                    ? "bg-white font-semibold text-[var(--accent-hero-via)]"
                    : "bg-white/15 text-white/90 hover:bg-white/25"
                }`}
              >
                {d.slice(5)}
              </button>
            ))}
          </div>
          <label
            title={ANNOUNCEMENT_SYNC_WARNING}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white/12 px-2.5 py-0.5 text-[11px] text-white/90"
          >
            <input
              type="checkbox"
              aria-label="同步时查询俱乐部公告"
              checked={includeAnnouncements}
              onChange={(e) => setIncludeAnnouncements(e.target.checked)}
              className="h-3 w-3 rounded accent-white"
            />
            <span>含公告</span>
          </label>
        </div>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      <Tabs<"list" | "monthly" | "live">
        value={viewTab}
        onValueChange={setViewTab}
        items={[
          { value: "list", label: "蟠桃战报" },
          { value: "monthly", label: "月报汇总" },
          { value: "live", label: "实时态势" },
        ]}
      />

      {viewTab === "live" ? (
        <PeachLiveCard roleId={role.id} compact autoLoad={!actionMutation.isPending} />
      ) : viewTab === "monthly" ? (
        <WarMonthlyReportView
          roleId={role.id}
          roleName={role.name}
          mode="peach"
          month={monthlyMonth}
          onMonthChange={setMonthlyMonth}
          compact
          enabled={viewTab === "monthly"}
          onOpenReport={(reportId, meta) => {
            setSelectedReport({ id: reportId, date: meta.date });
            setViewTab("list");
          }}
          onSelectSyncDate={(d) => setDate(d)}
        />
      ) : (
        <ReportListSection
          roleId={role.id}
          mode="peach"
          emptyText="暂无蟠桃园战报"
          selectedReport={selectedReport}
          onSelectedReportChange={setSelectedReport}
        />
      )}

      <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  );
}
