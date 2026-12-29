import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { commands, parseBattleId, parsePushSlots } from "@xyzw/protocol";
import type { RoleSettingValues } from "@xyzw/contracts";
import type { Send } from "../modules/game/actions.js";
import { shanghaiDay } from "../modules/game/reports.js";
import { GameFailure } from "./gameFailure.js";

// A role may retain the previous dungeon and all its shop rows for months.
// Sunday/Monday and Wednesday/Thursday are separate two-day sessions.
const dreamStamp = z.object({
  role: z.object({
    dungeon: z.object({ beginTime: z.int().positive().max(253402300799) }),
  }),
});
export function currentDreamSession(
  send: Send,
  initial: unknown,
  now = Date.now(),
): Send | undefined {
  const today = shanghaiDay(now);
  const weekday = new Date(today).getUTCDay();
  if (![0, 1, 3, 4].includes(weekday)) return;
  const start =
    Date.parse(today + "T00:00:00+08:00") -
    (weekday === 1 || weekday === 4 ? 86400000 : 0);
  const begin = dreamStamp.safeParse(initial).data?.role.dungeon.beginTime;
  if (!begin || begin * 1000 < start || begin * 1000 > now) return;
  return async (command, payload) => {
    if (shanghaiDay() !== today) throw new Error("Dream day changed");
    const result = await send(command, payload);
    if (shanghaiDay() !== today) throw new Error("Dream day changed");
    if (
      command === "role_getroleinfo" &&
      dreamStamp.parse(result).role.dungeon.beginTime !== begin
    )
      throw new Error("Dream session changed");
    return result;
  };
}

const dreamProfile = z.object({
  role: z.object({
    levelId: z.int().min(4000),
    dungeon: z
      .object({ beginTime: z.int().nonnegative().max(253402300799) })
      .optional(),
  }),
});
const heroId = z.int().nonnegative();
const selectedRoster = z.object({
  role: z.object({
    dungeon: z.object({
      battleTeam: z
        .record(
          z.string().regex(/^[0-4]$/),
          z.union([
            heroId,
            z.object({ heroId }).transform((hero) => hero.heroId),
          ]),
        )
        .optional(),
    }),
  }),
});
function matchesSelection(data: unknown, team: Record<string, number>) {
  const result = selectedRoster.safeParse(data);
  if (!result.success) return false;
  const observed = result.data.role.dungeon.battleTeam;
  // Some role snapshots carry only the session stamp. An explicit roster,
  // including empty positions, must agree with every submitted position.
  if (observed === undefined) return true;
  return ["0", "1", "2", "3", "4"].every(
    (position) => (observed[position] ?? 0) === (team[position] ?? 0),
  );
}
const closedDream = new Set([
  "游戏服务拒绝请求（尚未到咸王梦境的开启时间）",
  "游戏服务拒绝请求（模块未开启）",
]);
export function dreamRequested(values: RoleSettingValues) {
  return (
    values["dungeon.dreamEnable"] &&
    (values["dungeon.dreamAutoClear"] ||
      [...dreamOptions].some((key) => values[key]))
  );
}
export async function openDreamSession(
  send: Send,
  initial: unknown,
  settings: Settings,
  reserve: () => boolean,
  log: (message: string, level?: "warn") => void,
  now = Date.now(),
): Promise<Send | undefined> {
  const existing = currentDreamSession(send, initial, now);
  if (existing) return existing;
  const today = shanghaiDay(now);
  if (![0, 1, 3, 4].includes(new Date(today).getUTCDay())) return undefined;
  const active = () => dreamRequested(settings()) && shanghaiDay() === today;
  const first = dreamProfile.safeParse(initial).data?.role;
  if (!first || (first.dungeon?.beginTime ?? 0) * 1000 > now || !active())
    return undefined;
  let battleTeam: Record<string, number>;
  try {
    const parsed = parsePushSlots(await send("presetteam_getinfo"));
    const slot = parsed.slots[parsed.active - 1];
    const base = parsed.activePositionBase;
    if (
      slot?.status !== "usable" ||
      !slot.heroes?.length ||
      base === undefined
    ) {
      log("未能确认当前阵容武将及站位，跳过梦境选将", "warn");
      return undefined;
    }
    // Validate the normalized wire payload before consuming the daily slot.
    battleTeam = commands.dungeon_selecthero.payload.parse({
      battleTeam: Object.fromEntries(
        slot.heroes.map((hero) => [hero.position - base, hero.heroId]),
      ),
    }).battleTeam;
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    log("当前阵容武将站位或编号异常，跳过梦境选将", "warn");
    return undefined;
  }
  if (!active()) return undefined;
  const latest = await send("role_getroleinfo");
  if (!active()) return undefined;
  const begin = dreamProfile.safeParse(latest).data?.role.dungeon?.beginTime;
  if (begin === undefined || begin * 1000 > Date.now()) {
    log("无法核实梦境开启时间，跳过选将", "warn");
    return undefined;
  }
  // A player may have opened the session while this job was reading presets.
  const resumed = currentDreamSession(send, latest);
  if (resumed) return resumed;
  if (first.dungeon && first.dungeon.beginTime !== begin) return undefined;
  if (!reserve()) {
    log("当日已尝试开启本期梦境，跳过重复选将");
    return undefined;
  }
  try {
    const reply = await send("dungeon_selecthero", { battleTeam });
    z.object({ success: z.literal(true).optional() }).parse(reply);
  } catch (error) {
    if (
      error instanceof GameFailure &&
      error.rejected &&
      closedDream.has(error.message)
    ) {
      log("咸王梦境当前不可开启（" + error.message + "），已跳过", "warn");
      return undefined;
    }
    throw error;
  }
  const after = await send("role_getroleinfo");
  const opened = currentDreamSession(send, after, Date.now());
  if (
    !opened ||
    shanghaiDay() !== today ||
    !matchesSelection(after, battleTeam)
  )
    throw new Error("Dream open not confirmed");
  log(
    "咸王梦境开局选将已回读确认（上阵 " +
      Object.keys(battleTeam).length +
      " 将）",
  );
  return opened;
}

