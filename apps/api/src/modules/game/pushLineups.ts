import { eq } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  defaultPushLineups,
  PushLineupRecordSchema,
  type PushLineups,
  type PushLineupPreview,
  type UpdatePushLineups,
  type PushLineupRecord,
} from "@xyzw/contracts";
import { parsePushSlots, parsePushStage } from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { pushLineups } from "../../db/schema/game.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";
import { ApiError } from "../../core/errors.js";
import type { Send } from "../../core/gameCommand.js";

type OwnerRole = Pick<Role, "id" | "createdAt">;
export function readPushLineups(db: Db, role: OwnerRole) {
  const row = db
    .select()
    .from(pushLineups)
    .where(eq(pushLineups.roleId, role.id))
    .get();
  return PushLineupRecordSchema.parse(
    row ?? {
      roleId: role.id,
      lineups: defaultPushLineups(),
      updatedAt: role.createdAt,
    },
  );
}
export function savePushLineups(
  db: Db,
  role: OwnerRole,
  body: UpdatePushLineups,
) {
  return db.transaction(
    () => {
      const current = readPushLineups(db, role);
      if (current.updatedAt !== body.expectedUpdatedAt)
        throw new ApiError(409, "CONFLICT", "推图卡槽已更新，请核对最新配置", [
          current,
        ]);
      const next = {
        roleId: role.id,
        lineups: body.lineups,
        updatedAt: iso(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)),
      };
      db.insert(pushLineups)
        .values(next)
        .onConflictDoUpdate({
          target: pushLineups.roleId,
          set: { lineups: next.lineups, updatedAt: next.updatedAt },
        })
        .run();
      return next;
    },
    { behavior: "immediate" },
  );
}

type Slots = ReturnType<typeof parsePushSlots>;
type Stage = ReturnType<typeof parsePushStage>;
function select(
  lineups: PushLineups,
  stage: Stage,
  teams: Slots,
  initial: number,
) {
  const main = lineups.main ?? initial;
  const specific = lineups.huatuo ?? lineups.dongzhuo ?? lineups.weiweiyu;
  const target =
    stage.level === null || (!stage.boss && specific !== null)
      ? null
      : ((stage.boss && lineups[stage.boss]) ?? main);
  const unavailable = [teams.active, main, target].some(
    (id) => id !== null && teams.slots[id - 1]?.status !== "usable",
  );
  return {
    target,
    returnTo: main,
    status:
      target === null
        ? "unknown_stage"
        : unavailable
          ? "unavailable"
          : target === teams.active
            ? "keep"
            : "switch",
  } as const;
}
export async function previewPushLineups(
  roleId: string,
  lineups: PushLineups,
  send: Send,
): Promise<PushLineupPreview> {
  const stage = parsePushStage(await send("role_getroleinfo"));
  const teams = parsePushSlots(await send("presetteam_getinfo"));
  return {
    roleId,
    checkedAt: iso(),
    lineups,
    level: stage.level,
    boss: stage.boss,
    active: teams.active,
    ...select(lineups, stage, teams, teams.active),
    slots: teams.slots.map(({ teamId, status, heroCount }) => ({
      teamId,
      status,
      heroCount,
    })),
  };
}
export class PushStopped extends Error {}
export function pushLineupSession(
  send: Send,
  read: () => PushLineupRecord,
  log: (message: string) => void,
) {
  const { lineups, updatedAt } = read();
  let initial: Slots | undefined;
  let expected: number | undefined;
  const checkVersion = () => {
    if (read().updatedAt !== updatedAt)
      throw new PushStopped("推图卡槽配置已变化，已停止，请核对当前阵容");
  };
  const inspect = async () => {
    checkVersion();
    const teams = parsePushSlots(await send("presetteam_getinfo"));
    checkVersion();
    initial ??= teams;
    expected ??= teams.active;
    const slot = teams.slots[teams.active - 1];
    if (
      teams.active !== expected ||
      slot?.status !== "usable" ||
      !isDeepStrictEqual(slot.heroes, initial.slots[teams.active - 1]?.heroes)
    )
      throw new PushStopped("当前卡槽或阵容不一致，已停止推图");
    return teams;
  };
  const verifySlot = (teams: Slots, to: number) => {
    const slot = teams.slots[to - 1];
    if (
      slot?.status !== "usable" ||
      !isDeepStrictEqual(slot.heroes, initial?.slots[to - 1]?.heroes)
    )
      throw new PushStopped("目标卡槽不可用或阵容已变化，已停止推图");
  };
  const switchTo = async (teams: Slots, to: number) => {
    verifySlot(teams, to);
    if (teams.active === to) return false;
    checkVersion();
    log(`准备从卡槽 ${teams.active} 切换至卡槽 ${to}`);
    await send("presetteam_saveteam", { teamId: to });
    expected = to;
    await inspect();
    log(`已确认卡槽 ${to} 及阵容`);
    return true;
  };
  return {
    enabled: lineups.enabled,
    checkVersion,
    async prepare(calc: unknown) {
      const stage = parsePushStage(calc);
      const teams = await inspect();
      const plan = select(
        lineups,
        stage,
        teams,
        initial?.active ?? teams.active,
      );
      if (plan.target === null)
        throw new PushStopped("无法核实当前关卡或对手，未执行挑战");
      if (plan.status === "unavailable")
        throw new PushStopped("当前、目标或主线卡槽不可用，未执行挑战");
      log(
        `第 ${stage.level} 关${stage.name ? " · " + stage.name : ""}，目标卡槽 ${plan.target}`,
      );
      verifySlot(teams, plan.returnTo);
      const changed = await switchTo(teams, plan.target);
      return {
        changed,
        verify: async () => {
          const current = parsePushStage(await send("role_getroleinfo"));
          if (
            current.level !== stage.level ||
            (current.hasOpponent &&
              stage.name !== null &&
              current.name !== stage.name)
          )
            throw new PushStopped("等待期间关卡或对手变化，已停止推图");
          verifySlot(await inspect(), plan.returnTo);
        },
        verifyStage: (data: unknown) => {
          if (!isDeepStrictEqual(stage, parsePushStage(data)))
            throw new PushStopped("切阵后关卡或对手变化，已停止推图");
        },
        restore: async () =>
          plan.target !== plan.returnTo &&
          (await switchTo(await inspect(), plan.returnTo)),
      };
    },
  };
}
