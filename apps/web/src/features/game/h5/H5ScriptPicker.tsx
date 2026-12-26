import { useMemo, useState } from "react";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { H5FeatureIdSchema } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { H5FeatureItem } from "@/features/game/api";
import {
  formatH5ConflictLabel,
  type H5ConflictPair,
} from "@/features/game/h5Features";
import { cn } from "@/lib/cn";

const CATEGORY_ORDER = ["日常使用", "游戏副本", "游戏增强"] as const;

export interface H5ScriptPickerProps {
  features: readonly H5FeatureItem[];
  enabledIds: readonly string[];
  disabled?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  presetError?: string | null;
  featuresError?: boolean;
  existingConflicts?: readonly H5ConflictPair[];
  pendingConflicts?: readonly H5ConflictPair[];
  missingRequirements?: readonly string[];
  onToggleFeature: (id: string) => void;
  onAddCustomId: (id: string) => Promise<boolean> | boolean;
  onRemoveId: (id: string) => void;
  onClearAll: () => void;
}

export function H5ScriptPicker({
  features,
  enabledIds,
  disabled = false,
  isLoading = false,
  isError = false,
  presetError = null,
  featuresError = false,
  existingConflicts = [],
  pendingConflicts = [],
  missingRequirements = [],
  onToggleFeature,
  onAddCustomId,
  onRemoveId,
  onClearAll,
}: H5ScriptPickerProps) {
  const [activeCategory, setActiveCategory] = useState<string>("全部");
  const [search, setSearch] = useState("");
  const [presetInput, setPresetInput] = useState("");
  const [localInputError, setLocalInputError] = useState<string | null>(null);

  const publishedFeatures = useMemo(
    () => features.filter((item) => item.published),
    [features]
  );

  const featureNameById = useMemo(
    () => new Map(features.map((item) => [item.id, item.name])),
    [features]
  );

  const categories = useMemo(() => {
    const present = new Set(publishedFeatures.map((item) => item.category));
    const ordered: string[] = ["全部"];
    for (const cat of CATEGORY_ORDER) {
      if (present.has(cat)) ordered.push(cat);
    }
    for (const cat of present) {
      if (!ordered.includes(cat)) ordered.push(cat);
    }
    return ordered;
  }, [publishedFeatures]);

  const effectiveCategory = categories.includes(activeCategory)
    ? activeCategory
    : "全部";

  const filteredFeatures = useMemo(() => {
    const q = search.trim().toLowerCase();
    return publishedFeatures.filter((item) => {
      if (effectiveCategory !== "全部" && item.category !== effectiveCategory) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [publishedFeatures, effectiveCategory, search]);

  const enabledSet = useMemo(() => new Set(enabledIds), [enabledIds]);
  const publishedIdSet = useMemo(
    () => new Set(publishedFeatures.map((item) => item.id)),
    [publishedFeatures]
  );
  const customOnlyIds = useMemo(
    () => enabledIds.filter((id) => !publishedIdSet.has(id)),
    [enabledIds, publishedIdSet]
  );

  async function handleSubmitCustomId() {
    setLocalInputError(null);
    const trimmed = presetInput.trim().toLowerCase();
    const parsed = H5FeatureIdSchema.safeParse(trimmed);
    if (!parsed.success) {
      setLocalInputError("功能编号格式需为 d1~d13、f1~f5 或 e1~e9。");
      return;
    }
    if (enabledSet.has(parsed.data)) {
      setPresetInput("");
      return;
    }
    const ok = await onAddCustomId(parsed.data);
    if (ok) {
      setPresetInput("");
    }
  }

  return (
    <div className="space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink-primary)]">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>H5 脚本选项</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge
            tone={enabledIds.length > 0 ? "accent" : "neutral"}
            className="tabular-nums"
          >
            已勾选 {enabledIds.length} / {publishedFeatures.length}
          </Badge>
          {enabledIds.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={onClearAll}
            >
              清空
            </Button>
          )}
        </div>
      </div>

      {missingRequirements.length > 0 && (
        <Alert tone="warn">
          <div className="flex flex-wrap items-center gap-2">
            <span>{missingRequirements.join("；")}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={onClearAll}
            >
              清空扩展预设
            </Button>
          </div>
        </Alert>
      )}

      {isLoading ? (
        <p className="text-[12px] text-[var(--ink-muted)]">
          正在读取已发布 H5 脚本清单…
        </p>
      ) : featuresError ? (
        <Alert tone="warn">暂时无法读取服务端已发布 H5 脚本清单。</Alert>
      ) : publishedFeatures.length === 0 ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/55 px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
          当前服务端未发布可用 H5 扩展脚本（<code className="font-mono">H5_FEATURE_MANIFEST</code> 未配置或为空），可按基础客户端直接启动。
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="tablist"
              aria-label="H5 脚本分类"
              className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5"
            >
              {categories.map((cat) => {
                const active = cat === effectiveCategory;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveCategory(cat)}
                    className={cn(
                      "shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                      active
                        ? "bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]"
                        : "bg-[var(--surface-fill)] text-[var(--ink-secondary)] hover:bg-[var(--surface-fill-hover)] hover:text-[var(--ink-primary)]"
                    )}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
            {publishedFeatures.length > 6 && (
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选脚本名称或说明"
                aria-label="筛选 H5 脚本"
                className="h-8 text-[12px] sm:max-w-[180px]"
              />
            )}
          </div>

          <div className="max-h-[min(44dvh,320px)] space-y-1.5 overflow-y-auto overscroll-contain pr-0.5">
            {filteredFeatures.map((feat) => {
              const checked = enabledSet.has(feat.id);
              const conflictNames = (feat.conflictsWith ?? [])
                .map((id) => featureNameById.get(id) ?? id)
                .join("、");
              return (
                <label
                  key={feat.id}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[12px] border px-3 py-2 transition-colors",
                    disabled && "cursor-not-allowed opacity-60",
                    checked
                      ? "border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/55"
                      : "border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 hover:bg-[var(--surface-fill)]"
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggleFeature(feat.id)}
                    className="mt-0.5 size-4 shrink-0 accent-[var(--accent-primary)]"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                        {feat.name}
                      </span>
                      {feat.version && (
                        <span className="rounded bg-[var(--surface-fill)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                          v{feat.version}
                        </span>
                      )}
                      {effectiveCategory === "全部" && (
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                          {feat.category}
                        </span>
                      )}
                    </div>
                    {feat.description && (
                      <p className="text-[11px] leading-4 text-[var(--ink-secondary)]">
                        {feat.description}
                      </p>
                    )}
                    {conflictNames && (
                      <p className="text-[10px] text-[var(--status-warn)]">
                        与 {conflictNames} 互斥
                      </p>
                    )}
                  </div>
                </label>
              );
            })}
            {filteredFeatures.length === 0 && (
              <p className="py-4 text-center text-[12px] text-[var(--ink-muted)]">
                没有匹配的 H5 脚本
              </p>
            )}
          </div>
        </div>
      )}

      {isError && (
        <Alert tone="danger">无法读取该角色的 H5 脚本预设配置。</Alert>
      )}

      {customOnlyIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {customOnlyIds.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-fill)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
            >
              {id}
              <span className="font-sans text-[10px] opacity-75">仅预设</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除预设 ${id}`}
                onClick={() => onRemoveId(id)}
                className="cursor-pointer opacity-75 hover:opacity-100 disabled:opacity-40"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {(localInputError || presetError) && (
        <Alert tone="warn">{localInputError ?? presetError}</Alert>
      )}

      {(existingConflicts.length > 0 || pendingConflicts.length > 0) && (
        <div
          role="alert"
          className="space-y-2 rounded-[10px] border border-[var(--status-warn)]/45 bg-[var(--status-warn-soft)]/40 p-2.5 text-[11px]"
        >
          <div className="font-semibold text-[var(--status-warn)]">
            检测到互斥脚本（请先手动取消冲突项）：
          </div>
          <ul className="space-y-1.5">
            {[...existingConflicts, ...pendingConflicts].map((pair, idx) => (
              <li
                key={`${pair.a.id}-${pair.b.id}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-[var(--surface-panel)] px-2.5 py-1.5"
              >
                <span className="text-[var(--ink-primary)]">
                  {formatH5ConflictLabel(pair)}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {enabledSet.has(pair.a.id) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => onRemoveId(pair.a.id)}
                    >
                      移除 {pair.a.name}
                    </Button>
                  )}
                  {enabledSet.has(pair.b.id) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => onRemoveId(pair.b.id)}
                    >
                      移除 {pair.b.name}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <details className="text-[11px] text-[var(--ink-muted)]">
        <summary className="cursor-pointer select-none hover:text-[var(--ink-secondary)]">
          高级：手动输入功能编号
        </summary>
        <div className="mt-2 flex items-center gap-2">
          <Input
            value={presetInput}
            disabled={disabled}
            onChange={(e) => setPresetInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSubmitCustomId();
              }
            }}
            placeholder="输入功能编号（如 d1、f1、e1）"
            className="h-8 font-mono text-[12px]"
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled || !presetInput.trim()}
            onClick={() => void handleSubmitCustomId()}
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </Button>
        </div>
      </details>
    </div>
  );
}
