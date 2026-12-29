import { z } from "zod";
import type { RoleSettingValues } from "@xyzw/contracts";
import type { Db } from "../db/client.js";
import { gameDate, type Send } from "../modules/game/actions.js";
import { defaultPaceWait, type PaceWait } from "../modules/game/battles.js";
import { shanghaiDay } from "../modules/game/reports.js";
import {
  dataVersion,
  type Definitions,
  type Rules,
} from "./automation/definitions.js";
import { attempted, reserveOnce } from "./automation/reservation.js";
import { weekStart } from "./automation/inspect.js";
import { GameFailure } from "./gameFailure.js";

export const DAILY_CLAIM_PACE_MS = 350;

export const DAILY_PROGRESS_KEYS = new Set<keyof RoleSettingValues>([
  "daily.loginOnce",
  "daily.shareOnce",
  "daily.friendGold",
  "daily.recruitEnable",
  "daily.claimHangup",
  "daily.claimHangup5",
  "daily.goldTouch",
  "daily.openBoxes3",
  "daily.blackMarket",
  "daily.arena",
  "daily.collectAnyJar",
]);

export function isDailyProgressKey(key: string): boolean {
  return DAILY_PROGRESS_KEYS.has(key as keyof RoleSettingValues);
}

export function hasDailyProgressSwitch(values: RoleSettingValues): boolean {
  for (const key of DAILY_PROGRESS_KEYS) {
    if (values[key] === true) return true;
  }
  return false;
}

const taskIdSchema = z.int().min(1).max(1000);
const positiveValue = z.int().min(1).max(100000);
const taskRow = z.object({
  id: taskIdSchema,
  completeCondition: positiveValue.max(99999),
  completeValue: positiveValue,
});
const limitRow = z.object({
  id: taskIdSchema,
  limit: positiveValue,
});

function parseTable<T extends { id: number }>(
  source: unknown,
  rowSchema: z.ZodType<T>,
  max: number,
): T[] {
  const list = z.array(rowSchema).min(1).max(max);
  const rows = z
    .union([
      list,
      z
        .record(z.string().regex(/^[1-9]\d{0,5}$/), rowSchema)
        .refine((map) =>
          Object.entries(map).every(([key, row]) => String(row.id) === key),
        )
        .transform(Object.values)
        .pipe(list),
    ])
    .parse(source);
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("Duplicate daily reward config ID");
  return rows;
}

export interface DailyRewardConfig {
  readonly tasks: readonly z.infer<typeof taskRow>[];
  readonly dailyRewards: readonly z.infer<typeof limitRow>[];
  readonly weeklyRewards: readonly z.infer<typeof limitRow>[];
}

export function parseDailyRewardConfig(rules: Rules): DailyRewardConfig {
  const tasks = parseTable(rules.DailyTaskConf, taskRow, 256);
  if (new Set(tasks.map((row) => row.completeCondition)).size !== tasks.length)
    throw new Error("Ambiguous daily task condition");
  const dailyRewards = parseTable(rules.DayLimitConf, limitRow, 64);
  const weeklyRewards = parseTable(rules.WeekLimitConf, limitRow, 64);
  return {
    tasks: [...tasks].sort((a, b) => a.id - b.id),
    dailyRewards: [...dailyRewards].sort(
      (a, b) => a.limit - b.limit || a.id - b.id,
    ),
    weeklyRewards: [...weeklyRewards].sort(
      (a, b) => a.limit - b.limit || a.id - b.id,
    ),
  };
}

// Missing or malformed flags disable that reward track. An explicitly
// empty map is the only empty state that can authorize its first reward.
const rewardFlags = z
  .record(z.string().regex(/^[1-9]\d{0,3}$/), z.boolean())
  .refine((v) => Object.keys(v).length <= 64)
  .nullish()
  .catch(null);
const claimReceipt = z.object({ success: z.literal(true).optional() });

const dailyTaskSnapshot = z.object({
  role: z.object({
    dailyTask: z.object({
      dailyTime: z.int().positive().max(253402300799),
      complete: z
        .record(z.string().regex(/^[1-9]\d{0,4}$/), z.int().min(-1))
        .refine((v) => Object.keys(v).length <= 256),
      dailyPoint: z.int().nonnegative().optional(),
      dailyReward: rewardFlags,
      weekPoint: z.int().nonnegative().optional(),
      weekTime: z
        .int()
        .positive()
        .max(253402300799)
        .optional()
        .catch(undefined),
      weekReward: rewardFlags,
    }),
  }),
});
type DailyTaskState = z.infer<typeof dailyTaskSnapshot>["role"]["dailyTask"];

