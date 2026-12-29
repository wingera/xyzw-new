import { z } from "zod";
import { dayNumber, weekStart } from "./automation/inspect.js";
import { numericId } from "./automation/definitions.js";
import { isDeepStrictEqual } from "node:util";
import {
  CAMP_DAILY_LIMIT,
  CAMP_ROUND_LIMIT,
  type CampStrategy,
  type CampStrategyPreview,
} from "@xyzw/contracts";
import {
  parseCampAttacks,
  parseCampRoster,
  parseCampTeam,
  parseCampParticipant,
} from "@xyzw/protocol";
import { shanghaiDay } from "../modules/game/reports.js";
import { iso } from "../plugins/auth.js";
import type { Send } from "../modules/game/actions.js";

type Target = CampStrategyPreview["targets"][number];
type Row = NonNullable<ReturnType<typeof parseCampRoster>["targets"]>[number];
type Team = ReturnType<typeof parseCampTeam>;
type ReadTeam = (id: number) => Promise<unknown>;
// Reference UI estimates. Never use a missing tier or unknown node as a zero score.
const campfire = [
  [2, 3, 4, 1, 2, 3, 1, 2, 3],
  [2, 3, 4, 1, 2, 3, 1, 2, 3],
  [3, 4, 5, 2, 3, 4, 1, 2, 3],
  [4, 5, 6, 3, 4, 5, 2, 3, 4],
  [6, 7, 8, 5, 6, 7, 4, 5, 6],
  [9, 10, 10, 8, 9, 10, 8, 9, 10],
  [9, 10, 10, 8, 9, 10, 8, 9, 10],
];
export function campWindow(now = Date.now()) {
  const local = new Date(now + 8 * 3600000);
  const day = local.getUTCDay(),
    hour = local.getUTCHours();
  return day >= 2 && day <= 4 && hour >= 10 && hour < 22 ? day : null;
}
function classify(
  row: Row,
  dan: number | null,
  strategy: CampStrategy,
): Target {
  const { nodeId, roleId, challengeCnt, failCnt, defeated } = row;
  const wins =
    challengeCnt === null || failCnt === null ? null : challengeCnt - failCnt;
  const slot = ((nodeId - 1) % 10) + 1;
  const lane =
    (["top", "middle", "bottom"] as const)[Math.floor((nodeId - 1) / 10)] ??
    null;
  const rank = !lane
    ? null
    : slot === 3
      ? "commander"
      : [2, 4, 8].includes(slot)
        ? "general"
        : "vanguard";
  const difficulty =
    defeated || wins === null
      ? null
      : wins >= 4
        ? "inferno"
        : wins === 3
          ? "hard"
          : "easy";
  const score =
    dan && rank && wins !== null && !defeated
      ? (campfire[dan - 1]?.[
          { commander: 0, general: 3, vanguard: 6 }[rank] +
            (wins >= 4 ? 2 : wins >= 3 ? 1 : 0)
        ] ?? null)
      : null;
  let reason: Target["reason"] = "candidate";
  if (defeated) reason = "defeated";
  else if (!lane || !rank) reason = "unknown";
  else if (!strategy.lanes.includes(lane)) reason = "lane";
  else if (!strategy.ranks.includes(rank)) reason = "rank";
  else if (!difficulty) reason = "unknown";
  else if (!strategy.difficulties.includes(difficulty)) reason = "difficulty";
  else if (strategy.order === "highest_campfire" && score === null)
    reason = "unknown";
  return {
    nodeId,
    targetId: roleId,
    reason,
    difficulty,
    rank,
    lane,
    wins,
    estimatedCampfire: score,
    teamPower: null,
  };
}
function compare(a: Target, b: Target, order: CampStrategy["order"]) {
  if (a.reason !== "candidate" || b.reason !== "candidate")
    return (
      Number(b.reason === "candidate") - Number(a.reason === "candidate") ||
      a.nodeId - b.nodeId
    );
  if (
    order === "lowest_power" &&
    a.teamPower !== null &&
    b.teamPower !== null
  ) {
    const diff = BigInt(a.teamPower) - BigInt(b.teamPower);
    if (diff) return diff < 0n ? -1 : 1;
  }
  if (
    order === "highest_campfire" &&
    a.estimatedCampfire !== b.estimatedCampfire
  )
    return (b.estimatedCampfire ?? 0) - (a.estimatedCampfire ?? 0);
  if (order === "closest_break" && a.wins !== b.wins)
    return (b.wins ?? 0) - (a.wins ?? 0);
  return a.nodeId - b.nodeId;
}
function empty(
  roleId: string,
  strategy: CampStrategy,
  now: number,
): CampStrategyPreview {
  return {
    roleId,
    strategy,
    date: shanghaiDay(now),
    checkedAt: iso(now),
    windowSource: "estimated",
    status: "outside_window",
    reserveCount: strategy.reserveCount,
    used: null,
    remaining: null,
    plannedCount: 0,
    targets: [],
  };
}
function current(date: string) {
  return shanghaiDay() === date && campWindow() !== null;
}
function campPhase(date: string) {
  return dayNumber(weekStart(Date.parse(date + "T00:00:00+08:00")));
}
function needsTeam(s: CampStrategy) {
  return s.targetLineups.length > 0 || s.order === "lowest_power";
}
function matches(s: CampStrategy, team: NonNullable<Team>) {
  return (
    !s.targetLineups.length ||
    s.targetLineups.some((group) =>
      group.every((id) => team.heroes.includes(id)),
    )
  );
}

