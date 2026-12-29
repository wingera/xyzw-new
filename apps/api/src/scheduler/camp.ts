import { z } from "zod";
import {
  CAMP_DAILY_LIMIT,
  defaultCampStrategy,
  CAMP_ROUND_LIMIT,
  type CampPreview,
  type CampStrategyRecord,
  type RoleSettingValues,
} from "@xyzw/contracts";
import {
  automationDefinitions,
  dataVersion,
  numericId,
  table,
  type Definitions,
} from "./automation/definitions.js";
import {
  parseCampPreview,
  parseLineupSlots,
  parsePushSlots,
} from "@xyzw/protocol";
import { iso } from "../plugins/auth.js";
import { ApiError } from "../plugins/errorHandler.js";
import type { Send } from "../modules/game/actions.js";
import { shanghaiDay } from "../modules/game/reports.js";
import { dayNumber, weekStart } from "./automation/inspect.js";
import type { ReadOptions } from "./shops.js";
import { campWindow, runStrategy } from "./campStrategy.js";

const uint = z.int().nonnegative();
const progress = z.object({
  taskResetTime: uint.positive().max(253402300799),
  taskProgress: z.record(z.string(), uint),
  taskClaimedMap: z.record(z.string(), z.unknown()),
});
function excluded(
  target: { roleId: number; defeated: boolean },
  visited: ReadonlySet<number>,
) {
  if (target.defeated) return "defeated";
  if (visited.has(target.roleId)) return "duplicate";
  return null;
}

export async function previewCamp(
  roleId: string,
  reserveCount: number,
  readInfo: () => Promise<unknown>,
): Promise<CampPreview> {
  const start = Date.now();
  const weekday = campWindow(start);
  const result: CampPreview = {
    roleId,
    reserveCount,
    windowSource: "estimated",
    date: shanghaiDay(start),
    checkedAt: iso(start),
    used: null,
    remaining: null,
    plannedCount: 0,
    targets: [],
    status: "outside_window",
  };
  if (weekday === null) return result;
  const info = await readInfo();
  const now = Date.now();
  result.checkedAt = iso(now);
  if (shanghaiDay(now) !== result.date || campWindow(now) !== weekday)
    return { ...result, status: "stale" };
  const day = result.date.slice(2).replaceAll("-", "");
  let snapshot: ReturnType<typeof parseCampPreview>;
  try {
    snapshot = parseCampPreview(
      info,
      day,
      weekday,
      dayNumber(weekStart(start)),
    );
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    throw new ApiError(502, "PROTOCOL_ERROR", "营地预览数据格式异常");
  }
  const { used, stale, targets } = snapshot;
  if (stale) return { ...result, status: "stale" };
  if (used === null) return { ...result, status: "incomplete" };
  const remaining = Math.max(0, CAMP_DAILY_LIMIT - used);
  result.used = used;
  result.remaining = remaining;
  const budget = Math.max(0, remaining - reserveCount);
  const seen = new Set<number>();
  for (const target of targets ?? []) {
    let reason: CampPreview["targets"][number]["reason"] =
      excluded(target, seen) ?? "candidate";
    if (reason === "candidate" && result.plannedCount >= budget)
      reason = remaining <= result.plannedCount ? "exhausted" : "reserved";
    if (reason === "candidate" && result.plannedCount >= CAMP_ROUND_LIMIT)
      reason = "limit";
    if (reason === "candidate") {
      seen.add(target.roleId);
      result.plannedCount++;
    }
    result.targets.push({
      nodeId: target.nodeId,
      targetId: target.roleId,
      reason,
    });
  }
  if (remaining === 0) result.status = "exhausted";
  else if (budget === 0) result.status = "reserved";
  else if (!targets) result.status = "incomplete";
  else result.status = result.plannedCount ? "ready" : "no_target";
  return result;
}

