import { SnowHoliday } from "@/features/game/snow/SnowHoliday";
import { Dialog } from "@/components/ui/Dialog";
import {
  BattleAndClubRouter,
  type BattleActionId,
} from "./BattleAndClubRouter";
import {
  CloudLineupContent,
  MonthlyTaskContent,
  PushStageContent,
  ResourceConsumeContent,
  RoleLogsContent,
  SwitchServerContent,
} from "./CoreQuickActionsContent";
import { H5LaunchModalContent } from "./H5LaunchModalContent";
import { ArenaQuickContent } from "./arena/ArenaQuickContent";
import type { RoleSummary } from "@xyzw/contracts";

export type RoleQuickActionId =
  | "h5"
  | "lineup"
  | "push"
  | "monthly"
  | "arena"
  | "snow"
  | "resource-use"
  | "switch-server"
  | "logs"
  | BattleActionId;

const ACTION_META: Record<
  RoleQuickActionId,
  { title: string; subtitle: string; maxWidth: string }
> = {
  h5: {
    title: "H5游戏",
    subtitle: "勾选 H5 脚本后直接启动",
    maxWidth: "sm:max-w-[560px]",
  },
  lineup: {
    title: "云端阵容",
    subtitle: "卡槽快照",
    maxWidth: "sm:max-w-[760px]",
  },
  push: {
    title: "推图",
    subtitle: "主线推进",
    maxWidth: "sm:max-w-[740px]",
  },
  monthly: {
    title: "月度任务",
    subtitle: "钓鱼 320 / 竞技场 240",
    maxWidth: "sm:max-w-[620px]",
  },
  arena: {
    title: "竞技场",
    subtitle: "榜单 / 策略选敌 / 对战记录",
    maxWidth: "sm:max-w-[840px]",
  },
  "club-pvp": {
    title: "切磋",
    subtitle: "切磋 / 榜单 / 好友 / 俱乐部",
    maxWidth: "sm:max-w-[780px]",
  },
  "salt-report": {
    title: "盐场战报",
    subtitle: "单场战报与月报",
    maxWidth: "sm:max-w-[820px]",
  },
  camp: {
    title: "营地挑战",
    subtitle: "全员战况 / 预览 / 策略",
    maxWidth: "sm:max-w-[760px]",
  },
  peach: {
    title: "蟠桃园",
    subtitle: "蟠桃战报与月报",
    maxWidth: "sm:max-w-[820px]",
  },
  "weird-tower": {
    title: "怪异塔",
    subtitle: "塔层与俱乐部推进",
    maxWidth: "sm:max-w-[740px]",
  },
  apex: {
    title: "逐鹿盐山",
    subtitle: "阶段竞猜与战报",
    maxWidth: "sm:max-w-[740px]",
  },
  snow: {
    title: "雪场假日",
    subtitle: "悬赏任务与活动道具",
    maxWidth: "sm:max-w-[780px]",
  },
  "resource-use": {
    title: "资源消耗",
    subtitle: "宝箱 / 钓鱼 / 招募 / 竞技场",
    maxWidth: "sm:max-w-[680px]",
  },
  "switch-server": {
    title: "切换区服",
    subtitle: "同账号多区服切换",
    maxWidth: "sm:max-w-[560px]",
  },
  logs: {
    title: "执行日志",
    subtitle: "任务状态与执行记录",
    maxWidth: "sm:max-w-[740px]",
  },
};

export interface RoleQuickActionModalProps {
  role: RoleSummary | null;
  actionId: RoleQuickActionId | null;
  onClose: () => void;
}

export function RoleQuickActionModal({
  role,
  actionId,
  onClose,
}: RoleQuickActionModalProps) {
  if (!role || !actionId) return null;
  const meta = ACTION_META[actionId];

  return (
    <Dialog
      open={Boolean(role && actionId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`${meta.title} · ${role.name}`}
      description={`${role.server} · ${meta.subtitle}`}
      maxWidthClassName={meta.maxWidth}
    >
      {actionId === "h5" && <H5LaunchModalContent key={role.id} role={role} onClose={onClose} />}
      {actionId === "lineup" && <CloudLineupContent key={role.id} role={role} onClose={onClose} />}
      {actionId === "push" && <PushStageContent key={role.id} role={role} onClose={onClose} />}
      {actionId === "monthly" && (
        <MonthlyTaskContent key={role.id} role={role} onClose={onClose} />
      )}
      {actionId === "arena" && (
        <ArenaQuickContent key={role.id} role={role} onClose={onClose} />
      )}
      {actionId === "snow" && <SnowHoliday key={role.id} role={role} onClose={onClose} />}
      {actionId === "resource-use" && (
        <ResourceConsumeContent key={role.id} role={role} onClose={onClose} />
      )}
      {actionId === "switch-server" && (
        <SwitchServerContent key={role.id} role={role} onClose={onClose} />
      )}
      {actionId === "logs" && (
        <RoleLogsContent key={role.id} role={role} onClose={onClose} />
      )}
      {(actionId === "club-pvp" ||
        actionId === "salt-report" ||
        actionId === "camp" ||
        actionId === "peach" ||
        actionId === "weird-tower" ||
        actionId === "apex") && (
        <BattleAndClubRouter actionId={actionId} role={role} onClose={onClose} />
      )}
    </Dialog>
  );
}
