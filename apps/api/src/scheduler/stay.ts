import { z } from "zod";
import type { Send } from "../modules/game/actions.js";
import { shanghaiDay } from "../modules/game/reports.js";
import { balance, type Settings } from "./shops.js";

export const stayKeys = [
  "other.heroStarUp",
  "other.sevenDaySign",
  "other.claimHangupMilestone",
  "other.upgradeHangupReward",
] as const;
const uint = z.int().nonnegative();
const snapshot = z.object({
  role: z.object({
    dailyTask: z.object({ dailyTime: uint }),
    sevenReward: z.record(z.string(), uint).optional(),
    hangUp: z
      .object({
        activeOrder: uint.optional(),
        lastClaimedOrder: uint.optional(),
        stayId: uint.optional(),
      })
      .optional(),
    levelId: uint.optional(),
    items: z.record(z.string(), z.unknown()).optional(),
  }),
});
export async function runStay(
  send: Send,
  settings: Settings,
  stamp: number,
  key: (typeof stayKeys)[number],
  reserve: () => boolean,
) {
  const read = async () => {
    const { role } = snapshot.parse(await send("role_getroleinfo"));
    if (role.dailyTask.dailyTime !== stamp)
      throw new Error("Stay date changed");
    return role;
  };
  if (key === "other.heroStarUp") {
    if (!settings()[key]) return;
    const heroes = z.object({
      role: z.object({
        heroes: z.record(z.string(), z.object({ star: uint })),
      }),
    });
    const readHeroes = async () => {
      const raw = await send("role_getroleinfo");
      const state = snapshot.parse(raw).role;
      if (state.dailyTask.dailyTime !== stamp)
        throw new Error("Hero date changed");
      return {
        heroes: heroes.parse(raw).role.heroes,
        items: state.items ?? {},
      };
    };
    const before = await readHeroes();
    for (const [id, { star }] of Object.entries(before.heroes)) {
      if (!/^[1-5]\d\d$/.test(id) || star >= 30) continue;
      const heroId = Number(id),
        cost = [8, 40, 80, 200, 400, 400][Math.floor(star / 5)];
      const count = balance(before.items, heroId);
      if (heroId < 101 || !cost || !count || count < cost) continue;
      if (!settings()[key] || !reserve()) return;
      await send("hero_heroupgradestar", { heroId });
      const after = await readHeroes();
      if (
        after.heroes[id]?.star !== star + 1 ||
        balance(after.items, heroId) !== count - cost
      )
        throw new Error("Hero star not confirmed");
      return;
    }
    return;
  }
  const role = await read();
  if (!settings()[key]) return;
  if (key === "other.sevenDaySign") {
    const history = role.sevenReward;
    if (!history) return;
    const day = [1, 2, 3, 4, 5, 6, 7].find((n) => !history[n]);
    if (
      !day ||
      Object.entries(history).some(
        ([n, t]) =>
          t > 0 && (Number(n) > day || shanghaiDay(t * 1000) >= shanghaiDay()),
      )
    )
      return;
    if (!reserve()) return;
    await send("system_sevenreward", { day });
    const claimed = (await read()).sevenReward?.[day];
    if (!claimed || shanghaiDay(claimed * 1000) !== shanghaiDay())
      throw new Error("Seven-day sign not confirmed");
    return;
  }
  const { activeOrder, lastClaimedOrder, stayId } = role.hangUp ?? {};
  if (key === "other.claimHangupMilestone") {
    if (
      !activeOrder ||
      activeOrder <= 1 ||
      lastClaimedOrder === undefined ||
      lastClaimedOrder >= activeOrder ||
      !reserve()
    )
      return;
    await send("system_claimhanguporder");
    if (((await read()).hangUp?.lastClaimedOrder ?? 0) <= lastClaimedOrder)
      throw new Error("Stay milestone not confirmed");
    return;
  }
  const coins = balance(role.items ?? {}, 1024);
  if (
    !coins ||
    stayId === undefined ||
    !role.levelId ||
    role.levelId < stayId * 10 + 11 ||
    !reserve()
  )
    return;
  await send("system_hangupupgrade", { upgradeNum: 1 });
  const after = await read();
  if (
    after.hangUp?.stayId !== stayId + 1 ||
    balance(after.items ?? {}, 1024) !== coins - 1
  )
    throw new Error("Stay upgrade not confirmed");
}
