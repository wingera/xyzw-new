import { useEffect, useMemo, useState } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Gamepad2,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Settings,
  Shield,
  UserCog,
  Users,
  Wrench,
  X,
} from "lucide-react";
import type { RoleSummary, TaskLogEntry } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { BrandMark } from "@/components/ui/BrandMark";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { queryKeys } from "@/lib/query-keys";
import {
  useMaintenanceQuery,
  useProtocolStatusQuery,
} from "@/lib/system-api";
import {
  realtimeWsClient,
  type WsConnectionStatus,
} from "@/lib/ws-client";
import { useAuthStore } from "@/stores/auth.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { useLogoutMutation } from "@/features/auth/api";
import { H5GameHost } from "@/features/game/components/H5GameHost";
import { AnnouncementDialog } from "@/features/tokens/components/AnnouncementDialog";
import { ProfileSettingsModal } from "@/features/account/components/ProfileSettingsModal";
import {
  buildMobileMoreItems,
  buildTopNavItems,
} from "./workspaceNav";

const WS_STATUS_META: Record<
  WsConnectionStatus,
  { label: string; dotClass: string }
> = {
  connected: { label: "实时通道已连接", dotClass: "bg-[var(--status-ok-fill)]" },
  connecting: {
    label: "实时通道连接中",
    dotClass: "bg-[var(--status-warn)] animate-pulse",
  },
  disconnected: { label: "实时通道未连接", dotClass: "bg-[var(--ink-muted)]" },
};

