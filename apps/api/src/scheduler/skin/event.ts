import { z } from "zod";
import type { Send } from "../../core/gameCommand.js";
import { shanghaiDay } from "../../core/gameCalendar.js";
import {
  dataVersion,
  id,
  ruleView,
  table,
  type Definitions,
  type Rules,
} from "../../config/gameRules.js";

const hours = z.object({
  actMultiTowerDailyStartTime: z.int().min(0).max(23),
  actMultiTowerDailyEndTime: z.int().min(1).max(24),
});
const festival = z.object({
  id, actType: z.int(), start: z.int(), end: z.int(), parameters: z.unknown(),
});
const currentFestival = z.array(festival).length(1);
const activityId = z.int().min(1_000_000).max(9_999_999);
const attempts = z.tuple([id.max(60), id.max(10), z.literal(1)]);
const towerType = id.max(6);
const schedule = z.object({
  id, actId: id, actDay: z.tuple([id, id]),
  openTowerType: z.array(towerType).min(1).max(6),
});
const display = z.object({ id, actId: id, towerType, maxRewardLevel: id });
const dayMs = 86_400_000;
const midnight = (at: number) => Date.parse(shanghaiDay(at) + "T00:00:00+08:00");
const festivals = ruleView(["ActFestivalConf"], (rules) =>
  table(rules.ActFestivalConf, festival, 4096).filter((row) => row.actType === 19),
);
const schedules = ruleView(["ActMultiTowerScheduleConf"], (rules) =>
  table(rules.ActMultiTowerScheduleConf, schedule, 2048),
);
const displays = ruleView(["ActMultiTowerShowConf"], (rules) =>
  table(rules.ActMultiTowerShowConf, display, 2048),
);

export function skinEvent(rules: Rules, now: number) {
  // The event suffix is not constant. Only the current festival and its own
  // schedule can authorize a tower, including the all-towers final day.
  const events = festivals(rules).filter(
    (row) => row.start * 1000 <= now && (row.end + 1) * 1000 > now,
  );
  if (!events.length) return;
  const event = currentFestival.parse(events)[0]!;
  const actId = activityId.parse(event.id);
  const [total, paid] = attempts.parse(event.parameters);
  const today = midnight(now);
  const day = (today - midnight(event.start * 1000)) / dayMs + 1;
  const window = hours.parse(rules.ConstantConf);
  const opens = Math.max(event.start * 1000, today + window.actMultiTowerDailyStartTime * 3600000);
  const closes = Math.min((event.end + 1) * 1000, today + window.actMultiTowerDailyEndTime * 3600000);
  const rows = schedules(rules)
    .filter((r) => r.actId === actId && r.actDay[0] <= day && day <= r.actDay[1]);
  const targets = rows[0]?.openTowerType;
  if (rows.length !== 1 || !targets || new Set(targets).size !== targets.length)
    throw new Error("Unverified tower schedule");
  const towers = displays(rules)
    .filter((r) => r.actId === actId);
  for (const type of targets) {
    const matches = towers.filter((r) => r.towerType === type);
    if (matches.length !== 1 || matches[0]?.maxRewardLevel !== 8)
      throw new Error("Unverified tower levels");
  }
  return { actId, targets: [...targets], total, daily: paid + 1, opens, closes };
}

export async function readSkinEvent(
  send: Send,
  definitions: Definitions,
  log: (message: string, level?: "warn") => void,
) {
  const ver = dataVersion.safeParse(await send("system_getdatabundlever")).data;
  const rules = ver && await definitions(ver.dataBundleVer).catch(() => undefined);
  if (rules && rules.COMMIT_ID === ver?.dataBundleVer) {
    try {
      const event = skinEvent(rules, Date.now());
      if (!event) log("换皮闯关当前没有开放的活动，已跳过");
      else if (Date.now() < event.opens || Date.now() >= event.closes)
        log("换皮闯关当前不在每日开放时段，已跳过");
      else return event;
      return;
    } catch {
      // Do not invent a date-derived activity ID or spend on an unknown rule.
    }
  }
  log("换皮闯关未能核实当期配置和开放关卡，已跳过", "warn");
}
