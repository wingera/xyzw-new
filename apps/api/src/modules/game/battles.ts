import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ArenaAvoid } from "@xyzw/contracts";
import {
  checkArenaArea,
  parseArenaFreeCounters,
  parseBattleId,
  parseBattleVersion,
} from "@xyzw/protocol";
import { chooseArenaTarget, type ArenaSelection } from "./arena/targeting.js";
import { remainingFreeAttempts } from "./resources/freeAttempts.js";
import { readBatchBalances } from "./resources.js";
import type { Send } from "../../core/gameCommand.js";

export const RESOURCE_CONSUME_PACE_MS = 2500;
export const ARENA_HELPER_PACE_MS = 1112;
export const MONTHLY_FISH_PACE_MS = 700;
export const MONTHLY_ARENA_PACE_MS = 1000;
export const ARENA_MIN_LEVEL = 401;
export const ARENA_MAX_FREE_PER_DAY = 3;

export function freeArenaRemaining(data: unknown, now = Date.now()) {
  return remainingFreeAttempts(
    parseArenaFreeCounters(data),
    ARENA_MAX_FREE_PER_DAY,
    now,
  );
}

export function arenaBalance(data: unknown, now = Date.now()) {
  return {
    tickets: readBatchBalances(data, ["arena-ticket"])[0]!.value,
    free: freeArenaRemaining(data, now),
  };
}

export function checkArenaBalance(
  before: { tickets: number; free: number | null },
  after: { tickets: number; free: number | null },
  n = 1,
) {
  const free = (before.free ?? 0) > 0;
  if (free) {
    if (before.tickets - after.tickets !== 0) return "balance_mismatch";
    if (n !== 1 || after.free !== before.free! - 1) return "progress_mismatch";
    return null;
  }
  // First-ever free battle when area:arena:last did not exist before the fight.
  if (
    before.free === null &&
    n === 1 &&
    before.tickets === after.tickets &&
    after.free === ARENA_MAX_FREE_PER_DAY - 1
  )
    return null;
  if (before.tickets - after.tickets !== n) return "balance_mismatch";
  if ((after.free ?? 0) > 0) return "progress_mismatch";
  return null;
}

export type PaceWait = (ms: number, signal?: AbortSignal) => Promise<void>;
export const defaultPaceWait: PaceWait = async (ms, signal) => {
  if (ms <= 0) return;
  await delay(ms, undefined, { signal });
};

const stage = z.object({
  levelId: z.unknown().optional(),
  currLevel: z.unknown().optional(),
  level: z.unknown().optional(),
});
const levelId = z
  .union([
    z.int(),
    z
      .string()
      .regex(/^\d{1,16}$/)
      .transform(Number),
  ])
  .pipe(z.int().nonnegative());
export function arenaLevelAllowed(
  roleData: unknown,
  requireEvidence = false,
): boolean {
  const body = stage
    .extend({ role: stage.optional() })
    .safeParse(roleData).data;
  const role = body?.role ?? body;
  const raw = role?.levelId ?? role?.currLevel ?? role?.level;
  if (raw == null) return !requireEvidence;
  const level = levelId.safeParse(raw);
  return level.success && level.data >= ARENA_MIN_LEVEL;
}

export async function readBattleVersion(send: Send) {
  return parseBattleVersion(await send("fight_startlevel"));
}

// A malformed area reply precedes the first target and battle. Distinguish
// it from a transport error, an uncertain fight or a failed team restoration.
export class InvalidArenaArea extends Error {
  constructor(error: z.ZodError) {
    const code = error.issues[0]?.code;
    const reason =
      code === "too_big"
        ? "分区记录超限"
        : code === "invalid_value"
          ? "分区状态异常"
          : "分区数据格式异常";
    super("arena_startarea · " + reason + "，未发起挑战");
  }
}

// Keep the version and receipt history local to a single run, after any team
// switch. Prepare a target before reserving a ticket or logging a write.
export function arenaSession(
  send: Send,
  guard?: () => void,
  onLog?: (message: string) => void,
) {
  let version: number | undefined;
  const battles = new Set<string>();
  return async (avoid?: ArenaAvoid, selection?: ArenaSelection) => {
    guard?.();
    if (version === undefined) {
      const value = await readBattleVersion(send);
      guard?.();
      const area = await send("arena_startarea");
      try {
        checkArenaArea(area);
      } catch (error) {
        if (error instanceof z.ZodError) throw new InvalidArenaArea(error);
        throw error;
      }
      version = value;
    }
    const targetId = await chooseArenaTarget(
      send,
      guard,
      avoid,
      selection,
      onLog,
    );
    if (targetId === undefined) return undefined;
    const battleVersion = version;
    let sent = false;
    return async () => {
      guard?.();
      if (sent) throw new Error("Battle already attempted");
      sent = true;
      const result = await send("fight_startareaarena", {
        targetId,
        battleVersion,
      });
      const id = parseBattleId(result, targetId);
      if (battles.has(id)) throw new Error("Repeated arena battle");
      battles.add(id);
      return result;
    };
  };
}
