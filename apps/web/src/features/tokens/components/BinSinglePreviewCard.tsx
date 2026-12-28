import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { BinImportPreviewResponse } from "@/features/tokens/api";
import {
  formatWxRolePower,
  formatWxSelectAllLabel,
  toggleAllWxRoleSelection,
  toggleWxRoleSelection,
} from "@/features/tokens/wxRoleDisplay";

interface BinSinglePreviewCardProps {
  preview: BinImportPreviewResponse;
  selectedIds: string[];
  template: string;
  confirmPending: boolean;
  onChangeSelectedIds: (next: string[]) => void;
  onChangeTemplate: (next: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function BinSinglePreviewCard({
  preview,
  selectedIds,
  template,
  confirmPending,
  onChangeSelectedIds,
  onChangeTemplate,
  onCancel,
  onConfirm,
}: BinSinglePreviewCardProps) {
  return (
    <div className="space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-semibold text-[var(--ink-primary)]">
          账号角色列表（已勾选 {selectedIds.length}/{preview.items.length}）
        </span>
        <div className="flex items-center gap-2">
          {preview.items.length > 1 && (
            <button
              type="button"
              disabled={confirmPending}
              onClick={() =>
                onChangeSelectedIds(
                  toggleAllWxRoleSelection(selectedIds, preview.items)
                )
              }
              className="cursor-pointer font-medium text-[var(--accent-primary)] hover:opacity-80 disabled:opacity-40"
            >
              {formatWxSelectAllLabel(selectedIds.length, preview.items.length)}
            </button>
          )}
          <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
            有效至 {new Date(preview.expiresAt).toLocaleTimeString()}
          </span>
        </div>
      </div>

      {preview.items.length === 0 ? (
        <div className="py-3 text-center text-[12px] text-[var(--ink-muted)]">
          该 .bin 所属账号下暂无可导入的游戏角色。
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)]">
          {preview.items.map((item) => {
            const checked = selectedIds.includes(item.id);
            return (
              <label
                key={item.id}
                className={`flex items-center justify-between gap-2 px-3 py-2.5 text-[13px] cursor-pointer ${
                  checked
                    ? "bg-[var(--accent-primary-soft)]/40"
                    : "hover:bg-[var(--surface-fill)]/50"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      onChangeSelectedIds(
                        toggleWxRoleSelection(selectedIds, item.id)
                      )
                    }
                    className="h-4 w-4 shrink-0 accent-[var(--accent-primary)] cursor-pointer"
                  />
                  <Badge tone="accent" className="font-mono text-[11px]">
                    {item.server}
                    {item.slot !== undefined
                      ? item.slot === 0
                        ? " · 基础位"
                        : ` · 分号 ${item.slot}`
                      : ""}
                  </Badge>
                  {preview.matchedRoleId === item.id && (
                    <Badge tone="ok" className="text-[10px]">
                      原件区服
                    </Badge>
                  )}
                  <span className="truncate font-medium text-[var(--ink-primary)]">
                    {item.name}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    ID {item.id}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                  战力 {formatWxRolePower(item.power)}
                </span>
              </label>
            );
          })}
        </div>
      )}

      <div className="space-y-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-primary)]">
          角色命名模板
        </label>
        <Input
          value={template}
          onChange={(e) => onChangeTemplate(e.target.value)}
          placeholder="{server}-{name}"
          className="h-9 font-mono text-[12px]"
        />
      </div>

      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={confirmPending}
          onClick={onCancel}
        >
          取消预览
        </Button>
        <Button
          type="button"
          disabled={selectedIds.length === 0 || confirmPending}
          onClick={onConfirm}
        >
          {confirmPending ? "导入关联中..." : `确认导入已选（${selectedIds.length}）`}
        </Button>
      </div>
    </div>
  );
}
