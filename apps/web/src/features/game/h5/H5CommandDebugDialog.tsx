import { useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CloudUpload,
  Copy,
  Download,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import type { InspectedH5CommandFrame } from "./h5BonInspect";
import {
  buildPairingMap,
  downloadJsonFile,
  formatClock,
  formatExportRecord,
  loadExcludedCommands,
  saveExcludedCommands,
  type CapturedCommand,
} from "./h5DebugFormat";
import {
  H5CommandDebugDetailPane,
  type DetailTab,
} from "./H5CommandDebugDetailPane";
import type { H5DebugSyncState } from "./useH5DebugSync";

export type { CapturedCommand };

interface H5CommandDebugDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tapAvailable: boolean;
  capturing: boolean;
  onToggleCapturing: () => void;
  autoSync: boolean;
  onToggleAutoSync: (enabled: boolean) => void;
  sync: H5DebugSyncState;
  records: CapturedCommand[];
  isNoiseFrame: (frame: InspectedH5CommandFrame) => boolean;
  onClear: () => void;
}

export function H5CommandDebugDialog({
  open,
  onOpenChange,
  tapAvailable,
  capturing,
  onToggleCapturing,
  autoSync,
  onToggleAutoSync,
  sync,
  records,
  isNoiseFrame,
  onClear,
}: H5CommandDebugDialogProps) {
  const [dirFilter, setDirFilter] = useState<"all" | "out" | "in">("all");
  const [keyword, setKeyword] = useState("");
  const [searchPayload, setSearchPayload] = useState(false);
  const [hideHeartbeat, setHideHeartbeat] = useState(true);
  const [excludedCmds, setExcludedCmds] = useState<string[]>(() =>
    loadExcludedCommands(),
  );
  const [showExcludedBar, setShowExcludedBar] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("body");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const excludedSet = useMemo(() => new Set(excludedCmds), [excludedCmds]);
  const pairingMap = useMemo(() => buildPairingMap(records), [records]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return records.filter((item) => {
      if (dirFilter !== "all" && item.dir !== dirFilter) return false;
      const cmd = item.frame.ok ? item.frame.cmd : null;
      if (cmd && excludedSet.has(cmd)) return false;
      if (hideHeartbeat && isNoiseFrame(item.frame)) return false;
      if (!q) return true;
      if (cmd?.toLowerCase().includes(q)) return true;
      if (item.frame.ok && String(item.frame.code ?? "").includes(q)) return true;
      if (item.frame.ok && item.frame.error?.toLowerCase().includes(q)) return true;
      if (searchPayload) {
        const payloadText = item.frame.ok
          ? JSON.stringify(item.frame.envelope).toLowerCase()
          : `${item.frame.reason} ${item.frame.rawHexPreview}`.toLowerCase();
        return payloadText.includes(q);
      }
      return false;
    });
  }, [records, dirFilter, keyword, searchPayload, hideHeartbeat, excludedSet, isNoiseFrame]);

  const selected = useMemo(() => {
    if (selectedId !== null) {
      const exact = records.find((r) => r.id === selectedId);
      if (exact) return exact;
    }
    return filtered[0] ?? null;
  }, [selectedId, records, filtered]);

  const pairedId = selected ? (pairingMap.get(selected.id) ?? null) : null;
  const pairedRecord = useMemo(
    () => (pairedId !== null ? records.find((r) => r.id === pairedId) ?? null : null),
    [pairedId, records],
  );

  const excludeCommand = (cmd: string) => {
    if (!cmd || excludedSet.has(cmd)) return;
    const next = [...excludedCmds, cmd];
    setExcludedCmds(next);
    saveExcludedCommands(next);
  };

  const restoreCommand = (cmd: string) => {
    const next = excludedCmds.filter((c) => c !== cmd);
    setExcludedCmds(next);
    saveExcludedCommands(next);
  };

  const clearExcluded = () => {
    setExcludedCmds([]);
    saveExcludedCommands([]);
    setShowExcludedBar(false);
  };

  const handleCopy = async (key: string, payload: unknown) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts.
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="H5 游戏命令调试"
      description="实时捕获 PX/PL/BON/JSON 协议帧，本地保留脱敏后的完整信封与嵌套载荷（可折叠树、命令屏蔽、seq↔resp 配对）。"
      maxWidthClassName="sm:max-w-[1080px]"
    >
      <div className="space-y-3">
        {!tapAvailable && (
          <div className="rounded-[10px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200">
            当前游戏画面尚未挂载抓包探针（请刷新页面后重新启动 H5 游戏即可自动启用）。
          </div>
        )}

        {/* Top Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={capturing ? "danger" : "primary"}
              onClick={onToggleCapturing}
              disabled={!tapAvailable}
            >
              {capturing ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  暂停抓取
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  继续抓取
                </>
              )}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={filtered.length === 0}
              onClick={() =>
                void handleCopy("filtered", filtered.map(formatExportRecord))
              }
            >
              {copiedKey === "filtered" ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  复制筛选 ({filtered.length})
                </>
              )}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={filtered.length === 0}
              onClick={() =>
                downloadJsonFile(
                  `h5-debug-${Date.now()}.json`,
                  filtered.map(formatExportRecord),
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              导出 JSON
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={records.length === 0 && sync.syncedCount === 0}
              onClick={() => {
                setSelectedId(null);
                onClear();
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <label className="inline-flex cursor-pointer items-center gap-1 text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => onToggleAutoSync(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              <CloudUpload className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              同步后端
            </label>
            {autoSync && (
              <span className="rounded-full bg-[var(--surface-fill)] px-2 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)] tabular-nums">
                {sync.syncing
                  ? "同步中…"
                  : `已同步 ${sync.syncedCount}${sync.pendingCount > 0 ? ` (+${sync.pendingCount})` : ""}`}
              </span>
            )}
            <label className="inline-flex cursor-pointer items-center gap-1 text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={hideHeartbeat}
                onChange={(e) => setHideHeartbeat(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              隐藏心跳
            </label>
            {excludedCmds.length > 0 && (
              <button
                type="button"
                onClick={() => setShowExcludedBar((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200"
              >
                <EyeOff className="h-3 w-3" />
                已屏蔽 ({excludedCmds.length})
              </button>
            )}
            <span className="font-mono text-[var(--ink-muted)] tabular-nums">
              {filtered.length}/{records.length}
            </span>
          </div>
        </div>

        {sync.lastError && (
          <div className="rounded-[8px] border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
            同步到后端分析日志失败：{sync.lastError}
          </div>
        )}

        {/* Excluded Commands Drawer */}
        {showExcludedBar && excludedCmds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-2 text-[11px]">
            <span className="text-[var(--ink-muted)]">屏蔽列表：</span>
            {excludedCmds.map((cmd) => (
              <span
                key={cmd}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-fill)] px-2 py-0.5 font-mono text-[10px] text-[var(--ink-primary)]"
              >
                {cmd}
                <button
                  type="button"
                  onClick={() => restoreCommand(cmd)}
                  aria-label={`恢复 ${cmd}`}
                  className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={clearExcluded}
              className="ml-auto inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--accent-primary)] hover:underline"
            >
              <RotateCcw className="h-3 w-3" />
              全部恢复
            </button>
          </div>
        )}

        {/* Search & Direction Filter */}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={
              searchPayload
                ? "搜索命令名、错误码或载荷字段/数值…"
                : "筛选命令名（如 club / arena / role / fight）…"
            }
            className="h-8 min-w-[200px] flex-1 font-mono text-[12px]"
          />
          <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={searchPayload}
              onChange={(e) => setSearchPayload(e.target.checked)}
              className="accent-[var(--accent-primary)]"
            />
            搜正文
          </label>
          <div className="inline-flex rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "全部" },
                { id: "out", label: "发出 ↑" },
                { id: "in", label: "返回 ↓" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDirFilter(opt.id)}
                className={cn(
                  "cursor-pointer rounded-[6px] px-2.5 py-1 font-medium transition-colors",
                  dirFilter === opt.id
                    ? "bg-[var(--accent-primary)] text-white"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Two-Pane Analyzer */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,370px)_minmax(0,1fr)]">
          {/* Left: Command List */}
          <div className="max-h-[58vh] overflow-y-auto rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] divide-y divide-[var(--border-subtle)]">
            {filtered.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-[var(--ink-muted)]">
                {capturing
                  ? "正在监听中：收起弹窗去点击游戏功能，再打开即可查看完整解码结果。"
                  : "暂无记录，点击「继续抓取」后在 H5 游戏中操作即可捕获。"}
              </div>
            ) : (
              filtered.map((item) => {
                const isSelected = selected?.id === item.id;
                const isPaired = pairedId === item.id;
                const ok = item.frame.ok;
                const cmd = ok ? item.frame.cmd : null;
                const cmdLabel = ok
                  ? cmd || `(${item.frame.format.toUpperCase()} 无 cmd)`
                  : `(未解码 ${item.frame.byteLength}B)`;
                const hasErr =
                  !ok || (item.frame.code !== null && item.frame.code !== 0);
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "group flex items-center gap-1.5 px-2.5 py-2 text-[12px] transition-colors",
                      isSelected
                        ? "bg-[var(--accent-primary)]/12"
                        : isPaired
                          ? "bg-amber-500/10"
                          : "hover:bg-[var(--surface-fill)]/60",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      {item.dir === "out" ? (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          <ArrowUpRight className="h-3 w-3" />
                          发
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <ArrowDownLeft className="h-3 w-3" />
                          收
                        </span>
                      )}
                      {ok && item.frame.compressed && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-amber-800 dark:text-amber-200">
                          LZ4
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate font-mono font-semibold text-[var(--ink-primary)]">
                        {cmdLabel}
                      </span>
                      {ok && item.frame.code !== null && item.frame.code !== 0 && (
                        <span
                          className={cn(
                            "shrink-0 rounded px-1 py-0.5 font-mono text-[10px] tabular-nums",
                            hasErr &&
                              "bg-rose-500/15 text-rose-700 dark:text-rose-300",
                          )}
                        >
                          {item.frame.code}
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                        {item.frame.byteLength >= 1024
                          ? `${(item.frame.byteLength / 1024).toFixed(1)}K`
                          : `${item.frame.byteLength}B`}
                      </span>
                      <span className="hidden shrink-0 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums sm:inline">
                        {formatClock(item.at).slice(0, 8)}
                      </span>
                    </button>

                    {cmd && (
                      <button
                        type="button"
                        title={`屏蔽 ${cmd}`}
                        aria-label={`屏蔽 ${cmd}`}
                        onClick={() => excludeCommand(cmd)}
                        className="shrink-0 cursor-pointer rounded p-1 text-[var(--ink-muted)] opacity-0 transition-opacity hover:bg-[var(--surface-fill)] hover:text-rose-600 group-hover:opacity-100"
                      >
                        <EyeOff className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <H5CommandDebugDetailPane
            selected={selected}
            pairedRecord={pairedRecord}
            detailTab={detailTab}
            onDetailTabChange={setDetailTab}
            onSelectRecord={setSelectedId}
            copiedKey={copiedKey}
            onCopy={(key, payload) => void handleCopy(key, payload)}
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
          <span>
            提示：关闭弹窗时抓包仍保持{capturing ? "开启" : "暂停"}；本地视图展示脱敏后的完整解码结果，不会因体积截断。
          </span>
          <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
            收起
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