// Shared by the read-only route and the opt-in scheduler. Only the latter can send writes.
async function plan(
  result: CampStrategyPreview,
  info: unknown,
  readTeam: ReadTeam,
) {
  const { strategy: s, date } = result;
  const roster = parseCampRoster(
    info,
    date.slice(2).replaceAll("-", ""),
    new Date(date).getUTCDay(),
    campPhase(date),
  );
  const teams = new Map<number, Team>();
  const stale = () => {
    Object.assign(
      result,
      empty(result.roleId, s, Date.parse(result.checkedAt)),
      { date, checkedAt: iso(), status: "stale" },
    );
  };
  if (roster.stale || !current(date)) {
    stale();
    return;
  }
  const { used, targets, dan } = roster;
  result.checkedAt = iso();
  result.status = "incomplete";
  if (used === null) return;
  result.used = used;
  result.remaining = Math.max(0, CAMP_DAILY_LIMIT - used);
  const budget = Math.max(0, result.remaining - s.reserveCount);
  if (!budget) result.status = result.remaining ? "reserved" : "exhausted";
  if (!targets) return;
  const rows = targets.map((row) => classify(row, dan, s));
  if (budget && !rows.some((row) => row.reason === "unknown") && needsTeam(s)) {
    for (const row of rows) {
      if (row.reason !== "candidate") continue;
      if (!current(date)) {
        stale();
        return;
      }
      const id = row.targetId;
      if (!teams.has(id)) teams.set(id, parseCampTeam(await readTeam(id), id));
      const team = teams.get(id);
      row.teamPower = team?.teamPower ?? null;
      if (!team) row.reason = "unknown";
      else if (!matches(s, team)) row.reason = "lineup";
      else if (s.order === "lowest_power" && team.teamPower === null)
        row.reason = "unknown";
    }
  }
  if (!current(date)) {
    stale();
    return;
  }
  result.checkedAt = iso();
  result.targets = rows.sort((a, b) => compare(a, b, s.order));
  const unknown = rows.some((row) => row.reason === "unknown");
  const seen = new Set<number>();
  for (const row of rows) {
    if (row.reason !== "candidate") continue;
    if (!budget) row.reason = result.remaining ? "reserved" : "exhausted";
    else if (unknown) row.reason = "unknown";
    else if (seen.has(row.targetId)) row.reason = "duplicate";
    else if (seen.size >= budget)
      row.reason = seen.size >= result.remaining ? "exhausted" : "reserved";
    else if (seen.size >= CAMP_ROUND_LIMIT) row.reason = "limit";
    else seen.add(row.targetId);
  }
  if (!budget || unknown) return;
  result.plannedCount = seen.size;
  result.status = seen.size ? "ready" : "no_target";
  if (s.petFallback) {
    const actor = petParticipant(info, date);
    result.petFallbackEligible =
      !!actor &&
      result.status === "no_target" &&
      actor.aSuccessCnt < 3 &&
      actor.buyCnt === 0 &&
      actor.attackCnt + s.reserveCount < CAMP_DAILY_LIMIT;
  }
  return { roster, teams };
}
function petParticipant(info: unknown, date: string) {
  return parseCampParticipant(
    info,
    date.slice(2).replaceAll("-", ""),
    campPhase(date),
  );
}
export async function previewStrategy(
  roleId: string,
  strategy: CampStrategy,
  read: <T>(fn: (info: unknown, team: ReadTeam) => Promise<T>) => Promise<T>,
) {
  const start = Date.now();
  const result = empty(roleId, strategy, start);
  if (campWindow(start) !== null)
    await read((info, team) => plan(result, info, team));
  return result;
}