export function WorkspaceLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const logoutMutation = useLogoutMutation();
  const { setActiveRole } = useWorkspaceStore();

  const maintenanceQuery = useMaintenanceQuery();
  const protocolStatusQuery = useProtocolStatusQuery(Boolean(user));
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>(() =>
    realtimeWsClient.getStatus()
  );
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  const isAdmin = user?.role === "admin";

  // Support Monster-style URL dialog triggers (?dialog=settings | ?dialog=announcement)
  useEffect(() => {
    const dialogParam = searchParams.get("dialog");
    if (dialogParam === "settings") {
      setProfileSettingsOpen(true);
    } else if (dialogParam === "announcement") {
      setAnnouncementOpen(true);
    }
  }, [searchParams]);

  const handleAnnouncementOpenChange = (open: boolean) => {
    setAnnouncementOpen(open);
    if (!open && searchParams.get("dialog") === "announcement") {
      const next = new URLSearchParams(searchParams);
      next.delete("dialog");
      setSearchParams(next, { replace: true });
    }
  };

  const handleProfileSettingsOpenChange = (open: boolean) => {
    setProfileSettingsOpen(open);
    if (!open && searchParams.get("dialog") === "settings") {
      const next = new URLSearchParams(searchParams);
      next.delete("dialog");
      setSearchParams(next, { replace: true });
    }
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [location.pathname]);

  // Real-time authenticated WebSocket bridge (/ws)
  useEffect(() => {
    if (!user) return;
    const unsubStatus = realtimeWsClient.subscribeStatus(setWsStatus);
    const unsubEvents = realtimeWsClient.subscribe((event) => {
      if (event.type === "system.maintenance.changed") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.systemHealth,
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.adminMaintenance,
        });
        return;
      }

      if (event.type === "role.connection.changed") {
        const { roleId, state, reconnectAfter } = event.payload;
        queryClient.setQueryData<{ items: RoleSummary[] }>(
          queryKeys.roles,
          (prev) => {
            if (!prev) return prev;
            return {
              items: prev.items.map((role) =>
                role.id === roleId ? { ...role, connectionState: state } : role
              ),
            };
          }
        );
        const currentActive = useWorkspaceStore.getState().activeRole;
        if (currentActive && currentActive.id === roleId) {
          setActiveRole({ ...currentActive, connectionState: state });
        }
        if (reconnectAfter) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.roles, exact: true });
          void queryClient.invalidateQueries({
            queryKey: queryKeys.roleSettings(roleId),
          });
        }
        return;
      }

      if (event.type === "task.run.updated") {
        void queryClient.invalidateQueries({ queryKey: ["tasks", "runs"] });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.taskRunLogs(event.payload.runId),
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.gamePushStatus(event.payload.roleId),
        });
        return;
      }

      if (event.type === "task.log.appended") {
        const { runId, roleId, id, level, message, createdAt } = event.payload;
        queryClient.setQueryData<{ items: TaskLogEntry[] }>(
          queryKeys.taskRunLogs(runId),
          (prev) => {
            const entry: TaskLogEntry = { id, runId, level, message, createdAt };
            if (!prev) return { items: [entry] };
            if (prev.items.some((item) => item.id === id)) return prev;
            return { items: [...prev.items, entry] };
          }
        );
        void queryClient.invalidateQueries({
          queryKey: queryKeys.gamePushStatus(roleId),
        });
        return;
      }

      if (event.type === "notification.created") {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.notifications,
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.announcements,
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.changelogs,
        });
      }
    });

    return () => {
      unsubStatus();
      unsubEvents();
    };
  }, [user, queryClient, setActiveRole]);

  // Redirect non-admin users to /maintenance while global maintenance is active
  const maintenance = maintenanceQuery.data;
  useEffect(() => {
    if (
      maintenance?.enabled &&
      user &&
      user.role !== "admin" &&
      location.pathname !== "/maintenance"
    ) {
      navigate("/maintenance", { replace: true });
    }
  }, [maintenance?.enabled, user, location.pathname, navigate]);

  const topNavItems = useMemo(() => buildTopNavItems(isAdmin), [isAdmin]);
  const mobileMoreItems = useMemo(
    () => buildMobileMoreItems(isAdmin),
    [isAdmin],
  );

  const protocolReady = protocolStatusQuery.data?.status === "ready";
  const wsMeta = WS_STATUS_META[wsStatus];
  const avatarChar = (user?.username ?? "U").trim().slice(0, 1).toUpperCase();
  const isTokensWorkbench = location.pathname === "/workspace/tokens";

  const handleLogout = () => {
    logoutMutation.mutate(undefined, {
      onSettled: () => navigate("/login"),
    });
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Monster Desktop & Mobile Top Navigation Header */}
      <header className="pt-safe sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--surface-panel)]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-3 px-3 sm:px-5 lg:px-6">
          {/* Left: Brand + Desktop Horizontal Nav Tabs */}
          <div className="flex min-w-0 items-center gap-4 lg:gap-6">
            <Link
              to="/workspace/tokens"
              aria-label="进入角色管理"
              className="flex shrink-0 items-center gap-2 text-[15px] font-bold tracking-[-0.02em] text-[var(--ink-primary)] no-underline"
            >
              <BrandMark size="sm" />
              <span>XYZW 助手</span>
            </Link>

            <nav
              aria-label="主导航"
              className="hidden h-14 items-center gap-1 overflow-x-auto no-scrollbar md:flex"
            >
              {topNavItems.map((item) => {
                const active = item.match(location.pathname, searchParams);
                return (
                  <Link
                    key={item.id}
                    to={item.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex h-14 shrink-0 items-center px-3 text-[13.5px] transition-colors no-underline",
                      active
                        ? "font-semibold text-[var(--accent-primary)]"
                        : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    )}
                  >
                    <span>{item.label}</span>
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-2.5 bottom-0 h-[2.5px] rounded-full bg-[var(--accent-primary)]"
                      />
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Right: Status Dot + Settings Gear + Announcement + User Badge + Logout */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Subtle real-time status indicator (Desktop) */}
            <div
              title={`${wsMeta.label} · 协议适配：${
                protocolStatusQuery.isPending
                  ? "检测中"
                  : protocolReady
                    ? "配置就绪"
                    : "未配置"
              }`}
              className="hidden items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] xl:inline-flex"
            >
              <span
                className={cn("h-2 w-2 rounded-full", wsMeta.dotClass)}
                aria-hidden="true"
              />
              <span>{protocolReady ? "已就绪" : "待配置"}</span>
            </div>

            {/* Desktop Settings Gear Button -> Opens Profile Settings Modal */}
            <button
              type="button"
              aria-label="设置"
              title="个人设置"
              onClick={() => setProfileSettingsOpen(true)}
              className="hidden h-9 w-9 items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-primary)]/45 hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] md:inline-flex cursor-pointer"
            >
              <Settings className="h-4 w-4" />
            </button>

            {/* Desktop Announcement Button -> Opens Right Drawer */}
            <button
              type="button"
              aria-label="打开公告"
              onClick={() => setAnnouncementOpen(true)}
              className="hidden h-9 items-center gap-1.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)]/45 hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] md:inline-flex cursor-pointer"
            >
              <Bell className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
              <span>公告</span>
            </button>

            {/* User Identity Chip */}
            {user && (
              <>
                <button
                  type="button"
                  onClick={() => setProfileSettingsOpen(true)}
                  className="hidden items-center gap-2 rounded-full px-1.5 py-1 text-left transition-colors hover:bg-[var(--surface-fill)] md:inline-flex cursor-pointer"
                  aria-label="打开个人设置"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[13px] font-bold text-white">
                    {avatarChar}
                  </span>
                  <span className="hidden min-w-0 leading-tight lg:block">
                    <span className="block max-w-[110px] truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {user.username}
                    </span>
                    <span className="block text-[10.5px] font-medium text-[var(--accent-primary)]">
                      {isAdmin ? "超级管理员" : "普通用户"}
                    </span>
                  </span>
                </button>

                <Link
                  to="/workspace/account"
                  aria-label="个人中心"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[13px] font-bold text-white no-underline md:hidden"
                >
                  {avatarChar}
                </Link>
              </>
            )}

            {/* Logout Pill Button (Monster soft red border style) */}
            <button
              type="button"
              disabled={logoutMutation.isPending}
              aria-label="退出登录"
              onClick={handleLogout}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)]/70 px-3 text-[12.5px] font-medium text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-soft)] disabled:opacity-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>退出</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main
        className={cn(
          "mx-auto w-full flex-1 px-3 py-4 pb-24 sm:px-5 lg:px-6 lg:pb-8",
          isTokensWorkbench ? "max-w-[1440px]" : "max-w-[1280px]"
        )}
      >
        {maintenance?.enabled && user?.role === "admin" && (
          <div className="mb-4">
            <Alert
              tone="warn"
              title={`全局维护模式已开启 · ${maintenance.title}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {maintenance.message}
                  （普通业务接口当前返回 503，仅管理员后台可用）
                </span>
                {location.pathname !== "/workspace/admin" && (
                  <Button variant="secondary" size="sm" asChild>
                    <Link to="/workspace/admin?tab=system" className="no-underline">
                      <Wrench className="h-3.5 w-3.5" />
                      前往关闭维护
                    </Link>
                  </Button>
                )}
              </div>
            </Alert>
          </div>
        )}
        <Outlet />
      </main>

      {/* Monster Mobile Bottom Tab Bar (<= 768px / md:hidden) */}
      <nav
        aria-label="移动端底部导航"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--surface-panel)]/95 backdrop-blur-md md:hidden"
      >
        <div
          className={cn(
            "mx-auto grid max-w-[540px] px-1 py-1",
            isAdmin ? "grid-cols-5" : "grid-cols-4"
          )}
        >
          {isAdmin && (
            <Link
              to="/workspace/admin?tab=users"
              className={cn(
                "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium no-underline",
                location.pathname === "/workspace/admin" &&
                  (!searchParams.get("tab") ||
                    searchParams.get("tab") === "users")
                  ? "text-[var(--accent-primary)] font-semibold"
                  : "text-[var(--ink-secondary)]"
              )}
            >
              <Users className="h-[19px] w-[19px]" />
              <span>用户管理</span>
            </Link>
          )}
          <NavLink
            to="/workspace/tokens"
            className={({ isActive }) =>
              cn(
                "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium no-underline",
                isActive || location.pathname.startsWith("/workspace/settings/")
                  ? "text-[var(--accent-primary)] font-semibold"
                  : "text-[var(--ink-secondary)]"
              )
            }
          >
            <KeyRound className="h-[19px] w-[19px]" />
            <span>角色管理</span>
          </NavLink>
          <NavLink
            to="/workspace/game"
            className={({ isActive }) =>
              cn(
                "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium no-underline",
                isActive
                  ? "text-[var(--accent-primary)] font-semibold"
                  : "text-[var(--ink-secondary)]"
              )
            }
          >
            <Gamepad2 className="h-[19px] w-[19px]" />
            <span>游戏助手</span>
          </NavLink>
          {isAdmin ? (
            <button
              type="button"
              onClick={() => setMobileMoreOpen(true)}
              className={cn(
                "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium cursor-pointer",
                location.pathname === "/workspace/account" ||
                  (location.pathname === "/workspace/admin" &&
                    Boolean(searchParams.get("tab")) &&
                    searchParams.get("tab") !== "users")
                  ? "text-[var(--accent-primary)] font-semibold"
                  : "text-[var(--ink-secondary)]"
              )}
            >
              <MoreHorizontal className="h-[19px] w-[19px]" />
              <span>更多</span>
            </button>
          ) : (
            <NavLink
              to="/workspace/account"
              className={({ isActive }) =>
                cn(
                  "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium no-underline",
                  isActive
                    ? "text-[var(--accent-primary)] font-semibold"
                    : "text-[var(--ink-secondary)]"
                )
              }
            >
              <UserCog className="h-[19px] w-[19px]" />
              <span>个人中心</span>
            </NavLink>
          )}
        </div>
      </nav>

      {/* Mobile More Action Sheet (Monster-style overflow sheet for admins) */}
      {mobileMoreOpen && (
        <div className="fixed inset-0 z-50 flex items-end md:hidden">
          <div
            className="fixed inset-0 bg-black/35 backdrop-blur-[1.5px]"
            onClick={() => setMobileMoreOpen(false)}
          />
          <div className="pb-safe relative z-10 w-full rounded-t-[20px] bg-[var(--surface-panel)] p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[15px] font-semibold text-[var(--ink-primary)]">
                更多功能
              </span>
              <button
                type="button"
                aria-label="关闭更多菜单"
                onClick={() => setMobileMoreOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-fill)] text-[var(--ink-secondary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {mobileMoreItems.map((entry) => {
                const Icon = entry.icon;
                return (
                  <Link
                    key={entry.to}
                    to={entry.to}
                    onClick={() => setMobileMoreOpen(false)}
                    className="flex items-center gap-2.5 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3.5 py-3 text-[13px] font-medium text-[var(--ink-primary)] no-underline"
                  >
                    <Icon className="h-4 w-4 text-[var(--accent-primary)]" />
                    <span>{entry.label}</span>
                  </Link>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  setAnnouncementOpen(true);
                }}
                className="flex items-center gap-2.5 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3.5 py-3 text-left text-[13px] font-medium text-[var(--ink-primary)] cursor-pointer"
              >
                <Bell className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>公告通知</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Global Right-Side Announcement Drawer & Desktop Profile Settings Modal */}
      <AnnouncementDialog
        open={announcementOpen}
        onOpenChange={handleAnnouncementOpenChange}
      />
      <ProfileSettingsModal
        open={profileSettingsOpen}
        onOpenChange={handleProfileSettingsOpenChange}
      />

      {/* Persistent in-workbench H5 embedded game viewport & minimized pill */}
      <H5GameHost />
    </div>
  );
}
