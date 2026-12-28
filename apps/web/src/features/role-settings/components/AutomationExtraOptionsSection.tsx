import type { Dispatch, SetStateAction } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import {
  EXTRA_MARKET_ITEM_OPTIONS,
  type AutomationDraft,
} from "@/features/role-settings/automation";

export interface AutomationExtraOptionsSectionProps {
  draft: AutomationDraft;
  editDisabled: boolean;
  setDraft: Dispatch<SetStateAction<AutomationDraft | null>>;
}

export function AutomationExtraOptionsSection({
  draft,
  editDisabled,
  setDraft,
}: AutomationExtraOptionsSectionProps) {
  return (
    <div className="space-y-3 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink-primary)]">
        <SlidersHorizontal className="h-4 w-4 text-[var(--accent-primary)]" />
        <span>扩展选择项（保持原 155 项枚举不变）</span>
      </div>

      <div className="divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
        <div className="flex items-center justify-between gap-3 p-3">
          <div className="space-y-0.5">
            <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
              日常木箱按 10 连开启（daily.woodenChestBatchSize = 10）
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              仅在「开启 3 个宝箱」选择木质宝箱且库存 ≥ 10 时按整批 10 个发送，避免游戏服返回 400122 拒收；不影响青铜/黄金等其他宝箱。
            </p>
          </div>
          <Switch
            checked={draft.options.woodenChestBatch10}
            disabled={editDisabled}
            label="日常木箱按 10 连开启"
            onCheckedChange={(checked) =>
              setDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      options: {
                        ...prev.options,
                        woodenChestBatch10: checked,
                      },
                    }
                  : prev
              )
            }
          />
        </div>

        <div className="flex items-center justify-between gap-3 p-3">
          <div className="space-y-0.5">
            <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
              周答题使用同版游戏题表（living.quizFromGameTable）
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              依赖原「每周咸王答题」开关；开启后按当版配置核对题表，若与本地题库同题冲突或题表不完整立即停止。
            </p>
          </div>
          <Switch
            checked={draft.options.quizFromGameTable}
            disabled={editDisabled}
            label="周答题启用同版游戏题表"
            onCheckedChange={(checked) =>
              setDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      options: {
                        ...prev.options,
                        quizFromGameTable: checked,
                      },
                    }
                  : prev
              )
            }
          />
        </div>

        <div className="flex items-center justify-between gap-3 p-3">
          <div className="space-y-0.5">
            <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
              营地阵容使用当次已解锁当前槽（club.campFormation = current）
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              覆盖原 1–4 槽枚举，按当次游戏内 useTeamId 查到的已解锁卡槽出战。
            </p>
          </div>
          <Switch
            checked={draft.options.campFormationCurrent}
            disabled={editDisabled}
            label="营地使用当前激活卡槽"
            onCheckedChange={(checked) =>
              setDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      options: {
                        ...prev.options,
                        campFormationCurrent: checked,
                      },
                    }
                  : prev
              )
            }
          />
        </div>

        <div className="grid gap-3 p-3 sm:grid-cols-2">
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[var(--ink-primary)]">
              灯神挑战扩展槽位（5 / 6 号槽）
            </span>
            <select
              aria-label="灯神扩展槽位"
              value={draft.options.lampSlot}
              disabled={editDisabled}
              onChange={(e) =>
                setDraft((prev) =>
                  prev
                    ? {
                        ...prev,
                        options: {
                          ...prev.options,
                          lampSlot: e.target.value as "" | "5" | "6",
                        },
                      }
                    : prev
                )
              }
              className="h-9 w-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--ink-primary)]"
            >
              <option value="">沿用原 1–4 号槽设置</option>
              <option value="5">覆盖为 5 号槽</option>
              <option value="6">覆盖为 6 号槽</option>
            </select>
          </label>

          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[var(--ink-primary)]">
              深海挑战扩展槽位（5 / 6 号槽）
            </span>
            <select
              aria-label="深海扩展槽位"
              value={draft.options.deepSeaSlot}
              disabled={editDisabled}
              onChange={(e) =>
                setDraft((prev) =>
                  prev
                    ? {
                        ...prev,
                        options: {
                          ...prev.options,
                          deepSeaSlot: e.target.value as "" | "5" | "6",
                        },
                      }
                    : prev
                )
              }
              className="h-9 w-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--ink-primary)]"
            >
              <option value="">沿用原 1–4 号槽设置</option>
              <option value="5">覆盖为 5 号槽</option>
              <option value="6">覆盖为 6 号槽</option>
            </select>
          </label>
        </div>

        <div className="space-y-2 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                黑市采购扩展兜底商品（daily.blackMarketFallbackItem）
              </div>
              <p className="text-[11px] text-[var(--ink-muted)]">
                仅在游戏内采购清单为空、父开关与兜底开关开启且当版可核价时生效；原「木质宝箱」旧值不映射到其他商品。
              </p>
            </div>
            <Switch
              checked={draft.options.bmFallbackEnabled}
              disabled={editDisabled}
              label="启用黑市扩展兜底商品"
              onCheckedChange={(checked) =>
                setDraft((prev) =>
                  prev
                    ? {
                        ...prev,
                        options: {
                          ...prev.options,
                          bmFallbackEnabled: checked,
                        },
                      }
                    : prev
                )
              }
            />
          </div>
          {draft.options.bmFallbackEnabled && (
            <div className="grid gap-2 pt-1 sm:grid-cols-2">
              <select
                aria-label="黑市扩展兜底商品"
                value={draft.options.bmFallbackItem}
                disabled={editDisabled}
                onChange={(e) =>
                  setDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          options: {
                            ...prev.options,
                            bmFallbackItem: e.target
                              .value as AutomationDraft["options"]["bmFallbackItem"],
                          },
                        }
                      : prev
                  )
                }
                className="h-9 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--ink-primary)]"
              >
                {EXTRA_MARKET_ITEM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  inputMode="numeric"
                  aria-label="黑市兜底金砖上限"
                  value={draft.options.bmFallbackMaxCost}
                  disabled={editDisabled}
                  onChange={(e) =>
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            options: {
                              ...prev.options,
                              bmFallbackMaxCost: e.target.value,
                            },
                          }
                        : prev
                    )
                  }
                  placeholder="1–2500"
                  className="h-9 font-mono text-xs"
                />
                <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                  金砖上限 (1–2500)
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