function isCurrentShanghaiWeek(weekTime: number | undefined, now = Date.now()) {
  return (
    weekTime !== undefined &&
    weekTime * 1000 >= weekStart(now) &&
    weekTime * 1000 <= now
  );
}

function hasPotentialClaim(state: DailyTaskState): boolean {
  return (
    Object.values(state.complete).some((value) => value > 0) ||
    (state.dailyPoint ?? 0) > 0 ||
    (state.weekPoint ?? 0) > 0
  );
}

const benignPointRejections = new Set(
  [
    "已经领取过这个任务",
    "任务未达成完成条件",
    "今天已经领取过奖励了",
    "没有可领取的奖励",
  ].map((text) => "游戏服务拒绝请求（" + text + "）"),
);
const benignChestRejections = new Set(
  [
    "已经领取过这个任务",
    "任务未达成完成条件",
    "今天已经领取过奖励了",
    "今日已领取免费奖励",
    "本周限购奖励已领取",
    "没有可领取的奖励",
  ].map((text) => "游戏服务拒绝请求（" + text + "）"),
);

function isBenignRejection(
  error: unknown,
  allowed: ReadonlySet<string>,
): error is GameFailure {
  return (
    error instanceof GameFailure && error.rejected && allowed.has(error.message)
  );
}

export interface DailyRewardsClaimResult {
  readonly pointsClaimed: number;
  readonly dailyRewardsClaimed: number;
  readonly weeklyRewardsClaimed: number;
}

