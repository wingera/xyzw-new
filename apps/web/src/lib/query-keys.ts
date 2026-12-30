export const queryKeys = {
  systemHealth: ["system", "health"] as const,
  maintenance: ["system", "maintenance"] as const,
  accessPolicy: ["system", "access-policy"] as const,
  systemTaskSchedules: ["system", "task-schedules"] as const,
  announcements: ["system", "announcements"] as const,
  changelogs: ["system", "changelogs"] as const,
  protocolStatus: ["game", "protocol", "status"] as const,
  authMe: ["auth", "me"] as const,
  roles: ["roles"] as const,
  roleOrder: ["roles", "order"] as const,
  roleTrash: ["roles", "trash"] as const,
  roleDetail: (roleId: string) => ["roles", roleId] as const,
  roleSettings: (roleId: string) => ["roles", roleId, "settings"] as const,
  roleAutomation: (roleId: string) =>
    ["roles", roleId, "settings", "automation"] as const,
  taskShares: ["tasks", "shares"] as const,
  bins: ["bins"] as const,
  taskConfigs: ["tasks", "configs"] as const,
  taskTemplates: ["tasks", "templates"] as const,
  taskRuns: (roleId?: string) => ["tasks", "runs", roleId ?? "all"] as const,
  taskRunLogs: (runId: string) => ["tasks", "runs", runId, "logs"] as const,
  roleDailyStatus: (roleId: string, date?: string) =>
    ["tasks", "roles", roleId, "daily-status", date ?? "today"] as const,
  myFeedback: ["feedback", "mine"] as const,
  accountProfile: ["account", "profile"] as const,
  securityEvents: ["account", "security-events"] as const,
  notifications: ["account", "notifications"] as const,
  referralSummary: ["referrals", "summary"] as const,
  publicReferral: (code: string) => ["public", "referrals", code] as const,
  publicWechatContact: (slug: string) =>
    ["public", "wechat-contacts", slug] as const,
  gameResources: (roleId: string) => ["game", roleId, "resources"] as const,
  gameResourceLogs: (roleId: string) =>
    ["game", roleId, "resource-logs"] as const,
  gameCurrentLineups: (roleId: string) =>
    ["game", roleId, "lineups", "current"] as const,
  gameCloudLineups: (roleId: string) => ["game", roleId, "lineups"] as const,
  gamePushStatus: (roleId: string) => ["game", roleId, "push", "status"] as const,
  gamePushSyncedLevel: (roleId: string) =>
    ["game", roleId, "push", "synced-level"] as const,
  gameBattleReports: (roleId?: string, mode?: string) =>
    ["game", "battle-reports", roleId ?? "all", mode ?? "all"] as const,
  gameBattleReportDetail: (
    id: string,
    roleId?: string,
    mode?: string,
    date?: string,
    expectedTargetId?: string
  ) =>
    [
      "game",
      "battle-reports",
      "detail",
      id,
      roleId ?? "",
      mode ?? "",
      date ?? "",
      expectedTargetId ?? "",
    ] as const,
  gameMonthlyBattleReports: (
    roleId: string,
    mode: string,
    month: string,
    includeCsv = false
  ) =>
    [
      "game",
      "battle-reports",
      "monthly",
      roleId,
      mode,
      month,
      includeCsv ? "csv" : "json",
    ] as const,
  gameH5Features: ["game", "h5", "features"] as const,
  gameServers: (roleId: string) => ["game", roleId, "servers"] as const,
  gameOperationsList: (roleId: string) =>
    ["game", roleId, "operations"] as const,
  gameOperationReceipt: (roleId: string, requestId: string) =>
    ["game", roleId, "operations", requestId] as const,
  gameOperationOptions: (roleId: string, section: string) =>
    ["game", roleId, "operations", "options", section] as const,
  gameCampRecords: (roleId: string, kind: string, page?: number) =>
    ["game", roleId, "camp", "records", kind, page ?? 1] as const,
  gameSaltGroups: (roleId: string, date: string) =>
    ["game", roleId, "salt", "groups", date] as const,
  gamePeachLive: (roleId: string) => ["game", roleId, "peach", "live"] as const,
  gameContacts: (roleId: string, source: string, targetId?: number) =>
    ["game", roleId, "contacts", source, targetId ?? "list"] as const,
  gameArenaPreferences: (roleId: string) =>
    ["game", roleId, "arena", "preferences"] as const,
  gameArenaRecords: (roleId: string) =>
    ["game", roleId, "arena", "records"] as const,
  adminUsers: ["admin", "users"] as const,
  adminInvites: ["admin", "invites"] as const,
  adminActivationCodes: ["admin", "activation-codes"] as const,
  adminAccessPolicy: ["admin", "access-policy"] as const,
  adminFeedback: ["admin", "feedback"] as const,
  adminMaintenance: ["admin", "maintenance"] as const,
  adminWechatContacts: ["admin", "wechat-contacts"] as const,
  adminTaskLogs: (roleId?: string) =>
    ["admin", "task-logs", roleId ?? "all"] as const,
  adminSystemStatus: ["admin", "system-status"] as const,
  adminSystemSchedules: ["admin", "system-schedules"] as const,
  adminReleases: ["admin", "changelog"] as const,
  adminGameAssets: ["admin", "game-assets"] as const,
  adminGameFileCache: ["admin", "game-assets", "file-cache"] as const,
};
