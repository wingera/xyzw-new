import { useMemo } from "react";
import { Download, Link2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import {
  downloadJsonFile,
  formatClock,
  formatExportRecord,
  type CapturedCommand,
} from "./h5DebugFormat";
import { H5DebugJsonTree } from "./H5DebugJsonTree";

export type DetailTab = "body" | "envelope" | "structure" | "raw";

interface H5CommandDebugDetailPaneProps {
  selected: CapturedCommand | null;
  pairedRecord: CapturedCommand | null;
  detailTab: DetailTab;
  onDetailTabChange: (tab: DetailTab) => void;
  onSelectRecord: (id: number) => void;
  copiedKey: string | null;
  onCopy: (key: string, payload: unknown) => void;
}

export function H5CommandDebugDetailPane({
  selected,
  pairedRecord,
  detailTab,
  onDetailTabChange,
  onSelectRecord,
  copiedKey,
  onCopy,
}: H5CommandDebugDetailPaneProps) {
  const activeDetailValue = useMemo(() => {
    if (!selected) return null;
    if (!selected.frame.ok) {
      return {
        reason: selected.frame.reason,
        byteLength: selected.frame.byteLength,
        rawHexPreview: selected.frame.rawHexPreview,
      };
    }
    if (detailTab === "envelope" || detailTab === "raw") {
      return selected.frame.envelope;
    }
    if (detailTab === "structure") return selected.frame.structure;
    return selected.frame.body;
  }, [selected, detailTab]);

  return (
    <div className="flex max-h-[58vh] min-h-[340px] flex-col gap-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3">
      {!selected ? (
        <div className="flex flex-1 items-center justify-center text-[12px] text-[var(--ink-muted)]">
          从左侧选择一条抓包记录查看完整解码详情
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                  {selected.frame.ok
                    ? selected.frame.cmd || "(无 cmd)"
                    : "解码失败帧"}
                </span>
                <span className="rounded bg-[var(--surface-fill)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--ink-secondary)]">
                  {selected.frame.format}
                </span>
                {pairedRecord && (
                  <button
                    type="button"
                    onClick={() => onSelectRecord(pairedRecord.id)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 hover:bg-amber-500/25 dark:text-amber-200"
                  >
                    <Link2 className="h-3 w-3" />
                    {selected.dir === "out" ? "跳转回包" : "跳转请求"}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                <span>{formatClock(selected.at)}</span>
                <span>{selected.frame.byteLength} B</span>
                {selected.frame.ok && selected.frame.seq !== null && (
                  <span>seq:{selected.frame.seq}</span>
                )}
                {selected.frame.ok && selected.frame.resp !== null && (
                  <span>resp:{selected.frame.resp}</span>
                )}
                {selected.frame.ok && selected.frame.ack !== null && (
                  <span>ack:{selected.frame.ack}</span>
                )}
                {selected.frame.ok && selected.frame.packetTime !== null && (
                  <span>time:{String(selected.frame.packetTime)}</span>
                )}
                {selected.frame.ok && selected.frame.code !== null && (
                  <span
                    className={cn(
                      selected.frame.code !== 0 &&
                        "text-rose-600 dark:text-rose-400 font-semibold",
                    )}
                  >
                    code:{selected.frame.code}
                  </span>
                )}
                {selected.frame.ok && selected.frame.error && (
                  <span className="text-rose-600 dark:text-rose-400">
                    err:{selected.frame.error}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selected.frame.ok && (
                <div className="inline-flex rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-[10px]">
                  {(
                    [
                      { id: "body", label: "载荷树" },
                      { id: "envelope", label: "完整信封" },
                      { id: "structure", label: "类型结构" },
                      { id: "raw", label: "原始 JSON" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => onDetailTabChange(tab.id)}
                      className={cn(
                        "cursor-pointer rounded-[5px] px-2 py-0.5 transition-colors",
                        detailTab === tab.id
                          ? "bg-[var(--accent-primary)] text-white"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-[10px]"
                onClick={() => onCopy(`item-${selected.id}`, activeDetailValue)}
              >
                {copiedKey === `item-${selected.id}` ? "已复制" : "复制"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[10px]"
                aria-label="导出当前记录 JSON"
                onClick={() =>
                  downloadJsonFile(
                    `${(selected.frame.ok && selected.frame.cmd) || "frame"}-${selected.id}.json`,
                    formatExportRecord(selected),
                  )
                }
              >
                <Download className="h-3 w-3" />
              </Button>
            </div>
          </div>

          {detailTab === "raw" || !selected.frame.ok ? (
            <pre className="min-h-[260px] flex-1 overflow-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--ink-primary)] whitespace-pre-wrap break-all">
              {JSON.stringify(activeDetailValue, null, 2)}
            </pre>
          ) : (
            <H5DebugJsonTree
              value={activeDetailValue}
              resetKey={`${selected.id}:${detailTab}`}
            />
          )}
        </>
      )}
    </div>
  );
}
