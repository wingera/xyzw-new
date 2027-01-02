import { z } from "zod";
import { ActionResponseSchema } from "@xyzw/contracts";
import type { Send } from "../../core/gameCommand.js";
import { conflict } from "../../core/errors.js";
import { shanghaiDay } from "../../core/gameCalendar.js";

const integer = z.int().nonnegative();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const rankId = z
  .union([integer, z.bigint().positive(), z.string().regex(/^\d{1,32}$/)])
  .transform(String);
export async function greatRoute(send: Send) {
  const today = shanghaiDay();
  const month = new Date(today.slice(0, 7) + "-01");
  const first = month.getUTCDay();
  month.setUTCDate(7 - first);
  const saturday = month.toISOString().slice(0, 10);
  if (saturday > today) throw conflict();
  const { warType } = z
    .object({ warType: integer })
    .parse(
      await send("saltroad_getwartype", {
        date: saturday.replaceAll("-", "/"),
      }),
    );
  if (warType < 18 || warType > 25) throw conflict();
  month.setUTCDate(22 + ((7 - first) % 7));
  const date = month.toISOString().slice(2, 10).replaceAll("-", "");
  const endRank =
    warType < 20 ? 1000 : warType < 22 ? 500 : warType < 24 ? 200 : 80;
  const { legionList } = z
    .object({
      legionList: z
        .array(
          z.object({
            id: rankId,
            name: z.string(),
            rank: integer,
            score: integer,
            serverId: rankId.optional(),
          }),
        )
        .max(endRank),
    })
    .parse(
      await send("saltroad_getsaltroadwartotalrank", {
        date,
        startRank: 1,
        endRank,
      }),
    );
  return {
    greatRoute: ActionResponseSchema.shape.greatRoute
      .unwrap()
      .parse({
        date,
        warType,
        items: legionList.sort((a, b) => a.rank - b.rank),
      }),
  };
}
const role = async (send: Send) =>
  z
    .object({ role: z.record(z.string(), z.unknown()) })
    .parse(await send("role_getroleinfo")).role;

export async function hangup(
  send: Send,
  action: "hangup.status" | "hangup.extend" | "hangup.claim",
) {
  const read = async () =>
    z
      .object({ lastTime: integer.positive(), hangUpTime: integer })
      .parse((await role(send)).hangUp);
  let state = await read();
  if (action === "hangup.claim") {
    if (state.lastTime >= nowSeconds()) throw conflict();
    await send("system_claimhangupreward");
    const after = await read();
    if (after.lastTime <= state.lastTime)
      throw new Error("Hangup claim unconfirmed");
    state = after;
  }
  let count = 0;
  if (action === "hangup.extend") {
    for (; count < 4; count++) {
      await send("system_mysharecallback", { type: 2, isSkipShareCard: true });
      const next = await read();
      if (
        next.lastTime !== state.lastTime ||
        next.hangUpTime < state.hangUpTime
      )
        throw new Error("Hangup changed");
      if (next.hangUpTime === state.hangUpTime) break;
      state = next;
    }
  }
  const elapsed = Math.min(
    state.hangUpTime,
    Math.max(0, nowSeconds() - state.lastTime),
  );
  return {
    hangup: { ...state, elapsed, remaining: state.hangUpTime - elapsed },
    count: action === "hangup.extend" ? count : undefined,
  };
}

export async function jar(send: Send, reset: boolean, reserve?: () => boolean) {
  const read = async () =>
    z
      .object({ helperStopTime: integer })
      .parse((await role(send)).bottleHelpers).helperStopTime;
  let helperStopTime = await read();
  if (reset && (!reserve || (helperStopTime <= nowSeconds() && reserve()))) {
    const payload = { bottleType: -1 };
    if (helperStopTime > nowSeconds()) await send("bottlehelper_stop", payload);
    await send("bottlehelper_start", payload);
    helperStopTime = await read();
    if (helperStopTime <= nowSeconds())
      throw new Error("Jar timer unconfirmed");
  }
  return {
    jar: {
      helperStopTime,
      remaining: Math.max(0, helperStopTime - nowSeconds()),
    },
  };
}

export async function points(send: Send, claim: boolean) {
  const read = async () => integer.parse((await role(send)).boxPoint);
  const before = await read();
  if (!claim) return { boxPoint: before };
  if (!before) throw conflict();
  await send("item_batchclaimboxpointreward");
  const boxPoint = await read();
  if (boxPoint >= before) throw new Error("Box points unconfirmed");
  return { boxPoint };
}

