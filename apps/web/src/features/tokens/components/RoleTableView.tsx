import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Pencil,
  Ticket,
  Trash2,
} from "lucide-react";
import type { RoleSummary } from "@xyzw/contracts";
import { Badge } from "@/components/ui/Badge";
import { Switch } from "@/components/ui/Switch";
import {
  formatRoleCardPower,
  type RoleWithOptionalPower,
} from "@/features/tokens/roleListUtils";
import {
  resolveGameRoleId,
  resolveSafeAvatarUrl,
} from "@/features/tokens/roleResourceCache";
import { focusGameWindow, useH5Window } from "@/features/game/h5Window";
import type { RoleQuickActionId } from "@/features/tokens/components/quick-actions/RoleQuickActionModal";

const MORE_ACTION_ITEMS: readonly {
  actionId: RoleQuickActionId;
  label: string;
}[] = [
  { actionId: "lineup", label: "云端阵容" },
  { actionId: "push", label: "推图" },
  { actionId: "monthly", label: "月度任务" },
  { actionId: "arena", label: "竞技场" },
  { actionId: "club-pvp", label: "切磋/俱乐部" },
  { actionId: "salt-report", label: "盐场战报" },
  { actionId: "camp", label: "营地挑战" },
  { actionId: "peach", label: "蟠桃园" },
  { actionId: "weird-tower", label: "怪异塔" },
  { actionId: "snow", label: "雪场假日" },
  { actionId: "resource-use", label: "资源消耗" },
  { actionId: "switch-server", label: "切换区服" },
  { actionId: "logs", label: "执行日志" },
  { actionId: "apex", label: "逐鹿盐山" },
];

export interface RoleTableViewProps {
  roles: RoleWithOptionalPower[];
  selectedIds: string[];
  activeRoleId: string | null;
  roleGroups: Record<string, string>;
  roleMetaById: Map<
    string,
    {
      pausedUntil: string | null;
      reconnectAfter: string | null;
    }
  >;
  updating: boolean;
  onToggleSelect: (id: string) => void;
  onSelectDetail: (role: RoleSummary) => void;
  onToggleAutoTask: (roleId: string, enabled: boolean) => void;
  onOpenTaskSettings: (role: RoleSummary) => void;
  onOpenQuickAction: (role: RoleSummary, actionId: RoleQuickActionId) => void;
  onActivate: (role: RoleSummary) => void;
  onEdit: (role: RoleSummary) => void;
  onDelete: (role: RoleSummary) => void;
}

function RowAvatar({
  avatarUrl,
  name,
}: {
  avatarUrl?: string | null;
  name: string;
}) {
  const safeUrl = resolveSafeAvatarUrl(avatarUrl);
  const [mode, setMode] = useState<"cors" | "plain" | "failed">("cors");
  useEffect(() => {
    setMode("cors");
  }, [safeUrl]);

  if (!safeUrl || mode === "failed") {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[13px] font-bold text-[var(--ink-secondary)]">
        {name.trim().slice(0, 1).toUpperCase() || "R"}
      </div>
    );
  }
  return (
    <img
      key={`${safeUrl}:${mode}`}
      src={safeUrl}
      alt={name}
      crossOrigin={mode === "cors" ? "anonymous" : undefined}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setMode((prev) => (prev === "cors" ? "plain" : "failed"))}
      className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-black/10 dark:ring-white/15"
    />
  );
}