const gold = "dungeon.dreamBuyGoldItems";
const order = z.object({
  warOrderActivityInfo: z.record(z.string(), z.unknown()),
});
const rewards = z.object({
  evoTower: z.object({ orderPassReward: z.record(z.string(), z.unknown()) }),
});
export async function claimTowerPass(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  confirm: () => void,
) {
  const day = shanghaiDay();
  const date = day.slice(2).replaceAll("-", "");
  const data = z
    .record(z.string(), z.unknown())
    .parse(await send("activity_get"));
  const pass = order.parse(data.activity ?? data).warOrderActivityInfo["1003"];
  if (
    !pass ||
    !z.object({ purchased: z.boolean().optional() }).parse(pass).purchased
  )
    return "未核实已购买战令";
  const read = async () =>
    rewards.parse(await send("evotower_getinfo")).evoTower.orderPassReward;
  if (Object.hasOwn(await read(), date)) return "今日已领取";
  const current = settings();
  if (
    !current["dungeon.weirdTowerEnable"] ||
    !current["dungeon.weirdTowerPass"] ||
    day !== shanghaiDay()
  )
    return "设置或日期已变化";
  if (!reserve()) return "今日已尝试";
  await send("evotower_claimorderpassdailyreward");
  if (!Object.hasOwn(await read(), date))
    throw new Error("Tower pass claim unconfirmed");
  confirm();
}
const stock = {
  1: [
    "dungeon.dream.j.stone",
    "dungeon.dream.j.iron",
    "dungeon.dream.j.woodBox",
    "dungeon.dream.j.bronzeBox",
    "dungeon.dream.j.rod",
    gold,
    gold,
  ],
  2: [
    "dungeon.dream.m.nightmare",
    "dungeon.dream.m.stone",
    "dungeon.dream.m.iron",
    "dungeon.dream.m.goldBox",
    "dungeon.dream.m.goldRod",
    "dungeon.dream.m.recruit",
    gold,
    gold,
  ],
  3: [
    "dungeon.dream.s.nightmare",
    "dungeon.dream.s.platBox",
    "dungeon.dream.s.goldRod",
    "dungeon.dream.s.recruit",
    "dungeon.dream.s.redShard",
    gold,
    gold,
    gold,
  ],
} as const satisfies Record<number, readonly (keyof RoleSettingValues)[]>;
export const dreamOptions = new Set(Object.values(stock).flat());
const shop = z.object({
  role: z.object({
    levelId: z.int().nonnegative(),
    dungeon: z
      .object({
        merchant: z.record(z.string(), z.array(z.int().min(0).max(7)).max(32)),
      })
      .optional(),
  }),
});
type Settings = () => RoleSettingValues;
export async function buyDreamItems(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
) {
  const day = shanghaiDay();
  if (![0, 1, 3, 4].includes(new Date(day).getUTCDay())) return;
  const active = () =>
    settings()["dungeon.dreamEnable"] && shanghaiDay() === day;
  if (!active() || ![...dreamOptions].some((k) => settings()[k])) return;
  const read = async () => shop.parse(await send("role_getroleinfo")).role;
  let role = await read();
  if (role.levelId < 4000 || !role.dungeon) return;
  let reserved = false;
  for (const id of [1, 2, 3] as const) {
    const initial = role.dungeon?.merchant[id] ?? [];
    for (let pos = initial.length - 1; pos >= 0; pos--) {
      const index = initial[pos]!;
      const key = stock[id][index];
      if (!key || !settings()[key]) continue;
      if (!active()) return;
      const items = role.dungeon?.merchant[id];
      if (items?.[pos] !== index) throw new Error("Merchant stock changed");
      if (!reserved) {
        if (!reserve()) return;
        reserved = true;
      }
      await send("dungeon_buymerchant", { id, index, pos });
      role = await read();
      const after = role.dungeon?.merchant[id];
      const expected = items.filter((_, i) => i !== pos);
      if (
        !after ||
        after.length !== expected.length ||
        after.some((item, i) => item !== expected[i])
      )
        throw new Error("Merchant purchase not confirmed");
    }
  }
}