type Formation = {
  battleTeam: Record<string, number>;
  petUId: string;
  lordWeaponId: number;
};
export async function runStrategy(options: {
  roleId: string;
  strategy: CampStrategy;
  info: unknown;
  start: number;
  send: Send;
  active: () => boolean;
  formation: (member?: {
    roleId: string;
    legionId: string;
  }) => Promise<Formation | undefined>;
  reservePet?: (gameRoleId: string, day: string) => boolean;
  log: (message: string) => void;
}) {
  const { roleId, strategy, start, send, active, formation, log } = options;
  let info = options.info;
  const result = empty(roleId, strategy, start);
  const date = result.date,
    weekday = campWindow(start);
  if (weekday === null || !current(date)) {
    log("营地策略跳过：预计时段外或已跨日");
    return info;
  }
  const readTeam = (targetId: number) =>
    send("club_gettargetteam", { targetId });
  const planned = await plan(result, info, readTeam);
  if (
    planned &&
    result.petFallbackEligible &&
    options.reservePet &&
    active() &&
    current(date)
  ) {
    const original = petParticipant(info, date);
    if (!original) return info;
    const team = await formation();
    if (!team) {
      log("营地阵容未核实，跳过宠物空投");
      return info;
    }
    const { role } = z
      .object({ role: z.object({ roleId: numericId, legionId: numericId }) })
      .parse(await send("role_getroleinfo"));
    if (
      role.roleId !== original.roleId ||
      role.legionId !== original.legionId ||
      !active() ||
      !current(date)
    )
      return info;
    const fresh = await send("club_getinfo");
    const second = empty(roleId, strategy, Date.now());
    const selection = await plan(second, fresh, readTeam);
    if (
      !isDeepStrictEqual(team, await formation()) ||
      !selection ||
      !second.petFallbackEligible ||
      !isDeepStrictEqual(selection.roster, planned.roster) ||
      !isDeepStrictEqual(petParticipant(fresh, date), original) ||
      !active() ||
      !current(date) ||
      !options.reservePet(original.roleId, date.replaceAll("-", "/"))
    ) {
      log("营地目标、余量或配置变化，或今日已尝试，跳过宠物空投");
      return fresh;
    }
    await send("club_attackmonster", { useItem: false, teamSetParams: team });
    const refreshed = await send("club_getinfo");
    const after = petParticipant(refreshed, date);
    if (
      !current(date) ||
      !after ||
      after.roleId !== original.roleId ||
      after.legionId !== original.legionId ||
      after.attackCnt !== original.attackCnt + 1 ||
      after.buyCnt !== original.buyCnt ||
      after.aSuccessCnt < original.aSuccessCnt ||
      after.aSuccessCnt > original.aSuccessCnt + 1
    ) {
      log("宠物空投挑战后未确认当日次数，已停止且不会自动重发");
      throw Error("Unconfirmed camp fallback");
    }
    log("营地无符合条件的对手，已确认一次宠物空投挑战");
    return refreshed;
  }
  if (!planned || result.status !== "ready") {
    const reason = {
      incomplete: "资料不完整",
      stale: "资料已过期，未核实本周对阵或当天挑战次数",
      outside_window: "预计时段外",
      reserved: "已保留全部余量",
      exhausted: "当日次数已用完",
      no_target: "没有符合条件的目标",
      ready: "计划不可用",
    };
    log("营地策略跳过：" + reason[result.status]);
    return info;
  }
  const day = date.slice(2).replaceAll("-", ""),
    phase = campPhase(date);
  const stop = () => {
    log("营地策略停止：候选、余量、时间或配置已变化");
    return info;
  };
  let expected = planned.roster.used;
  if (!active() || !current(date)) return stop();
  const first = planned.roster.first;
  function sameParticipant(snapshot: unknown, used: number) {
    if (!first) return true;
    const member = parseCampParticipant(snapshot, day, phase);
    return (
      member?.roleId === first.roleId &&
      member.legionId === first.legionId &&
      member.attackCnt === used &&
      member.buyCnt === 0
    );
  }
  if (first) {
    const records = await send("club_getattackrecord");
    if (
      !z.object({ success: z.literal(true).optional() }).safeParse(records)
        .success ||
      parseCampAttacks(records).some(
        (r) => shanghaiDay(Date.parse(r.foughtAt)) >= date,
      )
    ) {
      log("营地当天次数缺失且进攻记录无法确认首战，已跳过挑战");
      return info;
    }
    if (!active() || !current(date)) return stop();
  }
  const team = await formation(first);
  if (!team) {
    log("营地指定阵容或角色身份未核实，已跳过挑战");
    return info;
  }
  for (const target of result.targets.filter(
    (row) => row.reason === "candidate",
  )) {
    if (!active() || !current(date)) return stop();
    const original = planned.roster.targets.find(
      (row) => row.nodeId === target.nodeId,
    );
    const checked = parseCampTeam(
      await readTeam(target.targetId),
      target.targetId,
    );
    if (
      !checked ||
      (needsTeam(strategy) &&
        !isDeepStrictEqual(checked, planned.teams.get(target.targetId))) ||
      !active() ||
      !current(date)
    )
      return stop();
    info = await send("club_getinfo");
    const fresh = parseCampRoster(info, day, weekday, phase);
    const row = fresh.targets?.find((r) => r.nodeId === target.nodeId);
    if (
      !row ||
      !isDeepStrictEqual(row, original) ||
      (expected === 0
        ? !isDeepStrictEqual(fresh.first, first)
        : !sameParticipant(info, expected)) ||
      !isDeepStrictEqual(team, await formation(first)) ||
      fresh.stale ||
      fresh.used !== expected ||
      fresh.used + strategy.reserveCount >= CAMP_DAILY_LIMIT ||
      row.challengeCnt === null ||
      row.failCnt === null ||
      classify(row, fresh.dan, strategy).reason !== "candidate" ||
      fresh.dan !== planned.roster.dan ||
      !active() ||
      !current(date)
    )
      return stop();
    await send("club_attack", {
      nodeId: row.nodeId,
      targetId: row.roleId,
      targetIsMirror: row.mirror ?? false,
      useDiamond: 0,
      challengeCnt: row.challengeCnt,
      failCnt: row.failCnt,
      useItem: false,
      teamSetParams: team,
    });
    info = await send("club_getinfo");
    const after = parseCampRoster(info, day, weekday, phase);
    const updated = after.targets?.find((entry) => entry.nodeId === row.nodeId);
    if (
      after.stale ||
      !sameParticipant(info, expected + 1) ||
      !current(date) ||
      after.used !== expected + 1 ||
      !updated ||
      updated.roleId !== row.roleId ||
      updated.mirror !== row.mirror ||
      updated.challengeCnt !== row.challengeCnt + 1 ||
      (updated.failCnt !== row.failCnt && updated.failCnt !== row.failCnt + 1)
    ) {
      log("营地挑战后无法核对本方次数或所选节点结果，已停止且不会重试");
      throw new Error("Unconfirmed camp progress");
    }
    const result = updated.failCnt === row.failCnt ? "胜利" : "失败";
    log(`营地节点 ${row.nodeId} 目标 ${row.roleId} 已确认${result}`);
    expected = after.used;
  }
  return info;
}
