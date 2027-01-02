import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { dailyActions } from "../../db/schema/game.js";
import { gameDate } from "../../core/gameCalendar.js";
import { type Send, GameFailure } from "../../core/gameCommand.js";
import { defaultPaceWait, type PaceWait } from "../../modules/game/battles.js";
import { progressToday } from "../../modules/task-control/dailyStatus.js";
import type { Settings } from "../shops.js";
import { reserveOnce } from "./reservation.js";
import { dataVersion, id, table, uint, type Definitions } from "../../config/gameRules.js";

type ClaimContext = {
  send: Send;
  settings: Settings;
  day: string;
  reserve: () => boolean;
  log: (message: string, level?: "warn") => void;
};
const receipt = z.object({ success: z.literal(true).optional() });
const jarClock = z.object({
  role: z.object({ bottleHelpers: z.object({ helperStopTime: uint }) }),
});
const pendingStart = "living.refillJarClock.pending";

// A clock can expire several times in one day. Only an unconfirmed start
// blocks later starts for the day. The daily collection has a separate key.
export async function refillJar(
  db: Db,
  roleId: string,
  { send, settings, day, log }: Omit<ClaimContext, "reserve">,
  wait: PaceWait = defaultPaceWait,
) {
  const read = async () => jarClock.safeParse(await send("bottlehelper_getinfo"))
    .data?.role.bottleHelpers.helperStopTime;
  let before = await read();
  // Login and earlier tasks can move the previous start a few seconds past
  // the cron boundary. Recheck once after expiry instead of waiting four hours.
  const remaining = (before ?? 0) * 1000 - Date.now();
  if (remaining > 0 && remaining <= 30_000) {
    await wait(remaining + 1000);
    if (gameDate() !== day || !settings()["living.refillJarClock"]) return false;
    before = await read();
  }
  if (before === undefined) {
    log("盐罐助手计时未确认，跳过启动", "warn");
    return false;
  }
  if (before * 1000 > Date.now()) {
    log("盐罐助手仍在运行，保留当前计时");
    return false;
  }
  if (gameDate() !== day || !settings()["living.refillJarClock"]) return false;
  if (!reserveOnce(db, roleId, pendingStart, day)) {
    log("盐罐助手本日有未确认的启动请求，跳过重发", "warn");
    return false;
  }
  receipt.parse(await send("bottlehelper_start", { bottleType: -1 }));
  const after = await read();
  if (after === undefined || after * 1000 <= Date.now() || gameDate() !== day)
    throw new Error("Jar timer unconfirmed");
  db.delete(dailyActions).where(and(
    eq(dailyActions.roleId, roleId),
    eq(dailyActions.key, pendingStart),
    eq(dailyActions.day, day),
  )).run();
  log("盐罐助手已启动，回读确认剩余 " + Math.ceil((after * 1000 - Date.now()) / 60000) + " 分钟");
  return true;
}

const jarState = z.object({
  role: z.object({
    bottleHelpers: z.object({
      bottleHelper: z
        .record(
          z.string().regex(/^[0-2]$/),
          z.object({ bottleType: uint.max(2), obtainCnt: uint }),
        )
        .refine((slots) =>
          Object.entries(slots).every(
            ([key, entry]) => entry.bottleType === Number(key),
          ),
        ),
    }),
  }),
});

export class JarDenied extends Error {
  constructor() {
    super("盐罐领取被拒（错误码 2000150），可领状态未确认，今日不再尝试");
  }
}

export async function collectJar({
  send,
  settings,
  day,
  reserve,
  log,
}: ClaimContext) {
  const available = async () => {
    const result = jarState.safeParse(await send("bottlehelper_getinfo"));
    if (!result.success) return undefined;
    const slots = result.data.role.bottleHelpers.bottleHelper;
    return Object.values(slots).some((slot) => slot.obtainCnt > 0);
  };
  const ready = await available();
  if (!ready) {
    if (ready === undefined) log("盐罐助手进度未确认，跳过领取", "warn");
    else log("盐罐助手当前没有可领取的盐罐");
    return false;
  }
  const progress = progressToday(await send("role_getroleinfo"));
  const latest = settings();
  if (
    !progress ||
    (progress[14] ?? 0) !== 0 ||
    !latest["daily.collectAnyJar"] ||
    latest["daily.jarSaveMode"] ||
    gameDate() !== day ||
    !reserve()
  )
    return false;
  try {
    receipt.parse(await send("bottlehelper_claim"));
  } catch (error) {
    if (
      !(
        error instanceof GameFailure &&
        error.rejected &&
        error.message === "游戏服务拒绝请求（错误码 2000150）"
      )
    )
      throw error;
    // This code has no description in the current game table. Only an
    // independent read can establish that there is nothing left to claim.
    if ((await available()) !== false) throw new JarDenied();
    log(
      "盐罐领取被拒（错误码 2000150），回读已无可领盐罐，跳过且不重发",
      "warn",
    );
    return false;
  }
  const after = progressToday(await send("role_getroleinfo"));
  if (gameDate() !== day || !after || (after[14] ?? 0) === 0)
    throw new Error("Daily jar progress not confirmed");
  return true;
}

const bookState = z.object({
  role: z.object({ book: z.object({ bookPoint: uint, bookLastReward: uint }) }),
});
const stage = z.object({ id, start: uint, stage: id });
export async function claimCodex(
  { send, settings, day, reserve, log }: ClaimContext,
  definitions: Definitions,
) {
  const version = dataVersion.safeParse(await send("system_getdatabundlever"))
    .data?.dataBundleVer;
  let stages: z.infer<typeof stage>[];
  try {
    if (!version) throw new Error("Missing version");
    const rules = await definitions(version);
    if (rules.COMMIT_ID !== version)
      throw new Error("Different config version");
    stages = table(await rules.bookStages?.(), stage);
    if (
      stages.some(
        (row, i) =>
          row.id !== i + 1 ||
          row.start !== (stages[i - 1]?.stage ?? 0) ||
          row.stage <= row.start,
      )
    )
      throw new Error("Invalid book thresholds");
  } catch {
    log("缺少可核实的图鉴奖励配置，跳过领取", "warn");
    return;
  }
  const book = bookState.safeParse(await send("role_getroleinfo")).data?.role
    .book;
  if (!book || book.bookLastReward > stages.length) {
    log("图鉴积分或已领奖档位异常，跳过领取", "warn");
    return;
  }
  const next = stages[book.bookLastReward];
  if (!next || book.bookPoint < next.stage) {
    log(
      next
        ? `图鉴积分 ${book.bookPoint}/${next.stage}，未达下一档`
        : "图鉴奖励已全部领取",
    );
    return;
  }
  if (gameDate() !== day || !settings()["other.claimCodex"] || !reserve())
    return;
  try {
    receipt.parse(await send("book_claimpointreward"));
  } catch (error) {
    if (
      !(
        error instanceof GameFailure &&
        error.rejected &&
        [
          "游戏服务拒绝请求（错误码 600020）",
          "游戏服务拒绝请求（不满足图鉴升级条件，错误码 600020）",
        ].includes(error.message)
      )
    )
      throw error;
    log("图鉴未满足升级条件（错误码 600020），跳过且不重发", "warn");
    return;
  }
  const after = bookState.parse(await send("role_getroleinfo")).role.book;
  if (gameDate() !== day || after.bookLastReward !== next.id)
    throw new Error("Codex reward not confirmed");
  log(`图鉴奖励回读确认第 ${next.id} 档`);
}