const tower = z.object({
  success: z.literal(true).optional(),
  evoTower: z.object({
    towerId: z.int().nonnegative(),
    energy: z.int().nonnegative().optional(),
    rewardTowerId: z.int().nonnegative().optional(),
    taskMap: z.record(z.string(), z.unknown()).optional(),
    taskClaimMap: z.record(z.string(), z.unknown()).optional(),
  }),
});
const TOWER_DAILY_TARGETS = [
  [1, 3],
  [2, 6],
  [3, 10],
] as const;
type TowerState = z.infer<typeof tower>["evoTower"];
const dailyCounts = z.record(z.string(), z.int().nonnegative());
const dailyFlags = z.record(
  z.string(),
  z.union([z.int().nonnegative(), z.boolean()]),
);
function towerTasks(state: TowerState, day: string) {
  const key = day.slice(2).replaceAll("-", "");
  const progress = dailyCounts.safeParse(state.taskMap?.[key]).data;
  const flags = state.taskClaimMap;
  const claimed =
    flags && !Object.hasOwn(flags, key)
      ? {}
      : dailyFlags.safeParse(flags?.[key]).data;
  return { progress, claimed };
}
const TOWER_BATTLE_INTERVAL_MS = 1200;
const towerDenied = "游戏服务拒绝请求（错误码 7800008）";
const towerTeam = z.object({
  presetTeamInfo: z.object({ useTeamId: z.int().min(1).max(6) }),
});
function unchangedTower(a: TowerState, b: TowerState) {
  return (
    a.towerId === b.towerId &&
    a.energy === b.energy &&
    a.rewardTowerId === b.rewardTowerId
  );
}
export const weirdTowerSteps = {
  "dungeon.weirdTowerBox": "章节宝箱",
  "dungeon.weirdTowerClimb": "爬塔",
  "dungeon.weirdTowerPass": "战令奖励",
  "dungeon.weirdTowerClubReward": "俱乐部奖励",
  "dungeon.weirdTowerKey": "免费钥匙",
  "dungeon.weirdTowerAutoMerge": "自动合成",
  "dungeon.weirdTowerMergeReward": "合成奖励",
} as const;
export type TowerStep = keyof typeof weirdTowerSteps;
export type TowerStepRunner = (
  key: TowerStep,
  work: (confirm: () => void) => Promise<string | void>,
) => Promise<void>;

