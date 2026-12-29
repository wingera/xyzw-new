import { useState } from "react";
import { ScrollText } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { useArenaQuickController } from "@/features/game/arena/useArenaQuickController";
import type { QuickActionProps } from "../quickActionShared";
import { ArenaHeroAndToolbar } from "./ArenaHeroAndToolbar";
import { ArenaPreferencesSection } from "./ArenaPreferencesSection";
import { ArenaRankListSection } from "./ArenaRankListSection";
import { ArenaRecordsSection } from "./ArenaRecordsSection";
import { ArenaTargetsAndRunSection } from "./ArenaTargetsAndRunSection";

type ArenaSubTab = "rank" | "targets" | "records" | "logs";

export function ArenaQuickContent({ role, onClose }: QuickActionProps) {
  const [activeTab, setActiveTab] = useState<ArenaSubTab>("rank");
  const ctrl = useArenaQuickController(role);

  return (
    <div className="min-w-0 max-w-full space-y-3.5">
      <ArenaHeroAndToolbar
        role={role}
        apiMode={ctrl.apiMode}
        activityOpen={ctrl.activityOpen}
        overview={ctrl.overview}
        hasResources={Boolean(ctrl.effectiveResources)}
        effectiveTicketCount={ctrl.effectiveTicketCount}
        todayScoreDelta={ctrl.todayScoreDelta}
        preferences={ctrl.preferences}
        customCountMode={ctrl.customCountMode}
        customCountInput={ctrl.customCountInput}
        loading={ctrl.loading}
        recordSyncing={ctrl.recordSyncing}
        resourceRefreshing={ctrl.resourceRefreshing}
        batchRunning={ctrl.batchRunning}
        stopping={ctrl.batchStatus.stopping}
        cooling={!!ctrl.cooldown}
        batchStartLocked={ctrl.batchStartLocked}
        onSetCustomCountMode={ctrl.setCustomCountMode}
        onSetCustomCountInput={ctrl.setCustomCountInput}
        onUpdatePreferences={ctrl.handleUpdatePreferences}
        onRefresh={() => void ctrl.handleRefreshOverview()}
        onStartBattles={ctrl.handleStartBattles}
      />

      {ctrl.cooldown && (
        <Alert tone="warn">
          检测到其他设备登录，防顶号冷却还剩 <strong className="font-mono tabular-nums">{ctrl.cooldown}</strong>。结束后可手动开始，不会自动续打。
        </Alert>
      )}
      {ctrl.batchState.error && !ctrl.batchState.pendingStart && (
        <Alert tone="danger">
          {ctrl.batchState.error}
          <Button size="sm" variant="secondary" className="ml-2"
            disabled={ctrl.batchState.loading || ctrl.batchState.stopping || ctrl.batchState.starting}
            onClick={() => void ctrl.batchControllerRef.current?.loadLatest()}>
            重新查询状态
          </Button>
        </Alert>
      )}
      {ctrl.batchState.pendingStart && (
        <Alert tone="warn">
          启动结果尚未确认，请按原请求查询，避免重复挑战。
          <Button size="sm" variant="secondary" className="ml-2"
            disabled={ctrl.batchState.recovering}
            onClick={() => void ctrl.batchControllerRef.current?.recoverPendingStart()}>
            {ctrl.batchState.recovering ? "正在查询…" : "查询原请求"}
          </Button>
          {ctrl.batchState.pendingStart.notFoundOnce && !ctrl.batchState.pendingStart.serverAcknowledged && (
            <Button size="sm" variant="ghost" disabled={ctrl.batchState.recovering}
              onClick={() => ctrl.batchControllerRef.current?.dismissPendingStart()}>
              确认未受理，解除锁定
            </Button>
          )}
        </Alert>
      )}
      {ctrl.batchStatus.otherActive && (
        <Alert tone="info">该角色正在执行其他资源批次，结束后可开始竞技场挑战。</Alert>
      )}
      {ctrl.batchStatus.result && !ctrl.batchState.starting && !ctrl.batchState.pendingStart && (
        <Alert tone={ctrl.batchState.batch?.status === "failed" ? "warn" : "info"}>
          {ctrl.batchStatus.result}
        </Alert>
      )}
      {ctrl.notice && !ctrl.cooldown && (
        <Alert tone={ctrl.notice.tone}>{ctrl.notice.message}</Alert>
      )}

      <ArenaPreferencesSection
        preferences={ctrl.preferences}
        disabled={ctrl.loading || ctrl.batchRunning}
        targetOptions={ctrl.manualTargetOptions}
        manualTargetKey={ctrl.manualTargetKey}
        manualRoleId={ctrl.manualRoleId}
        manualName={ctrl.manualName}
        manualLineup={ctrl.manualLineup}
        classificationOpen={ctrl.classificationOpen}
        onClassificationOpenChange={ctrl.setClassificationOpen}
        onManualTargetChange={ctrl.handleManualTargetChange}
        onManualRoleIdChange={ctrl.setManualRoleId}
        onManualNameChange={ctrl.setManualName}
        onManualLineupChange={ctrl.setManualLineup}
        onUpdatePreferences={ctrl.handleUpdatePreferences}
        onSaveManualLineup={ctrl.handleSaveManualLineup}
        onRemoveManualLineup={ctrl.handleRemoveManualLineup}
      />

      {(ctrl.batchRunning || ctrl.battleLogs.length > 0) && (
        <div
          ref={ctrl.batchCardRef}
          className="space-y-2 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-[var(--ink-primary)]">
              <ScrollText
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>操作日志</span>
              {ctrl.latestRunView.hasRunContext &&
                ctrl.latestRunView.executedCount > 0 && (
                  <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-primary)] tabular-nums">
                    当前胜率 {ctrl.latestRunView.winRateText}%（
                    {ctrl.latestRunView.wins}胜/{ctrl.latestRunView.losses}负）
                  </span>
                )}
              {ctrl.batchRunning && (
                <span className="rounded-full bg-[var(--status-warn-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-warn)]">
                  {ctrl.batchStatus.stopping ? "正在停止" : "执行中"}
                </span>
              )}
            </div>
            {ctrl.batchRunning && (
              <Button
                size="sm"
                variant="secondary"
                onClick={ctrl.handleStopBattles}
                disabled={ctrl.batchStatus.stopping}
              >
                {ctrl.batchStatus.stopping ? "正在停止…" : "停止"}
              </Button>
            )}
          </div>
          {ctrl.batchStatus.stopping && (
            <p role="status" className="text-[12px] text-[var(--ink-secondary)]">
              {ctrl.batchState.stopping ? "正在提交停止请求…" : "已停止发起新挑战，正在核对本场结果和阵容。"}
            </p>
          )}
          {ctrl.battleLogs.length > 0 ? (
            <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[11px]">
              {ctrl.battleLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-start gap-2 rounded-[7px] bg-[var(--surface-tinted)] px-2.5 py-1.5"
                >
                  <span className="shrink-0 text-[var(--ink-muted)] tabular-nums">
                    {log.time}
                  </span>
                  <span className="min-w-0 text-[var(--ink-primary)]">
                    {log.text}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-2 text-center text-[11px] text-[var(--ink-muted)]">
              等待执行…
            </p>
          )}
        </div>
      )}

      <div className="space-y-3">
        <Tabs<ArenaSubTab>
          value={activeTab}
          onValueChange={setActiveTab}
          items={[
            {
              value: "rank",
              label: "前 20 榜单",
              count: Math.min(ctrl.overview?.rankList.length ?? 0, 20),
            },
            {
              value: "targets",
              label: "目标与战果",
              count: ctrl.targetListView.recommendedTargets.length,
            },
            {
              value: "records",
              label: "对战记录",
              count: ctrl.records.length,
            },
            {
              value: "logs",
              label: "运行日志",
              count: ctrl.battleLogs.length,
            },
          ]}
        />

        {activeTab === "rank" && (
          <ArenaRankListSection
            rankList={ctrl.overview?.rankList ?? []}
            rankSource={ctrl.overview?.rankSource ?? null}
            manualLookup={ctrl.manualLookup}
            onQuickClassify={ctrl.handleQuickClassify}
          />
        )}

        {activeTab === "targets" && (
          <ArenaTargetsAndRunSection
            targetListView={ctrl.targetListView}
            latestRunView={ctrl.latestRunView}
          />
        )}

        {activeTab === "records" && (
          <ArenaRecordsSection
            records={ctrl.records}
            winRateSummary={ctrl.winRateSummary}
            opponentWinRates={ctrl.opponentWinRates}
            manualLookup={ctrl.manualLookup}
            syncing={ctrl.recordSyncing}
            disabled={ctrl.loading || ctrl.batchStartLocked}
            onPullRecords={() => void ctrl.handlePullRecords()}
            onExportPng={ctrl.handleExportPng}
            onClearLocalRecords={ctrl.handleClearLocalRecords}
          />
        )}

        {activeTab === "logs" && (
          <div className="space-y-2 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-[var(--ink-primary)]">
              <ScrollText
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>操作日志</span>
              {ctrl.latestRunView.hasRunContext &&
                ctrl.latestRunView.executedCount > 0 && (
                  <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-primary)] tabular-nums">
                    当前胜率 {ctrl.latestRunView.winRateText}%（
                    {ctrl.latestRunView.wins}胜/{ctrl.latestRunView.losses}负）
                  </span>
                )}
            </div>
            {ctrl.battleLogs.length > 0 ? (
              <div className="max-h-60 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                {ctrl.battleLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-start gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-2.5 py-1.5"
                  >
                    <span className="shrink-0 text-[var(--ink-muted)] tabular-nums">
                      {log.time}
                    </span>
                    <span className="min-w-0 text-[var(--ink-primary)]">
                      {log.text}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-4 text-center text-[12px] text-[var(--ink-muted)]">
                暂无日志
              </p>
            )}
          </div>
        )}
      </div>

      <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
        <Button variant="secondary" size="sm" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  );
}
