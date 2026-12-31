import { z } from "zod";
import { gameDate, type Send } from "../modules/game/actions.js";
import { flags, id, type Definitions } from "./automation/definitions.js";
import { GameFailure } from "./gameFailure.js";
import type { Settings } from "./shops.js";
import { readSkinEvent } from "./skin/event.js";
import { prepareSkinTeam } from "./skin/team.js";

const entry = z.object({
  towerType: id.max(6),
  actTowerLv: z.int().min(0).max(9),
  winCnt: z.int().min(0).max(8),
  fighting: z.boolean(),
  pass: z.boolean(),
}).refine((s) => s.actTowerLv !== 0 || (s.pass && !s.fighting && s.winCnt === 8),
  { path: ["actTowerLv"] });
const rewards = flags.nullish().transform((map) => map ?? {});
const today = z.int().min(0).max(11);
const tower = z.object({
  actId: id,
  season: id,
  todayUseTickCnt: today,
  useTickCnt: z.int().min(0).max(60),
  levelRewardMap: rewards,
  towerData: z.record(z.string().regex(/^[1-6]$/), entry),
}).refine((t) => Object.entries(t.towerData).every(([k, v]) => Number(k) === v.towerType));
const info = z.union([
  tower,
  z.object({ towerData: tower }).transform((t) => t.towerData),
]);
// A defeat can end the run and clear the progress and opponent fields.
// It can only stop this tower. A win needs independent evidence to advance.
const outcome = z.object({
  success: z.literal(true).optional(),
  todayUseTickCnt: today,
  towerData: z.object({ towerType: entry.shape.towerType }),
  battleData: z.object({
    result: z.object({ isWin: z.literal([true, false, 0, 1]) }),
  }),
});
const victory = z.object({
  towerData: entry,
  levelRewardMap: rewards,
  battleData: z.object({
    result: z.object({
      accept: z.object({ ext: z.object({ curHP: z.literal([0, 0n, "0"]) }) }),
    }),
  }),
});
type State = z.infer<typeof tower>;
type Stage = z.infer<typeof entry>;
export type SkinReservation = "event.skinEnable" | `event.skinFight.${number}.${number}.${number}`;

// Never expose a game-supplied map key, value or exception through task logs.
const fightFields = [
  "success", "todayUseTickCnt", "towerData.towerType", "towerData.actTowerLv",
  "towerData.winCnt", "towerData.fighting", "towerData.pass", "towerData",
  "levelRewardMap", "battleData.result.isWin", "battleData.result.accept.ext.curHP",
  "battleData.result.accept.ext", "battleData.result.accept", "battleData.result", "battleData",
] as const;
type FightField = (typeof fightFields)[number];
function invalidField(error: z.ZodError): FightField | "回包结构" {
  const path = error.issues[0]?.path;
  return fightFields.find((name) =>
    name.split(".").every((part, i) => path?.[i] === part)) ?? "回包结构";
}
export class SkinFightUnconfirmed extends Error {
  constructor(type: number, level: number, field: FightField | "回包结构" | "进度回读") {
    super(`换皮闯关第 ${type} 塔第 ${level} 关未确认（${field}），本关不重发`);
  }
}

function unavailable(error: unknown): error is GameFailure {
  return error instanceof GameFailure && error.rejected &&
    (error.message.includes("7900021") ||
      error.message.includes("已达到使用次数上限") ||
      error.message.includes("活动未开放"));
}

function inProgress(state: State) {
  const active = Object.values(state.towerData).filter((row) => row.fighting);
  if (active.length > 1) throw new Error("Ambiguous tower run");
  return active[0];
}

function advanced(stage: Stage | undefined, type: number, level: number) {
  if (!stage || stage.towerType !== type || stage.winCnt !== level) return false;
  return level === 8
    ? stage.pass && !stage.fighting && [0, 8, 9].includes(stage.actTowerLv)
    : !stage.pass && stage.fighting && stage.actTowerLv === level + 1;
}