type Formation = (
  send: Send,
  slot: string,
  work: () => Promise<unknown>,
) => Promise<unknown>;
export async function weirdTower(
  send: Send,
  settings: Settings,
  formation: Formation,
  step: TowerStepRunner,
  options: { wait?: (ms: number) => Promise<void> } = {},
) {
  const wait = options.wait ?? ((ms: number) => delay(ms));
  const day = shanghaiDay();
  const active = () =>
    settings()["dungeon.weirdTowerEnable"] && shanghaiDay() === day;
  if (!active()) return;
  const read = async () => tower.parse(await send("evotower_getinfo")).evoTower;
  let refusal: string | undefined;
  let current: Awaited<ReturnType<typeof read>> | undefined;
  const observe = async () => (current ??= await read());
  const collect = () =>
    step("dungeon.weirdTowerBox", async (confirm) => {
      const state = await observe();
      let didClaim = false;
      const cleared = Math.floor(state.towerId / 10);
      const claimed = state.rewardTowerId;
      if (claimed !== undefined && claimed < cleared) {
        if (!active() || !settings()["dungeon.weirdTowerBox"])
          return "设置或日期已变化";
        await send("evotower_claimreward");
        current = await read();
        if ((current.rewardTowerId ?? 0) <= claimed)
          throw new Error("Tower reward not confirmed");
        confirm();
        didClaim = true;
      }
      for (const [taskId, target] of TOWER_DAILY_TARGETS) {
        const { progress, claimed } = towerTasks(current ?? state, day);
        if (!claimed || claimed[taskId] || (progress?.[taskId] ?? 0) < target)
          continue;
        if (!active() || !settings()["dungeon.weirdTowerBox"])
          return "设置或日期已变化";
        await send("evotower_claimtask", { taskId });
        current = await read();
        if (
          shanghaiDay() !== day ||
          !towerTasks(current, day).claimed?.[taskId]
        )
          throw new Error("Tower daily task not confirmed");
        confirm();
        didClaim = true;
      }
      if (!didClaim) {
        if (claimed === undefined) return "宝箱领取进度未知";
        return "没有可领取的章节宝箱";
      }
    });
  await collect();
  const slot = settings()["dungeon.weirdTowerFormation"];
  const canClimb = () =>
    active() &&
    settings()["dungeon.weirdTowerClimb"] &&
    settings()["dungeon.weirdTowerFormation"] === slot &&
    (current?.energy ?? 0) > 0;
  await step("dungeon.weirdTowerClimb", async (confirm) => {
    const initial = await observe();
    if (initial.energy === undefined) return "体力未知";
    if (!initial.energy) return "体力不足";
    if (!canClimb()) return "设置或日期已变化";
    let reason: string | undefined;
    await formation(send, slot, async () => {
      const battles = new Set<string>();
      for (let n = 0; n < 100 && canClimb(); n++) {
        if (n > 0) {
          await wait(TOWER_BATTLE_INTERVAL_MS);
          if (!canClimb()) {
            reason = "设置或日期变化，已停止爬塔";
            return;
          }
          const previous = current!;
          current = await read();
          if (!canClimb() || !unchangedTower(current, previous)) {
            reason = "场间体力、进度、设置或日期变化，停止爬塔";
            return;
          }
          const team = towerTeam.parse(
            await send("presetteam_getinfo"),
          ).presetTeamInfo;
          if (!canClimb() || team.useTeamId !== Number(slot)) {
            reason = "阵容、设置或日期变化，已停止爬塔";
            return;
          }
        }
        const before = current!;
        if (
          before.rewardTowerId !== undefined &&
          before.rewardTowerId < Math.floor(before.towerId / 10)
        ) {
          reason = "仍有章节宝箱未领取，未发起下一场";
          return;
        }
        let ready: unknown;
        try {
          ready = await send("evotower_readyfight");
        } catch (error) {
          // No published meaning for this code. Only isolate an explicit
          // preparation refusal after a new read confirms no battle was spent.
          if (
            !(
              error instanceof GameFailure &&
              error.rejected &&
              error.message === towerDenied
            )
          )
            throw error;
          await wait(500);
          if (!canClimb()) throw error;
          const latest = await read();
          if (!canClimb() || !unchangedTower(latest, before)) throw error;
          current = latest;
          refusal = "怪异塔备战被拒（7800008），层数和体力未变，未重发";
          reason = refusal;
          return;
        }
        const id = parseBattleId(ready);
        if (battles.has(id)) throw new Error("Repeated tower battle");
        battles.add(id);
        if (!canClimb()) return;
        await send("evotower_fight", {
          battleNum: 1,
          winNum: 1,
          isSkip: false,
          isAuto: false,
        });
        current = await read();
        if (
          current.energy === before.energy &&
          current.towerId === before.towerId
        ) {
          await wait(500);
          current = await read();
        }
        if (before.energy === undefined || current.energy !== before.energy - 1)
          throw new Error("Tower energy not confirmed");
        if (current.towerId === before.towerId) {
          reason = "挑战已结算，未通过本层";
          return;
        }
        if (current.towerId !== before.towerId + 1)
          throw new Error("Tower progress not confirmed");
        confirm();
        await collect();
      }
    });
    return reason;
  });
  await collect();
  return refusal;
}