const activity = z.object({
  commonActivityInfo: z.record(
    z.string().regex(/^\d{1,16}$/),
    z.object({
      task: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});
export async function consumption(send: Send) {
  const obj = z.record(z.string(), z.unknown());
  const response = obj.parse(await send("activity_get"));
  const body = obj.parse(response.body ?? response);
  const { commonActivityInfo } = activity.parse(body.activity ?? body);
  const optional = integer.nullish();
  const consumption = Object.entries(commonActivityInfo).flatMap(
    ([activityId, { task }]) => {
      if (!task || !Object.hasOwn(task, "5")) return [];
      return [
        {
          activityId,
          recruit: optional.parse(task[1]) ?? null,
          chest: optional.parse(task[2]) ?? null,
          catch: optional.parse(task[3]) ?? null,
          jar: optional.parse(task[4]) ?? null,
          gold: integer.parse(task[5]),
        },
      ];
    },
  );
  return {
    consumption: ActionResponseSchema.shape.consumption.parse(consumption),
  };
}

const outcome = z.object({
  isWin: z.boolean().optional(),
  battleData: z.object({ result: z.unknown().optional() }).optional(),
});
function won(data: unknown) {
  const reply = outcome.parse(data);
  if (reply.isWin !== undefined) return reply.isWin;
  const raw = reply.battleData?.result;
  if (raw === undefined) return;
  const result =
    typeof raw === "string"
      ? JSON.parse(z.string().max(262144).parse(raw))
      : raw;
  return z.object({ isWin: z.boolean().optional() }).parse(result).isWin;
}
export async function challengeTower(send: Send, boss: boolean) {
  if (boss) {
    const read = async () =>
      z
        .object({ bossTower: z.object({ towerId: integer }) })
        .parse(await send("bosstower_getinfo")).bossTower.towerId;
    const before = await read();
    if (before < 1 || before > 5) throw conflict();
    const isWin = won(await send("bosstower_startboss"));
    return { level: await read(), isWin };
  }
  const read = async () =>
    z.object({ id: integer, energy: integer }).parse((await role(send)).tower);
  const before = await read();
  if (!before.energy) throw conflict();
  const isWin = won(await send("fight_starttower"));
  const after = await read();
  if (
    after.id === before.id &&
    after.energy >= before.energy &&
    isWin === undefined
  )
    throw new Error("Tower fight unconfirmed");
  return { level: after.id, isWin };
}

const fighter = z.object({
  heroId: integer,
  hp: z.union([integer, z.bigint().nonnegative()]),
});
const dungeon = z.object({
  id: z.int().min(-1),
  currMerchantId: integer,
  activeHeroId: integer.optional(),
  battleTeam: z.record(z.string().regex(/^[0-4]$/), fighter),
});
export async function dream(
  send: Send,
  heroId: number | undefined,
  enabled?: () => boolean,
) {
  const read = async () => dungeon.parse((await role(send)).dungeon);
  let state = await read();
  let isWin: boolean | undefined;
  let count = 0;
  // Only an explicit zero means the opened dungeon has no active hero yet.
  const selected =
    heroId ??
    (enabled && state.activeHeroId === 0
      ? Object.values(state.battleTeam).find(
          (h) => h.heroId >= 101 && h.heroId <= 599 && h.hp > 0,
        )?.heroId
      : state.activeHeroId);
  while (count < (enabled ? 100 : 1)) {
    if (
      state.id < 0 ||
      state.currMerchantId > 0 ||
      !selected ||
      selected < 101 ||
      selected > 599 ||
      !Object.values(state.battleTeam).some(
        (h) => h.heroId === selected && h.hp > 0,
      )
    ) {
      if (!enabled) throw conflict();
      break;
    }
    if (
      enabled &&
      ((state.activeHeroId !== 0 && state.activeHeroId !== selected) ||
        !enabled())
    )
      break;
    const before = state.id;
    isWin = won(await send("fight_startdungeon", { heroId: selected }));
    count++;
    state = await read();
    if (isWin === false || state.id < 0) break;
    if (state.id !== before + 1) throw new Error("Dream progress unconfirmed");
  }
  return { level: state.id < 0 ? undefined : state.id, isWin, count };
}