export async function runSkin(
  send: Send,
  settings: Settings,
  reserve: (key: SkinReservation) => boolean,
  definitions: Definitions,
  log: (message: string, level?: "warn") => void = () => {},
) {
  const initial = settings();
  if (!initial["event.skinEnable"]) return;
  const slot = initial["event.skinFormation"];
  const day = gameDate();
  const event = await readSkinEvent(send, definitions, log);
  if (!event) return;
  const { actId, targets, opens, closes, total, daily } = event;
  function active() {
    const next = settings();
    return next["event.skinEnable"] && slot === next["event.skinFormation"] &&
      day === gameDate() && Date.now() >= opens && Date.now() < closes;
  }
  const query = () => send("towers_getinfo", { actId });
  const read = async () => {
    const state = info.parse(await query());
    if (state.actId !== actId) throw new Error("Skin event changed");
    return state;
  };
  if (!active()) return;
  let current: State;
  try {
    current = await read();
  } catch (error) {
    if (!unavailable(error)) throw error;
    log("换皮闯关当前不可挑战（" + error.message + "），已跳过", "warn");
    return;
  }
  const existing = inProgress(current);
  const season = current.season;
  const complete = (state: State, type: number) =>
    state.towerData[type]?.pass || Boolean(state.levelRewardMap[type * 1000 + 8]);
  const towerType = existing?.towerType ??
    targets.find((type) => current.towerData[type] && !complete(current, type));
  if (!towerType || !targets.includes(towerType) || complete(current, towerType)) {
    log("换皮闯关无可继续的开放关卡，已跳过");
    return;
  }
  const params = { actId, towerType };
  function canStart(state: State) {
    const v = settings();
    const free = state.todayUseTickCnt === 0;
    const left = Math.min(total - state.useTickCnt,
      free ? 1 : daily - state.todayUseTickCnt);
    return active() && (free || v["event.skinUseItems"]) &&
      left > Number(v["event.skinKeepTimes"]);
  }
  if (!existing) {
    if (!canStart(current)) return;
    const deploy = await prepareSkinTeam(send, Number(slot));
    if (!deploy) {
      log("换皮闯关未能确认所选预设阵容，已跳过", "warn");
      return;
    }
    // A manual start may have happened during the roster reads. Never
    // replace that team, spend another ticket, or replay an uncertain start.
    const unchanged = (next: State) =>
      next.season === season && next.todayUseTickCnt === current.todayUseTickCnt &&
      next.useTickCnt === current.useTickCnt && !!next.towerData[towerType] &&
      !inProgress(next) && !complete(next, towerType) && canStart(next);
    if (!unchanged(await read()) || !reserve("event.skinEnable")) return;
    await deploy();
    if (!unchanged(await read())) return;
    const before = current;
    let started: State;
    try {
      started = info.parse(await send("towers_start", params));
    } catch (error) {
      if (!unavailable(error)) throw error;
      const after = await read();
      if (after.season !== season || after.todayUseTickCnt !== before.todayUseTickCnt ||
          after.useTickCnt !== before.useTickCnt || inProgress(after)) throw error;
      log("换皮闯关当前不可开启（" + error.message + "），已跳过", "warn");
      return;
    }
    current = await read();
    for (const snapshot of [started, current]) {
      const stage = inProgress(snapshot);
      if (snapshot.actId !== actId || snapshot.season !== season ||
          snapshot.todayUseTickCnt !== before.todayUseTickCnt + 1 ||
          snapshot.useTickCnt !== before.useTickCnt + Number(before.todayUseTickCnt > 0) ||
          stage?.towerType !== towerType || stage.pass ||
          stage.actTowerLv !== 1 || stage.winCnt !== 0)
        throw new Error("Skin start not confirmed");
    }
  } else {
    log(`换皮闯关第 ${towerType} 塔从第 ${existing.actTowerLv} 关续打，沿用已开局阵容`);
  }

  // Reward flags can predate a new attempt. Drive the loop from the current
  // run's level, not the first unclaimed reward or a guessed next-level ID.
  for (let step = 0; step < 8 && active(); step++) {
    const stage = inProgress(current);
    if (!stage || stage.towerType !== towerType || stage.pass ||
        current.todayUseTickCnt < 1 || stage.actTowerLv > 8 ||
        stage.actTowerLv !== stage.winCnt + 1)
      throw new Error("Unconfirmed current tower level");
    const level = stage.actTowerLv;
    const key = towerType * 1000 + level;
    if (!reserve(`event.skinFight.${towerType}.${current.todayUseTickCnt}.${level}`)) {
      log("换皮闯关本关已尝试，等待新的服务端进度", "warn");
      return;
    }
    const raw = await send("towers_fight", params);
    const result = outcome.safeParse(raw);
    if (!result.success)
      throw new SkinFightUnconfirmed(towerType, level, invalidField(result.error));
    if (result.data.todayUseTickCnt !== current.todayUseTickCnt)
      throw new SkinFightUnconfirmed(towerType, level, "todayUseTickCnt");
    if (result.data.towerData.towerType !== towerType)
      throw new SkinFightUnconfirmed(towerType, level, "towerData.towerType");
    if (!result.data.battleData.result.isWin) {
      log(`换皮闯关第 ${towerType} 塔第 ${level} 关未胜，本轮停止`);
      return;
    }
    const fight = victory.safeParse(raw);
    if (!fight.success)
      throw new SkinFightUnconfirmed(towerType, level, invalidField(fight.error));
    if (!advanced(fight.data.towerData, towerType, level))
      throw new SkinFightUnconfirmed(towerType, level, "towerData");
    if (!fight.data.levelRewardMap[key])
      throw new SkinFightUnconfirmed(towerType, level, "levelRewardMap");
    // Only a returned but inconsistent snapshot is local to this tower.
    // Transport, cancellation and session failures still reach the scheduler.
    const after = info.safeParse(await query()).data;
    if (!after || after.actId !== actId || after.season !== season ||
        after.todayUseTickCnt !== current.todayUseTickCnt ||
        after.useTickCnt !== current.useTickCnt || !after.levelRewardMap[key] ||
        !advanced(after.towerData[towerType], towerType, level) ||
        Object.values(after.towerData).filter((s) => s.fighting).length !== Number(level < 8))
      throw new SkinFightUnconfirmed(towerType, level, "进度回读");
    log(`换皮闯关第 ${towerType} 塔第 ${level} 关已回读确认`);
    if (level === 8) return;
    current = after;
  }
}