export async function claimDailyTaskRewards(options: {
  db: Db;
  roleId: string;
  day: string;
  stamp: number;
  initialRaw: unknown;
  hasDailyProgressWrite: boolean;
  active: () => boolean;
  send: Send;
  definitions: Definitions;
  log: (message: string, level?: "warn") => void;
  wait?: PaceWait;
}): Promise<DailyRewardsClaimResult> {
  const {
    db,
    roleId,
    day,
    stamp,
    initialRaw,
    hasDailyProgressWrite,
    active,
    send,
    definitions,
    log,
    wait = defaultPaceWait,
  } = options;
  const empty: DailyRewardsClaimResult = {
    pointsClaimed: 0,
    dailyRewardsClaimed: 0,
    weeklyRewardsClaimed: 0,
  };
  if (!active() || gameDate() !== day) return empty;

  const parseState = (raw: unknown): DailyTaskState => {
    const task = dailyTaskSnapshot.parse(raw).role.dailyTask;
    if (
      task.dailyTime !== stamp ||
      task.dailyTime * 1000 > Date.now() ||
      shanghaiDay(task.dailyTime * 1000) !== shanghaiDay()
    )
      throw new Error("Daily task day changed");
    return task;
  };
  const readFresh = async (): Promise<DailyTaskState> => {
    if (gameDate() !== day) throw new Error("Daily task day changed");
    return parseState(await send("role_getroleinfo"));
  };

  let state: DailyTaskState;
  if (hasDailyProgressWrite) {
    state = await readFresh();
  } else {
    const parsed = dailyTaskSnapshot.safeParse(initialRaw);
    if (
      !parsed.success ||
      parsed.data.role.dailyTask.dailyTime !== stamp ||
      stamp * 1000 > Date.now() ||
      shanghaiDay(parsed.data.role.dailyTask.dailyTime * 1000) !== shanghaiDay()
    )
      return empty;
    state = parsed.data.role.dailyTask;
  }

  if (!hasPotentialClaim(state)) return empty;

  const ver = dataVersion.safeParse(await send("system_getdatabundlever")).data
    ?.dataBundleVer;
  if (!ver) {
    log("缺少配置版本，跳过日常任务自动领奖", "warn");
    return empty;
  }
  let config: DailyRewardConfig;
  try {
    const rules = await definitions(ver);
    if (rules.COMMIT_ID !== ver) throw new Error("Rules version mismatch");
    config = parseDailyRewardConfig(rules);
  } catch {
    log("日常任务领奖配置不可用，跳过自动收尾领奖", "warn");
    return empty;
  }

  let shouldPace = false;
  let pointsClaimed = 0;
  let dailyRewardsClaimed = 0;
  let weeklyRewardsClaimed = 0;
  const enabled = () => active() && gameDate() === day;
  // Loading the configuration and pacing both yield. Re-read eligibility
  // before the atomic reservation, never reusing an earlier reward map.
  async function prepare(
    key: string,
    period: "day" | "week",
    eligible: (snapshot: DailyTaskState) => boolean,
  ) {
    if (
      !enabled() ||
      !eligible(state) ||
      attempted(db, roleId, key, day, period)
    )
      return false;
    if (shouldPace) {
      await wait(DAILY_CLAIM_PACE_MS);
      shouldPace = false;
    }
    if (!enabled()) return false;
    state = await readFresh();
    return enabled() && eligible(state);
  }
  function reserve(key: string, period: "day" | "week") {
    if (!enabled() || !reserveOnce(db, roleId, key, day, period)) return false;
    shouldPace = true;
    return true;
  }

  for (const task of config.tasks) {
    if (!enabled()) break;
    const condition = String(task.completeCondition);
    const eligible = (s: DailyTaskState) =>
      (s.complete[condition] ?? 0) >= task.completeValue;
    const key = "daily.claimPoint." + task.id;
    if (!(await prepare(key, "day", eligible)) || !reserve(key, "day"))
      continue;
    try {
      claimReceipt.parse(
        await send("task_claimdailypoint", { taskId: task.id }),
      );
    } catch (error) {
      if (!isBenignRejection(error, benignPointRejections)) throw error;
      log(
        "领取日常任务积分 #" + task.id + " 已跳过 · " + error.message,
        "warn",
      );
      state = await readFresh();
      continue;
    }
    state = await readFresh();
    if (state.complete[condition] !== -1)
      throw new Error("Daily task point claim not confirmed");
    pointsClaimed++;
  }

  for (const period of ["day", "week"] as const) {
    if (!enabled()) break;
    const weekly = period === "week";
    const rows = weekly ? config.weeklyRewards : config.dailyRewards;
    const ids = new Set(rows.map((row) => String(row.id)));
    const title = weekly ? "周常" : "日常";
    const weekTime = state.weekTime;
    const prefix = weekly
      ? "daily.claimWeekReward."
      : "daily.claimDailyReward.";
    const command = weekly ? "task_claimweekreward" : "task_claimdailyreward";
    const points = (s: DailyTaskState) => (weekly ? s.weekPoint : s.dailyPoint);
    const flags = (s: DailyTaskState) => {
      const map = weekly ? s.weekReward : s.dailyReward;
      return map && Object.keys(map).every((id) => ids.has(id)) ? map : null;
    };
    const validPeriod = (s: DailyTaskState) =>
      !weekly || (s.weekTime === weekTime && isCurrentShanghaiWeek(s.weekTime));

    for (const reward of rows) {
      if (
        !enabled() ||
        (points(state) ?? 0) <= 0 ||
        !validPeriod(state) ||
        !flags(state)
      )
        break;
      const id = String(reward.id);
      const eligible = (s: DailyTaskState) => {
        const map = flags(s);
        return (
          validPeriod(s) &&
          (points(s) ?? 0) >= reward.limit &&
          map !== null &&
          map[id] !== true
        );
      };
      const key = prefix + id;
      if (!(await prepare(key, period, eligible)) || !reserve(key, period))
        continue;
      try {
        claimReceipt.parse(await send(command, { rewardId: reward.id }));
      } catch (error) {
        if (!isBenignRejection(error, benignChestRejections)) throw error;
        log(
          "领取" + title + "活跃度奖励 #" + id + " 已跳过 · " + error.message,
          "warn",
        );
        state = await readFresh();
        continue;
      }
      state = await readFresh();
      if (!validPeriod(state) || flags(state)?.[id] !== true)
        throw new Error(
          weekly
            ? "Weekly point reward claim not confirmed"
            : "Daily point reward claim not confirmed",
        );
      if (weekly) weeklyRewardsClaimed++;
      else dailyRewardsClaimed++;
    }
    if ((points(state) ?? 0) <= 0) continue;
    if (!validPeriod(state))
      log(
        "周常活跃度周期缺失或与当前上海周不一致，跳过周常活跃宝箱领取",
        "warn",
      );
    else if (!flags(state))
      log("缺少" + title + "活跃宝箱领取状态或数据异常，跳过本项领取", "warn");
  }

  if (pointsClaimed || dailyRewardsClaimed || weeklyRewardsClaimed) {
    log(
      `日常自动收尾领奖已回读确认：任务积分 ${pointsClaimed} 项，日常活跃宝箱 ${dailyRewardsClaimed} 档，周常活跃宝箱 ${weeklyRewardsClaimed} 档`,
    );
  }
  return { pointsClaimed, dailyRewardsClaimed, weeklyRewardsClaimed };
}