async function formation(
  send: Send,
  slot: string,
  member?: { roleId: string; legionId: string },
) {
  const raw = await send("presetteam_getinfo");
  const teams = parsePushSlots(raw);
  const index = slot === "current" ? teams.active : Number(slot);
  const selected = teams.slots[index - 1];
  if (!selected?.heroCount) return;
  // A camp attack sends a lineup, never a preset switch. Some servers omit
  // unlock flags on saved inactive slots. Only read the exact requested slot
  // when the preset and the current profile independently identify its owner.
  const inactive = selected.status === "unknown";
  const heroes = inactive
    ? parseLineupSlots(raw).items.find((s) => s.teamId === index)?.heroes
    : selected.heroes;
  if (!heroes?.length || heroes.some((h) => h.position > 4)) return;
  const preset = z
    .object({
      presetTeamInfo: z.object({ roleId: numericId.optional() }),
    })
    .parse(raw).presetTeamInfo;
  const { role } = z
    .object({
      role: z.object({
        lordWeaponId: uint.default(0),
        roleId: numericId.optional(),
        legionId: z.unknown().optional(),
      }),
    })
    .parse(await send("role_getroleinfo"));
  if (
    (inactive && !preset.roleId) ||
    (preset.roleId !== undefined && preset.roleId !== role.roleId) ||
    (member &&
      (member.roleId !== role.roleId ||
        numericId.safeParse(role.legionId).data !== member.legionId))
  )
    return;
  const battleTeam = Object.fromEntries(
    heroes.map((h) => [h.position, h.heroId]),
  );
  return { battleTeam, petUId: "", lordWeaponId: role.lordWeaponId };
}
export async function runCamp(
  send: Send,
  settings: () => RoleSettingValues,
  readStrategy: () => CampStrategyRecord,
  log: (message: string) => void = () => {},
  definitions: Definitions = automationDefinitions(),
  options: ReadOptions = () => ({}),
  reservePet?: (gameRoleId: string, day: string) => boolean,
) {
  const start = Date.now(),
    initial = readStrategy();
  const date = shanghaiDay(start);
  let info = await send("club_getinfo");
  const slot = () =>
    options()["club.campFormation"] ?? settings()["club.campFormation"];
  const formationId = slot();
  const unchanged = () => readStrategy().updatedAt === initial.updatedAt;
  if (settings()["club.campAutoChallenge"] && unchanged()) {
    info = await runStrategy({
      roleId: initial.roleId,
      // Turning off custom filters must not select another day's opponent.
      strategy: initial.strategy.enabled
        ? initial.strategy
        : defaultCampStrategy(),
      info,
      start,
      send,
      log,
      reservePet,
      active: () => {
        const value = settings();
        return (
          unchanged() &&
          value["club.campAutoChallenge"] &&
          slot() === formationId
        );
      },
      formation: (member) => formation(send, formationId, member),
    });
  }
  if (settings()["club.campClaimTasks"]) {
    const version = dataVersion.safeParse(
      await send("system_getdatabundlever"),
    ).data;
    const config =
      version &&
      (await definitions(version.dataBundleVer).catch(() => undefined));
    if (!config) {
      log("缺少营地任务表，跳过领奖");
      return info;
    }
    const rows = table(
      config.ClubWarTaskConf,
      z.object({
        id: uint.positive(),
        ClubWarTaskType: uint.positive(),
        taskTeam: uint.positive(),
        completeValue: uint.positive(),
        ifAbandon: z.literal([0, 1]),
      }),
      64,
    ).filter((row) => !row.ifAbandon);
    const read = (data: unknown) =>
      z.object({ siege: progress }).parse(data).siege;
    const seen = new Set<number>();
    for (let n = 0; n < 10; n++) {
      const before = read(info);
      if (
        shanghaiDay(before.taskResetTime * 1000) !== date ||
        before.taskResetTime * 1000 > Date.now()
      )
        break;
      const groups = new Set<number>();
      const next = rows.find((row) => {
        if (
          Object.hasOwn(before.taskClaimedMap, row.id) ||
          groups.has(row.taskTeam)
        )
          return false;
        groups.add(row.taskTeam);
        return (
          (before.taskProgress[row.ClubWarTaskType] ?? 0) >= row.completeValue
        );
      });
      if (
        !next ||
        seen.has(next.id) ||
        !settings()["club.campClaimTasks"] ||
        shanghaiDay() !== date
      )
        break;
      seen.add(next.id);
      await send("club_taskclaim", { confId: next.id });
      info = await send("club_getinfo");
      const after = read(info);
      if (
        shanghaiDay() !== date ||
        after.taskResetTime !== before.taskResetTime ||
        !Object.hasOwn(after.taskClaimedMap, next.id)
      )
        throw Error("Camp task not confirmed");
    }
  }
  return info;
}
