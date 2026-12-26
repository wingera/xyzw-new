import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import {
  Activity,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  LockKeyhole,
  Megaphone,
  MessageCircle,
  MessageSquareReply,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  BroadcastRequestSchema,
  ContactsSchema,
  GenerateAccessCodesRequestSchema,
  ReplyFeedbackRequestSchema,
  UpdateMaintenanceRequestSchema,
  type AccessCodeItem,
  type AdminUserSummary,
  type CodeBatchType,
  type FeedbackTicket,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { ApiClientError } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth.store";
import {
  useAdminActivationCodesQuery,
  useAdminFeedbackQuery,
  useAdminInvitesQuery,
  useAdminMaintenanceQuery,
  useAdminSystemStatusQuery,
  useAdminTaskLogsQuery,
  useAdminWechatContactsQuery,
  useBroadcastChangelogMutation,
  useGenerateAccessCodesMutation,
  useReplyFeedbackMutation,
  useRevokeAccessCodeMutation,
  useSaveWechatContactsMutation,
  useUpdateAdminUserMutation,
  useUpdateMaintenanceMutation,
  type WechatContact,
} from "@/features/admin/api";
import { useAdminUsersQuery } from "@/features/admin/useAdminUsersQuery";
import { ManagedReleasesPanel } from "@/features/admin/components/ManagedReleasesPanel";
import { GameAssetsAdminSection } from "@/features/admin/components/GameAssetsAdminSection";
import { SystemSchedulesAdminSection } from "@/features/admin/components/SystemSchedulesAdminSection";
import { AccessPolicyPanel } from "@/features/admin/components/AccessPolicyPanel";
import { AdminResetPasswordDialog } from "@/features/admin/components/AdminResetPasswordDialog";
import {
  formatUptime,
  LOG_LEVEL_TONE,
  parseAdminTab,
  TICKET_STATUS_META,
  toDateTimeLocalValue,
  type AdminTab,
  type CodeFilter,
} from "@/features/admin/adminPageHelpers";

export function AdminOverviewPage() {
  const currentUser = useAuthStore((state) => state.user);
  const isAdmin = currentUser?.role === "admin";
  const canAccessAdmin = Boolean(isAdmin && currentUser?.mfaEnabled);

  const [searchParams, setSearchParams] = useSearchParams();
  const tab: AdminTab = parseAdminTab(searchParams.get("tab"));
  const setTab = (next: AdminTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === "users") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };
  const [userSearch, setUserSearch] = useState("");
  const [codeFilter, setCodeFilter] = useState<CodeFilter>("all");
  const [logRoleFilter, setLogRoleFilter] = useState("");

  const usersQuery = useAdminUsersQuery(canAccessAdmin ? currentUser?.id : undefined, userSearch);
  const invitesQuery = useAdminInvitesQuery(canAccessAdmin);
  const activationsQuery = useAdminActivationCodesQuery(canAccessAdmin);
  const feedbackQuery = useAdminFeedbackQuery(canAccessAdmin);
  const maintenanceQuery = useAdminMaintenanceQuery(canAccessAdmin);
  const contactsQuery = useAdminWechatContactsQuery(canAccessAdmin);
  const taskLogsQuery = useAdminTaskLogsQuery(
    canAccessAdmin,
    logRoleFilter.trim() || undefined
  );
  const systemStatusQuery = useAdminSystemStatusQuery(canAccessAdmin);

  const updateUserMutation = useUpdateAdminUserMutation();
  const generateCodesMutation = useGenerateAccessCodesMutation();
  const revokeCodeMutation = useRevokeAccessCodeMutation();
  const replyFeedbackMutation = useReplyFeedbackMutation();
  const updateMaintenanceMutation = useUpdateMaintenanceMutation();
  const broadcastMutation = useBroadcastChangelogMutation();
  const saveContactsMutation = useSaveWechatContactsMutation();

  const [newlyGeneratedCodes, setNewlyGeneratedCodes] = useState<
    AccessCodeItem[]
  >([]);

  const [genOpen, setGenOpen] = useState(false);
  const [genType, setGenType] = useState<CodeBatchType>("activation");
  const [genCount, setGenCount] = useState("5");
  const [genDays, setGenDays] = useState("30");
  const [genExpiresInDays, setGenExpiresInDays] = useState("");
  const [genError, setGenError] = useState<string | null>(null);

  const [replyTarget, setReplyTarget] = useState<FeedbackTicket | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyStatus, setReplyStatus] =
    useState<FeedbackTicket["status"]>("resolved");
  const [replyError, setReplyError] = useState<string | null>(null);

  const [maintEnabled, setMaintEnabled] = useState(false);
  const [maintTitle, setMaintTitle] = useState("系统维护");
  const [maintMessage, setMaintMessage] = useState("系统维护中，请稍后再试");
  const [maintEstimatedEnd, setMaintEstimatedEnd] = useState("");

  // Broadcast form state
  const [bcVersion, setBcVersion] = useState("v3.1.0");
  const [bcTitle, setBcTitle] = useState("");
  const [bcSummary, setBcSummary] = useState("");
  const [bcHighlightsText, setBcHighlightsText] = useState("");
  const [bcAnnounce, setBcAnnounce] = useState(true);
  const [bcPinned, setBcPinned] = useState(false);
  const [bcConfirmRequired, setBcConfirmRequired] = useState(false);

  // WeChat contacts editor state
  const [contactsDraft, setContactsDraft] = useState<WechatContact[]>([]);

  const [notice, setNotice] = useState<{
    tone: "info" | "ok" | "warn" | "danger";
    message: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUserSummary | null>(null);

  useEffect(() => {
    const cfg = maintenanceQuery.data;
    if (!cfg) return;
    setMaintEnabled(cfg.enabled);
    setMaintTitle(cfg.title);
    setMaintMessage(cfg.message);
    setMaintEstimatedEnd(toDateTimeLocalValue(cfg.estimatedEndAt));
  }, [maintenanceQuery.data]);

  useEffect(() => {
    if (contactsQuery.data) {
      setContactsDraft(contactsQuery.data.items);
    }
  }, [contactsQuery.data]);

  const filteredUsers = usersQuery.items;
  const tickets = feedbackQuery.data?.items ?? [];
  const taskLogs = taskLogsQuery.data?.items ?? [];
  const sysStatus = systemStatusQuery.data;

  const allCodes = useMemo(() => {
    const combined = [
      ...(invitesQuery.data?.items ?? []),
      ...(activationsQuery.data?.items ?? []),
    ];
    combined.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    if (codeFilter === "all") return combined;
    return combined.filter((item) => item.type === codeFilter);
  }, [invitesQuery.data, activationsQuery.data, codeFilter]);

  if (!isAdmin) {
    return (
      <Panel className="mx-auto max-w-lg p-6 text-center space-y-3">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[12px] bg-[var(--status-danger-soft)] text-[var(--status-danger)]">
          <LockKeyhole className="h-5 w-5" />
        </div>
        <h2 className="text-[16px] font-semibold text-[var(--ink-primary)]">
          仅管理员可访问系统后台
        </h2>
        <p className="text-[13px] text-[var(--ink-secondary)]">
          当前账号角色为{" "}
          <span className="font-mono">{currentUser?.role ?? "guest"}</span>
          ，无权查看后台管理功能。
        </p>
        <div className="pt-1">
          <Button variant="secondary" size="sm" asChild>
            <Link to="/workspace/tokens" className="no-underline">
              返回工作台
            </Link>
          </Button>
        </div>
      </Panel>
    );
  }

  if (!currentUser?.mfaEnabled) {
    return (
      <Panel className="mx-auto max-w-lg p-6 text-center space-y-3">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[12px] bg-[var(--status-warn-soft)] text-[var(--status-warn)]">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <h2 className="text-[16px] font-semibold text-[var(--ink-primary)]">
          进入系统后台前需启用 TOTP 二次验证
        </h2>
        <p className="text-[13px] text-[var(--ink-secondary)]">
          所有 `/api/v1/admin/*` 接口均强制执行管理员身份与 MFA 双门禁。请先前往「个人与安全」绑定验证器应用。
        </p>
        <div className="pt-1">
          <Button size="sm" asChild>
            <Link to="/workspace/account" className="no-underline">
              前往启用 MFA
            </Link>
          </Button>
        </div>
      </Panel>
    );
  }

  const handleUpdateUser = async (
    target: AdminUserSummary,
    patch: { role?: AdminUserSummary["role"]; status?: AdminUserSummary["status"] }
  ) => {
    setNotice(null);
    try {
      const updated = await updateUserMutation.mutateAsync({
        userId: target.id,
        payload: patch,
      });
      setNotice({
        tone: "ok",
        message: `已更新 ${updated.username}（角色：${updated.role}，状态：${updated.status === "active" ? "正常" : "已封禁"}），其现有会话与运行任务已同步吊销。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "更新用户状态失败",
      });
    }
  };

  const handleGenerateCodes = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setGenError(null);
    setNotice(null);

    const parsed = GenerateAccessCodesRequestSchema.safeParse({
      type: genType,
      count: Number(genCount),
      planDays: genType === "activation" ? Number(genDays) : undefined,
      expiresInDays: genExpiresInDays.trim()
        ? Number(genExpiresInDays)
        : undefined,
    });
    if (!parsed.success) {
      setGenError(parsed.error.issues[0]?.message ?? "请检查批量生成参数");
      return;
    }

    try {
      const res = await generateCodesMutation.mutateAsync(parsed.data);
      setNewlyGeneratedCodes(res.items);
      setGenOpen(false);
      setNotice({
        tone: "ok",
        message: `已生成 ${res.items.length} 个${genType === "invite" ? "邀请码" : "激活码"}，请立即复制保存完整明文（刷新后仅保留掩码）。`,
      });
    } catch (error) {
      setGenError(
        error instanceof ApiClientError ? error.message : "生成编码失败"
      );
    }
  };

  const handleRevokeCode = async (item: AccessCodeItem) => {
    setNotice(null);
    try {
      await revokeCodeMutation.mutateAsync({
        codeId: item.id,
        type: item.type,
      });
      setNotice({ tone: "ok", message: `已作废编码 ${item.code}。` });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "作废编码失败",
      });
    }
  };

  const handleReplyTicket = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!replyTarget) return;
    setReplyError(null);
    setNotice(null);

    const parsed = ReplyFeedbackRequestSchema.safeParse({
      status: replyStatus,
      adminReply: replyText,
    });
    if (!parsed.success) {
      setReplyError(parsed.error.issues[0]?.message ?? "请填写有效的回复内容");
      return;
    }

    try {
      await replyFeedbackMutation.mutateAsync({
        ticketId: replyTarget.id,
        payload: parsed.data,
      });
      setReplyTarget(null);
      setReplyText("");
      setNotice({ tone: "ok", message: "工单回复已保存并同步给用户。" });
    } catch (error) {
      setReplyError(
        error instanceof ApiClientError ? error.message : "提交回复失败"
      );
    }
  };

  const handleBroadcast = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice(null);
    const highlights = bcHighlightsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const parsed = BroadcastRequestSchema.safeParse({
      version: bcVersion,
      title: bcTitle,
      summary: bcSummary,
      highlights,
      announce: bcAnnounce,
      pinned: bcPinned,
      confirmationRequired: bcConfirmRequired,
    });
    if (!parsed.success) {
      setNotice({
        tone: "danger",
        message: parsed.error.issues[0]?.message ?? "请完善公告广播表单",
      });
      return;
    }

    try {
      const created = await broadcastMutation.mutateAsync(parsed.data);
      setBcTitle("");
      setBcSummary("");
      setBcHighlightsText("");
      setBcPinned(false);
      setBcConfirmRequired(false);
      setNotice({
        tone: "ok",
        message: `已发布 ${created.version}「${created.title}」并向全部活跃用户推送实时通知。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "发布广播失败",
      });
    }
  };

  const handleSaveContacts = async () => {
    setNotice(null);
    const parsed = ContactsSchema.safeParse({ items: contactsDraft });
    if (!parsed.success) {
      setNotice({
        tone: "danger",
        message:
          parsed.error.issues[0]?.message ??
          "请检查微信联系配置（slug 仅限小写字母/数字/连字符且不可重复）",
      });
      return;
    }
    try {
      await saveContactsMutation.mutateAsync(parsed.data.items);
      setNotice({
        tone: "ok",
        message: `已原子保存 ${parsed.data.items.length} 条微信联系配置（公开访问路径 /wx/<slug>）。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "保存微信联系配置失败",
      });
    }
  };

  const handleSaveMaintenance = async (overrideEnabled?: boolean) => {
    setNotice(null);
    const nextEnabled =
      overrideEnabled !== undefined ? overrideEnabled : maintEnabled;
    const estimatedEndAt = maintEstimatedEnd.trim()
      ? new Date(maintEstimatedEnd).toISOString()
      : null;

    const parsed = UpdateMaintenanceRequestSchema.safeParse({
      enabled: nextEnabled,
      title: maintTitle,
      message: maintMessage,
      estimatedEndAt,
    });
    if (!parsed.success) {
      setNotice({
        tone: "danger",
        message: parsed.error.issues[0]?.message ?? "请检查维护配置表单",
      });
      return;
    }

    try {
      const saved = await updateMaintenanceMutation.mutateAsync(parsed.data);
      setMaintEnabled(saved.enabled);
      setNotice({
        tone: saved.enabled ? "warn" : "ok",
        message: saved.enabled
          ? "全局维护模式已开启，已停止运行任务并向全部在线客户端广播通知。"
          : "全局维护模式已关闭，普通业务接口已恢复正常访问。",
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "更新维护配置失败",
      });
    }
  };

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  const adminError =
    usersQuery.error ??
    invitesQuery.error ??
    activationsQuery.error ??
    feedbackQuery.error ??
    maintenanceQuery.error ??
    contactsQuery.error ??
    taskLogsQuery.error ??
    systemStatusQuery.error;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              系统后台管理
            </h2>
            <Badge tone="accent">管理员 + MFA 已验证</Badge>
          </div>
          <p className="text-[13px] text-[var(--ink-secondary)]">
            账号风控、邀请/激活码、工单回复、全站任务日志、公告广播、微信联系配置与运行状态监控。
          </p>
        </div>

        <Tabs
          value={tab}
          onValueChange={setTab}
          items={[
            { value: "users", label: "账号", count: usersQuery.totalUsers },
            { value: "codes", label: "发码", count: allCodes.length },
            {
              value: "tickets",
              label: "工单",
              count: tickets.filter((t) => t.status !== "resolved").length,
            },
            { value: "logs", label: "任务日志" },
            { value: "ops", label: "广播与联系" },
            { value: "assets", label: "共享资源" },
            { value: "schedules", label: "任务调度" },
            { value: "system", label: "维护与状态" },
          ]}
        />
      </div>

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {adminError && (
        <Alert tone="danger" title="加载后台数据失败">
          {adminError instanceof ApiClientError
            ? adminError.message
            : "无法请求管理员接口，请确认会话与 MFA 状态有效。"}
        </Alert>
      )}

      {tab === "users" && (
        <Panel className="overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
              <Input
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="搜索用户名或邮箱..."
                className="pl-9"
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void usersQuery.refetch()}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${usersQuery.isFetching ? "animate-spin" : ""}`}
              />
              刷新列表
            </Button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[740px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/40 text-xs font-medium text-[var(--ink-secondary)]">
                  <th className="px-4 py-2.5">账号</th>
                  <th className="px-4 py-2.5">权限角色</th>
                  <th className="px-4 py-2.5">MFA</th>
                  <th className="px-4 py-2.5">托管角色数</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5 text-right">风控操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {usersQuery.isPending ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                    >
                      正在加载账号列表...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                    >
                      未找到匹配的账号。
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((user, index) => {
                    const isSelf = user.id === currentUser?.id;
                    return (
                      <tr
                        key={user.id}
                        ref={index === filteredUsers.length - 1 ? usersQuery.setLastRow : undefined}
                        className="hover:bg-[var(--surface-fill)]/35 transition-colors"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                            <span>{user.username}</span>
                            {isSelf && <Badge tone="accent">当前账号</Badge>}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--ink-muted)]">
                            {user.email ?? "未绑定邮箱"}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            aria-label={`调整 ${user.username} 角色`}
                            value={user.role}
                            disabled={isSelf || updateUserMutation.isPending}
                            onChange={(e) => {
                              const nextRole = e.target
                                .value as AdminUserSummary["role"];
                              void handleUpdateUser(user, { role: nextRole });
                            }}
                            className="h-8 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 text-xs text-[var(--ink-primary)] disabled:opacity-50"
                          >
                            <option value="user">user</option>
                            <option value="vip">vip</option>
                            <option value="admin">admin</option>
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <Badge tone={user.mfaEnabled ? "ok" : "warn"}>
                            {user.mfaEnabled ? "已开启" : "未开启"}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                          {user.roleCount}
                        </td>
                        <td className="px-4 py-3">
                          <Badge
                            tone={user.status === "active" ? "ok" : "danger"}
                          >
                            {user.status === "active" ? "正常" : "已封禁"}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isSelf}
                              onClick={() => setResetTarget(user)}
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              重置密码
                            </Button>
                            <Button
                              variant={
                                user.status === "active" ? "danger" : "secondary"
                              }
                              size="sm"
                              disabled={isSelf || updateUserMutation.isPending}
                              onClick={() => {
                                const nextStatus =
                                  user.status === "active"
                                    ? "suspended"
                                    : "active";
                                void handleUpdateUser(user, {
                                  status: nextStatus,
                                });
                              }}
                            >
                              {user.status === "active" ? (
                                <>
                                  <Ban className="h-3.5 w-3.5" />
                                  封禁
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  恢复
                                </>
                              )}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {tab === "codes" && (
        <div className="space-y-4">
          <AccessPolicyPanel enabled={canAccessAdmin} onNotice={setNotice} />
          {newlyGeneratedCodes.length > 0 && (
            <Panel className="border border-[var(--accent-primary)]/35 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    本次新生成编码（明文仅展示一次）
                  </div>
                  <p className="text-[12px] text-[var(--ink-secondary)]">
                    服务端仅持久化 HMAC 摘要与掩码，关闭或刷新页面后无法再次查看完整编码。
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() =>
                      void copyText(
                        "all-new-codes",
                        newlyGeneratedCodes.map((c) => c.code).join("\n")
                      )
                    }
                  >
                    {copiedId === "all-new-codes" ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        已复制全部
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        复制全部 ({newlyGeneratedCodes.length})
                      </>
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setNewlyGeneratedCodes([])}
                  >
                    收起
                  </Button>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {newlyGeneratedCodes.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] bg-[var(--surface-fill)]/70 px-3 py-2 font-mono text-xs"
                  >
                    <span className="truncate font-semibold text-[var(--ink-primary)]">
                      {item.code}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void copyText(item.id, item.code)}
                    >
                      {copiedId === item.id ? "已复制" : "复制"}
                    </Button>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          <Panel className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[var(--ink-primary)]">
                  邀请码与激活码台账
                </span>
                <select
                  aria-label="筛选编码类型"
                  value={codeFilter}
                  onChange={(e) => setCodeFilter(e.target.value as CodeFilter)}
                  className="h-8 rounded-full border border-transparent bg-[var(--surface-fill)] px-3 text-xs text-[var(--ink-primary)]"
                >
                  <option value="all">全部类型</option>
                  <option value="invite">注册邀请码</option>
                  <option value="activation">VIP 激活码</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="刷新编码台账"
                  onClick={() => {
                    void invitesQuery.refetch();
                    void activationsQuery.refetch();
                  }}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      invitesQuery.isFetching || activationsQuery.isFetching
                        ? "animate-spin"
                        : ""
                    }`}
                  />
                </Button>
                <Button size="sm" onClick={() => setGenOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  批量生成
                </Button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/40 text-xs font-medium text-[var(--ink-secondary)]">
                    <th className="px-4 py-2.5">掩码编码</th>
                    <th className="px-4 py-2.5">类型</th>
                    <th className="px-4 py-2.5">状态</th>
                    <th className="px-4 py-2.5">核销用户</th>
                    <th className="px-4 py-2.5">过期时间</th>
                    <th className="px-4 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {invitesQuery.isPending || activationsQuery.isPending ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                      >
                        正在加载编码台账...
                      </td>
                    </tr>
                  ) : allCodes.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                      >
                        暂无记录，点击「批量生成」创建邀请码或 VIP 激活码。
                      </td>
                    </tr>
                  ) : (
                    allCodes.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3 font-mono text-xs font-medium text-[var(--ink-primary)]">
                          {item.code}
                        </td>
                        <td className="px-4 py-3 text-xs text-[var(--ink-secondary)]">
                          {item.type === "invite"
                            ? "注册邀请码"
                            : `VIP 激活码 (${item.planDays ?? 30}天)`}
                        </td>
                        <td className="px-4 py-3">
                          <Badge
                            tone={
                              item.status === "unused"
                                ? "ok"
                                : item.status === "used"
                                  ? "neutral"
                                  : "danger"
                            }
                          >
                            {item.status === "unused"
                              ? "未使用"
                              : item.status === "used"
                                ? "已核销"
                                : "已作废"}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-[var(--ink-secondary)]">
                          {item.usedBy ?? "—"}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {item.expiresAt
                            ? new Date(item.expiresAt).toLocaleString()
                            : "长期有效"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {item.status === "unused" ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={revokeCodeMutation.isPending}
                              onClick={() => void handleRevokeCode(item)}
                            >
                              作废
                            </Button>
                          ) : (
                            <span className="text-xs text-[var(--ink-muted)]">
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}

      {tab === "tickets" && (
        <Panel className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <span className="text-sm font-semibold text-[var(--ink-primary)]">
              全部用户工单
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void feedbackQuery.refetch()}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${feedbackQuery.isFetching ? "animate-spin" : ""}`}
              />
              刷新工单
            </Button>
          </div>

          {feedbackQuery.isPending ? (
            <div className="p-8 text-center text-xs text-[var(--ink-muted)]">
              正在加载工单列表...
            </div>
          ) : tickets.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--ink-muted)]">
              暂无用户反馈工单。
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {tickets.map((ticket) => {
                const meta = TICKET_STATUS_META[ticket.status];
                return (
                  <div
                    key={ticket.id}
                    className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--ink-primary)]">
                          {ticket.title}
                        </span>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <span className="font-mono text-xs text-[var(--ink-muted)]">
                          @{ticket.username}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {new Date(ticket.updatedAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-xs leading-5 text-[var(--ink-secondary)]">
                        {ticket.content}
                      </p>
                      {ticket.adminReply && (
                        <div className="rounded-[8px] bg-[var(--surface-fill)]/70 px-3 py-2 text-xs text-[var(--ink-primary)]">
                          管理员回复：{ticket.adminReply}
                        </div>
                      )}
                    </div>

                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0"
                      onClick={() => {
                        setReplyTarget(ticket);
                        setReplyText(ticket.adminReply ?? "");
                        setReplyStatus(
                          ticket.status === "open" ? "resolved" : ticket.status
                        );
                        setReplyError(null);
                      }}
                    >
                      <MessageSquareReply className="h-3.5 w-3.5" />
                      处理工单
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      )}

      {tab === "logs" && (
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
            <span className="text-sm font-semibold text-[var(--ink-primary)]">
              全站任务运行日志巡检（最近 100 条）
            </span>
            <div className="flex items-center gap-2">
              <Input
                value={logRoleFilter}
                onChange={(e) => setLogRoleFilter(e.target.value)}
                placeholder="按角色 UUID 筛选（可选）"
                className="h-8 w-56 font-mono text-xs"
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void taskLogsQuery.refetch()}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${taskLogsQuery.isFetching ? "animate-spin" : ""}`}
                />
                刷新
              </Button>
            </div>
          </div>

          <div className="max-h-[460px] overflow-y-auto divide-y divide-[var(--border-subtle)] font-mono text-xs">
            {taskLogsQuery.isPending ? (
              <div className="p-8 text-center text-[var(--ink-muted)]">
                正在读取全站任务日志...
              </div>
            ) : taskLogs.length === 0 ? (
              <div className="p-8 text-center text-[var(--ink-muted)]">
                暂无全站任务日志记录。
              </div>
            ) : (
              taskLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={LOG_LEVEL_TONE[entry.level]}>
                        {entry.level.toUpperCase()}
                      </Badge>
                      <span className="text-[var(--ink-primary)] break-all">
                        {entry.message}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      role:{entry.roleId.slice(0, 8)} · user:
                      {entry.userId.slice(0, 8)} · run:
                      {entry.runId.slice(0, 8)}
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-[var(--ink-muted)] tabular-nums">
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </Panel>
      )}

      {tab === "ops" && (
        <div className="space-y-5">
        <div className="grid gap-5 lg:grid-cols-2">
          {/* Announcement & Changelog Broadcast */}
          <Panel className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
              <Megaphone className="h-4 w-4 text-[var(--accent-primary)]" />
              <span>发布更新日志与全站公告广播</span>
            </div>
            <form onSubmit={handleBroadcast} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--ink-primary)]">
                    版本号
                  </label>
                  <Input
                    value={bcVersion}
                    onChange={(e) => setBcVersion(e.target.value)}
                    placeholder="v3.1.0"
                    className="font-mono"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--ink-primary)]">
                    标题
                  </label>
                  <Input
                    value={bcTitle}
                    onChange={(e) => setBcTitle(e.target.value)}
                    placeholder="例如：P0–P2 全量持久化与快捷工作台上线"
                    required
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  摘要说明
                </label>
                <textarea
                  rows={3}
                  value={bcSummary}
                  onChange={(e) => setBcSummary(e.target.value)}
                  placeholder="说明本次更新或公告的核心内容..."
                  required
                  className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  亮点条目（每行一条，可选）
                </label>
                <textarea
                  rows={3}
                  value={bcHighlightsText}
                  onChange={(e) => setBcHighlightsText(e.target.value)}
                  placeholder={"155 项角色任务设置全量服务端持久化\n支持 23 项资源实时同步与每日增减统计"}
                  className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
                />
              </div>
              <div className="space-y-2 rounded-[10px] bg-[var(--surface-fill)]/60 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-primary)]">
                    同时展示在工作台「公告通知」弹窗
                  </span>
                  <Switch
                    checked={bcAnnounce}
                    onCheckedChange={setBcAnnounce}
                    label="同步为公告"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-primary)]">
                    置顶展示（优先排在公告与日志顶部）
                  </span>
                  <Switch
                    checked={bcPinned}
                    onCheckedChange={setBcPinned}
                    label="置顶展示"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-primary)]">
                    需要用户明确点击「我已阅读并确认」（独立于已读回执）
                  </span>
                  <Switch
                    checked={bcConfirmRequired}
                    onCheckedChange={setBcConfirmRequired}
                    label="需要用户确认"
                  />
                </div>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={broadcastMutation.isPending}
              >
                {broadcastMutation.isPending ? "发布广播中..." : "发布并推送全站通知"}
              </Button>
            </form>
          </Panel>

          {/* WeChat Contacts Config */}
          <Panel className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                <MessageCircle className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>公开微信联系配置（/wx/:slug）</span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setContactsDraft((prev) => [
                    ...prev,
                    {
                      slug: `contact-${prev.length + 1}`,
                      label: "客服微信",
                      wechatId: "",
                      enabled: true,
                    },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                新增
              </Button>
            </div>

            {contactsDraft.length === 0 ? (
              <div className="rounded-[12px] bg-[var(--surface-fill)]/55 p-6 text-center text-xs text-[var(--ink-muted)]">
                暂无微信联系配置，点击右上角「新增」后保存即可通过 `/wx/&lt;slug&gt;` 公开访问。
              </div>
            ) : (
              <div className="space-y-3">
                {contactsDraft.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-[12px] border border-[var(--border-subtle)] p-3 space-y-2"
                  >
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Input
                        value={item.slug}
                        onChange={(e) =>
                          setContactsDraft((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, slug: e.target.value } : c
                            )
                          )
                        }
                        placeholder="slug (如 support)"
                        className="h-8 font-mono text-xs"
                      />
                      <Input
                        value={item.label}
                        onChange={(e) =>
                          setContactsDraft((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, label: e.target.value } : c
                            )
                          )
                        }
                        placeholder="展示名称"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={item.wechatId}
                        onChange={(e) =>
                          setContactsDraft((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, wechatId: e.target.value } : c
                            )
                          )
                        }
                        placeholder="微信号"
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={item.enabled}
                          onCheckedChange={(enabled) =>
                            setContactsDraft((prev) =>
                              prev.map((c, i) =>
                                i === idx ? { ...c, enabled } : c
                              )
                            )
                          }
                          label={`启用 ${item.slug}`}
                        />
                        <span className="text-[var(--ink-secondary)]">
                          {item.enabled ? "公开启用" : "已隐藏"} · /wx/{item.slug}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setContactsDraft((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[var(--status-danger)]" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <Button
              size="sm"
              disabled={saveContactsMutation.isPending}
              onClick={() => void handleSaveContacts()}
            >
              {saveContactsMutation.isPending ? "保存中..." : "保存全部微信配置"}
            </Button>
          </Panel>
        </div>

        <ManagedReleasesPanel enabled={canAccessAdmin} onNotice={setNotice} />
        </div>
      )}

      {tab === "assets" && <GameAssetsAdminSection enabled={canAccessAdmin} />}

      {tab === "schedules" && (
        <SystemSchedulesAdminSection enabled={canAccessAdmin} />
      )}

      {tab === "system" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                <ShieldAlert className="h-4 w-4 text-[var(--status-warn)]" />
                <span>全局维护模式门禁</span>
              </div>
              <Switch
                checked={maintEnabled}
                disabled={updateMaintenanceMutation.isPending}
                onCheckedChange={(enabled) => {
                  setMaintEnabled(enabled);
                  void handleSaveMaintenance(enabled);
                }}
                label="切换维护模式"
              />
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  维护页标题
                </label>
                <Input
                  value={maintTitle}
                  onChange={(e) => setMaintTitle(e.target.value)}
                  disabled={updateMaintenanceMutation.isPending}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  维护说明文案
                </label>
                <textarea
                  rows={3}
                  value={maintMessage}
                  onChange={(e) => setMaintMessage(e.target.value)}
                  disabled={updateMaintenanceMutation.isPending}
                  className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  预计恢复时间（可选）
                </label>
                <Input
                  type="datetime-local"
                  value={maintEstimatedEnd}
                  onChange={(e) => setMaintEstimatedEnd(e.target.value)}
                  disabled={updateMaintenanceMutation.isPending}
                />
              </div>
              <Button
                size="sm"
                disabled={updateMaintenanceMutation.isPending}
                onClick={() => void handleSaveMaintenance()}
              >
                {updateMaintenanceMutation.isPending
                  ? "保存中..."
                  : "保存维护公告"}
              </Button>
            </div>
          </Panel>

          {/* Detailed Admin System Status */}
          <Panel className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>后端运行与调度器巡检</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新系统运行状态"
                onClick={() => void systemStatusQuery.refetch()}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${systemStatusQuery.isFetching ? "animate-spin" : ""}`}
                />
              </Button>
            </div>

            {!sysStatus ? (
              <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                正在读取系统状态...
              </div>
            ) : (
              <dl className="divide-y divide-[var(--border-subtle)] text-xs">
                <div className="flex justify-between py-2">
                  <dt className="text-[var(--ink-secondary)]">数据库 / 运行时长</dt>
                  <dd className="font-mono text-[var(--ink-primary)] tabular-nums">
                    {sysStatus.database.driver} ({sysStatus.database.connections}) ·{" "}
                    {formatUptime(sysStatus.uptimeSeconds)}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[var(--ink-secondary)]">全局 Cron 开关</dt>
                  <dd>
                    <Badge tone={sysStatus.scheduler.enabled ? "ok" : "warn"}>
                      {sysStatus.scheduler.enabled
                        ? "已开启自动调度"
                        : "进程级已关闭 (TASK_CRON_ENABLED=false)"}
                    </Badge>
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[var(--ink-secondary)]">
                    计划 / 定时器 / 运行中 / 排队
                  </dt>
                  <dd className="font-mono text-[var(--ink-primary)] tabular-nums">
                    {sysStatus.scheduler.enabledPlans} /{" "}
                    {sysStatus.scheduler.timers} / {sysStatus.scheduler.running}{" "}
                    / {sysStatus.scheduler.queued}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[var(--ink-secondary)]">
                    在线 WebSocket 客户端
                  </dt>
                  <dd className="font-mono text-[var(--ink-primary)] tabular-nums">
                    {sysStatus.websocketClients}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[var(--ink-secondary)]">游戏连接池指标</dt>
                  <dd className="font-mono text-[var(--ink-primary)] tabular-nums">
                    {sysStatus.gameConnections
                      ? `已连 ${sysStatus.gameConnections.connected} · 建连中 ${sysStatus.gameConnections.connecting} · 待处理指令 ${sysStatus.gameConnections.pendingCommands}/${sysStatus.gameConnections.perConnectionLimit}`
                      : "适配器未上报"}
                  </dd>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5 py-2.5">
                  <dt className="text-[var(--ink-secondary)]">外部集成配置</dt>
                  <dd className="flex flex-wrap gap-1">
                    <Badge
                      tone={
                        sysStatus.integrations.gameConfigured ? "ok" : "neutral"
                      }
                    >
                      游戏 WSS
                    </Badge>
                    <Badge
                      tone={
                        sysStatus.integrations.smtpConfigured ? "ok" : "neutral"
                      }
                    >
                      SMTP
                    </Badge>
                    <Badge
                      tone={
                        sysStatus.integrations.authorizationConfigured
                          ? "ok"
                          : "neutral"
                      }
                    >
                      微信授权
                    </Badge>
                    <Badge
                      tone={
                        sysStatus.integrations.importConfigured
                          ? "ok"
                          : "neutral"
                      }
                    >
                      URL 代理
                    </Badge>
                  </dd>
                </div>
                {sysStatus.gameCapabilities && (
                  <div className="space-y-2 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--ink-secondary)]">
                        后台游戏配置状态
                      </dt>
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        仅反映配置就绪条件，不代表游戏服连通或验收通过
                      </span>
                    </div>
                    <dd className="grid grid-cols-2 gap-2">
                      <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          本地有效题库
                        </div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
                          {sysStatus.gameCapabilities.localQuizQuestions} 题
                        </div>
                      </div>
                      <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          已发布 H5 脚本
                        </div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
                          {sysStatus.gameCapabilities.publishedH5Scripts} / 27
                        </div>
                      </div>
                      <div className="flex items-center justify-between rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          盐场地图主机
                        </span>
                        <Badge
                          tone={
                            sysStatus.gameCapabilities.saltMapConfigured
                              ? "ok"
                              : "neutral"
                          }
                        >
                          {sysStatus.gameCapabilities.saltMapConfigured
                            ? "已配置"
                            : "未配置"}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          共享资源根目录
                        </span>
                        <Badge
                          tone={
                            sysStatus.gameCapabilities.assetRootConfigured
                              ? "ok"
                              : "neutral"
                          }
                        >
                          {sysStatus.gameCapabilities.assetRootConfigured
                            ? "已配置"
                            : "未配置"}
                        </Badge>
                      </div>
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </Panel>
        </div>
      )}

      <Dialog
        open={genOpen}
        onOpenChange={(open) => {
          setGenOpen(open);
          if (!open) setGenError(null);
        }}
        title="批量生成邀请码 / 激活码"
        description="完整明文编码仅在生成响应中返回一次，服务端仅持久化 HMAC 摘要与掩码。"
      >
        <form onSubmit={handleGenerateCodes} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--ink-primary)]">
                编码类型
              </label>
              <select
                value={genType}
                onChange={(e) => setGenType(e.target.value as CodeBatchType)}
                disabled={generateCodesMutation.isPending}
                className="h-9 w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] px-3 text-xs text-[var(--ink-primary)]"
              >
                <option value="activation">VIP 激活码</option>
                <option value="invite">注册邀请码</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--ink-primary)]">
                生成数量（1–100）
              </label>
              <Input
                type="number"
                min={1}
                max={100}
                value={genCount}
                onChange={(e) => setGenCount(e.target.value)}
                disabled={generateCodesMutation.isPending}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {genType === "activation" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--ink-primary)]">
                  VIP 有效时长（天）
                </label>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={genDays}
                  onChange={(e) => setGenDays(e.target.value)}
                  disabled={generateCodesMutation.isPending}
                />
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--ink-primary)]">
                编码过期天数（可选，1–365）
              </label>
              <Input
                type="number"
                min={1}
                max={365}
                placeholder="留空表示长期有效"
                value={genExpiresInDays}
                onChange={(e) => setGenExpiresInDays(e.target.value)}
                disabled={generateCodesMutation.isPending}
              />
            </div>
          </div>

          {genError && <Alert tone="danger">{genError}</Alert>}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setGenOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={generateCodesMutation.isPending}
            >
              {generateCodesMutation.isPending ? "生成中..." : "立即生成"}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(replyTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setReplyTarget(null);
            setReplyError(null);
          }
        }}
        title={replyTarget ? `处理工单 · ${replyTarget.title}` : "处理工单"}
      >
        <form onSubmit={handleReplyTicket} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--ink-primary)]">
              流转状态
            </label>
            <select
              value={replyStatus}
              onChange={(e) =>
                setReplyStatus(e.target.value as FeedbackTicket["status"])
              }
              disabled={replyFeedbackMutation.isPending}
              className="h-9 w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] px-3 text-xs text-[var(--ink-primary)]"
            >
              <option value="open">待处理</option>
              <option value="in_progress">处理中</option>
              <option value="resolved">已解决</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--ink-primary)]">
              管理员回复
            </label>
            <textarea
              rows={4}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="输入处理说明或排查结论..."
              disabled={replyFeedbackMutation.isPending}
              required
              className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
            />
          </div>

          {replyError && <Alert tone="danger">{replyError}</Alert>}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setReplyTarget(null)}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={replyFeedbackMutation.isPending}
            >
              {replyFeedbackMutation.isPending ? "提交中..." : "提交回复"}
            </Button>
          </div>
        </form>
      </Dialog>

      <AdminResetPasswordDialog
        target={resetTarget}
        onClose={() => setResetTarget(null)}
      />
    </div>
  );
}
