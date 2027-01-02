import { z } from "zod";
import { parsePushSlots } from "@xyzw/protocol";
import { isDeepStrictEqual } from "node:util";
import { gameDate } from "../core/gameCalendar.js";
import type { Send } from "../core/gameCommand.js";
import { balance, type Settings, type ReadOptions } from "./shops.js";

const uint = z.int().nonnegative();
const counts = z.record(z.string(), uint);
const roleInfo = z.object({
  role: z.object({
    dailyTask: z.object({ dailyTime: uint.positive() }),
    genie: counts,
    genieBattleNum: uint.optional(),
    pearlGenieBattleNum: uint.optional(),
    lordWeaponId: uint.optional(),
    statisticsTime: counts.optional(),
    items: z.record(z.string(), z.unknown()).optional(),
  }),
});
export const genieKeys = [
  "dungeon.lampEnable",
  "dungeon.lampAuto",
  "dungeon.deepSeaAuto",
  "dungeon.lampSweepPaid",
  "dungeon.deepSeaSweep",
] as const;
type Key = (typeof genieKeys)[number];
export async function runGenie(
  send: Send,
  settings: Settings,
  stamp: number,
  reserve: (key: Key) => boolean,
  options: ReadOptions = () => ({}),
) {
  const initial = { ...settings(), ...options() },
    day = gameDate();
  const faction = { wei: 1, shu: 2, wu: 3, qun: 4 }[
    initial["dungeon.lampFaction"]
  ];
  const read = async () => {
    const { role } = roleInfo.parse(await send("role_getroleinfo"));
    if (role.dailyTask.dailyTime !== stamp || gameDate() !== day)
      throw new Error("Genie date changed");
    return role;
  };
  const active = (key: Key, sea: boolean) => {
    const s = { ...settings(), ...options() };
    if (
      !initial[key] ||
      !s[key] ||
      !s["dungeon.lampEnable"] ||
      !initial["dungeon.lampEnable"] ||
      day !== gameDate()
    )
      return false;
    return sea
      ? s["dungeon.deepSeaSlot"] === initial["dungeon.deepSeaSlot"]
      : s["dungeon.lampFaction"] === initial["dungeon.lampFaction"] &&
          s["dungeon.lampSlot"] === initial["dungeon.lampSlot"];
  };
  for (const sea of [false, true]) {
    const key = sea ? "dungeon.deepSeaAuto" : "dungeon.lampAuto";
    const genieId = sea ? 5 : faction,
      slot = Number(initial[sea ? "dungeon.deepSeaSlot" : "dungeon.lampSlot"]);
    const counter = sea ? "pearlGenieBattleNum" : "genieBattleNum";
    if (!active(key, sea)) continue;
    let role = await read();
    if ((role[counter] ?? 10) >= 10 || role.lordWeaponId === undefined)
      continue;
    const readTeam = async () =>
      parsePushSlots(await send("presetteam_getinfo")).slots[slot - 1];
    const team = await readTeam();
    if (
      team?.status !== "usable" ||
      !team.heroes?.length ||
      team.heroes.some((h) => h.position > 4)
    )
      continue;
    const battleTeam = Object.fromEntries(
      team.heroes.map((h) => [h.position, h.heroId]),
    );
    let started = false;
    while (active(key, sea)) {
      const level = role.genie[genieId] ?? -1,
        used = role[counter];
      if (
        used === undefined ||
        used >= 10 ||
        level < 0 ||
        level >= (sea ? 9 : 16) ||
        role.lordWeaponId === undefined
      )
        break;
      if (
        started &&
        (!isDeepStrictEqual(team, await readTeam()) || !active(key, sea))
      )
        break;
      if (!started && !reserve(key)) break;
      started = true;
      await send("fight_startgenie", {
        genieId,
        battleTeam,
        lordWeaponId: role.lordWeaponId,
        petUId: "",
      });
      role = await read();
      const after = role.genie[genieId] ?? -1;
      if (role[counter] !== used + 1 || after < level || after > level + 1)
        throw new Error("Genie challenge not confirmed");
      if (after === level) break;
    }
  }
  const paid = "dungeon.lampSweepPaid";
  if (active(paid, false)) {
    const role = await read(),
      ticket = balance(role.items ?? {}, 1021);
    const freeAt = role.statisticsTime?.["genie:daily:free:" + faction];
    if (
      ticket &&
      freeAt !== undefined &&
      freeAt >= stamp &&
      freeAt <= Date.now() / 1000 &&
      role.genie[faction] !== undefined &&
      active(paid, false) &&
      reserve(paid)
    ) {
      await send("genie_sweep", { genieId: faction, sweepCnt: 1 });
      if (balance((await read()).items ?? {}, 1021) !== ticket - 1)
        throw new Error("Sweep ticket not confirmed");
    }
  }
  const deep = "dungeon.deepSeaSweep";
  if (active(deep, true)) {
    const role = await read();
    const local = new Date(Date.now() + 28800000);
    const monday =
      (Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() - ((local.getUTCDay() + 6) % 7),
      ) -
        28800000) /
      1000;
    const field = "genie:daily:free:5";
    if (
      !role.statisticsTime ||
      (role.statisticsTime[field] ?? 0) >= monday ||
      role.genie[5] === undefined ||
      !active(deep, true) ||
      !reserve(deep)
    )
      return;
    await send("genie_sweep", { genieId: 5, sweepCnt: 1 });
    if (((await read()).statisticsTime?.[field] ?? 0) < monday)
      throw new Error("Deep sea sweep not confirmed");
  }
}