function RoleTableRow({
  role,
  selected,
  isActive,
  groupLabel,
  paused,
  updating,
  onToggleSelect,
  onSelectDetail,
  onToggleAutoTask,
  onOpenTaskSettings,
  onOpenQuickAction,
  onActivate,
  onEdit,
  onDelete,
}: {
  role: RoleWithOptionalPower;
  selected: boolean;
  isActive: boolean;
  groupLabel?: string;
  paused: boolean;
  updating: boolean;
  onToggleSelect: () => void;
  onSelectDetail: () => void;
  onToggleAutoTask: (enabled: boolean) => void;
  onOpenTaskSettings: () => void;
  onOpenQuickAction: (actionId: RoleQuickActionId) => void;
  onActivate: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const h5Session = useH5Window(role.id);
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [menuOpen]);

  const gameRoleId = resolveGameRoleId(role);
  const importDate = role.createdAt.slice(0, 10).replace(/-/g, "");
  const powerText = formatRoleCardPower(role.power);

  const handleCopyId = async () => {
    if (!gameRoleId) return;
    await navigator.clipboard.writeText(gameRoleId);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <tr
      className={`border-t border-[var(--border-subtle)] transition-colors hover:bg-[var(--surface-canvas)]/75 ${
        isActive ? "bg-[var(--accent-primary-soft)]/25" : ""
      }`}
    >
      <td className="w-10 px-3 py-3 text-center">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          aria-label={`选择 ${role.name}`}
          className="h-4 w-4 accent-[var(--accent-primary)] cursor-pointer"
        />
      </td>

      <td className="px-3 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <RowAvatar avatarUrl={role.avatarUrl} name={role.name} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onSelectDetail}
                className="truncate text-left text-[13.5px] font-semibold text-[var(--ink-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
              >
                {role.name}
              </button>
              {groupLabel && <Badge tone="neutral">{groupLabel}</Badge>}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)] font-mono">
              {role.tokenMasked}
            </div>
          </div>
        </div>
      </td>

      <td className="px-3 py-3 text-[12.5px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {gameRoleId ? (
            <button
              type="button"
              onClick={() => void handleCopyId()}
              className="inline-flex items-center gap-1 font-mono font-medium text-[var(--status-info)] hover:underline cursor-pointer"
            >
              <span>ID {gameRoleId}</span>
              {copied ? (
                <Check className="h-3 w-3 text-[var(--status-ok)]" />
              ) : (
                <Copy className="h-3 w-3 opacity-65" />
              )}
            </button>
          ) : (
            <span className="font-mono text-[var(--ink-muted)]">ID 待同步</span>
          )}
          <span className="text-[var(--ink-muted)]">·</span>
          <span className="font-mono text-[var(--ink-primary)]">
            {role.server}
          </span>
        </div>
      </td>

      <td className="px-3 py-3 text-[12px]">
        <div className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
          战力 {powerText}
        </div>
        <div className="text-[11px] text-[var(--ink-muted)] font-mono tabular-nums">
          导入 {importDate}
        </div>
      </td>

      <td className="px-3 py-3">
        <div className="flex items-center gap-2">
          <span
            className={`text-[12px] font-medium ${
              paused
                ? "text-[var(--status-warn)]"
                : role.autoTaskEnabled
                  ? "text-[var(--status-ok)]"
                  : "text-[var(--ink-muted)]"
            }`}
          >
            {paused
              ? "暂停中"
              : role.autoTaskEnabled
                ? "运行中"
                : "已停止"}
          </span>
          <Switch
            checked={role.autoTaskEnabled}
            disabled={updating}
            onCheckedChange={onToggleAutoTask}
            label={`切换 ${role.name} 运行状态`}
          />
        </div>
      </td>

      <td className="px-3 py-3">
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={onOpenTaskSettings}
            className="inline-flex h-8 items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
          >
            任务设置
          </button>

          <button
            type="button"
            onClick={() => {
              if (h5Session?.active) {
                focusGameWindow(role.id);
              } else {
                onOpenQuickAction("h5");
              }
            }}
            className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
          >
            {h5Session?.active && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok-fill)]" />
            )}
            <span>H5</span>
          </button>

          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <span>更多</span>
              <ChevronDown className="h-3.5 w-3.5" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 z-30 mt-1.5 w-44 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-1 shadow-xl">
                <div className="grid grid-cols-1 gap-0.5 max-h-64 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onActivate();
                    }}
                    className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
                  >
                    <Ticket className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                    <span>使用卡密</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onEdit();
                    }}
                    className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                    <span>编辑资料</span>
                  </button>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  {MORE_ACTION_ITEMS.map((item) => (
                    <button
                      key={item.actionId}
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenQuickAction(item.actionId);
                      }}
                      className="rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] cursor-pointer"
                    >
                      {item.label}
                    </button>
                  ))}
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete();
                    }}
                    className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>移入回收站</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onSelectDetail}
            className="px-1.5 text-[12.5px] font-medium text-[var(--status-info)] hover:underline cursor-pointer"
          >
            详情
          </button>
        </div>
      </td>
    </tr>
  );
}

export function RoleTableView({
  roles,
  selectedIds,
  activeRoleId,
  roleGroups,
  roleMetaById,
  updating,
  onToggleSelect,
  onSelectDetail,
  onToggleAutoTask,
  onOpenTaskSettings,
  onOpenQuickAction,
  onActivate,
  onEdit,
  onDelete,
}: RoleTableViewProps) {
  const nowMs = Date.now();
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[780px] border-collapse text-left">
        <thead>
          <tr className="bg-[var(--surface-canvas)]/70 text-[12px] font-medium text-[var(--ink-muted)]">
            <th className="w-10 px-3 py-2.5 text-center font-medium">
              <span className="sr-only">选择</span>
            </th>
            <th className="px-3 py-2.5 font-medium">角色</th>
            <th className="px-3 py-2.5 font-medium">账号与角色 ID</th>
            <th className="px-3 py-2.5 font-medium">战力 / 导入</th>
            <th className="px-3 py-2.5 font-medium">运行状态</th>
            <th className="px-3 py-2.5 text-right font-medium">快捷操作</th>
          </tr>
        </thead>
        <tbody>
          {roles.map((role) => {
            const meta = roleMetaById.get(role.id);
            const paused =
              (Boolean(meta?.pausedUntil) &&
                new Date(meta!.pausedUntil!).getTime() > nowMs) ||
              (Boolean(meta?.reconnectAfter) &&
                new Date(meta!.reconnectAfter!).getTime() > nowMs);

            return (
              <RoleTableRow
                key={role.id}
                role={role}
                selected={selectedIds.includes(role.id)}
                isActive={activeRoleId === role.id}
                groupLabel={roleGroups[role.id]}
                paused={paused}
                updating={updating}
                onToggleSelect={() => onToggleSelect(role.id)}
                onSelectDetail={() => onSelectDetail(role)}
                onToggleAutoTask={(enabled) =>
                  onToggleAutoTask(role.id, enabled)
                }
                onOpenTaskSettings={() => onOpenTaskSettings(role)}
                onOpenQuickAction={(actionId) =>
                  onOpenQuickAction(role, actionId)
                }
                onActivate={() => onActivate(role)}
                onEdit={() => onEdit(role)}
                onDelete={() => onDelete(role)}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
