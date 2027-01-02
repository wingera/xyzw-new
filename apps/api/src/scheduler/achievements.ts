import { gameTableVersion, readGameTable } from "../config/gameTables.js";
import { z } from "zod";
import type { Send } from "../modules/game/actions.js";
import { secureTransport, type HttpTransport } from "../infrastructure/transport.js";

const positive = z.int().positive();
const step = z.object({
  id: positive,
  AchievementId: positive.max(10000),
  completeValue: positive,
});
const steps = z
  .array(step)
  .min(1)
  .max(5000)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length);
const table = z.object({
  AchievementTaskList: z.union([
    steps,
    z.record(z.string(), step).transform(Object.values).pipe(steps),
  ]),
});
const state = z.object({
  role: z.object({
    achievement: z.record(
      z.string().regex(/^\d{1,5}$/),
      z.object({
        lastClaimId: z.int().nonnegative(),
        completeValue: z.int().nonnegative(),
      }),
    ),
  }),
});
const version = z.object({
  dataBundleVer: gameTableVersion,
});
type Definitions = Map<number, z.infer<typeof step>[]>;
let cached: { version: string; value: Promise<Definitions> } | undefined;
async function definitions(ver: string, transport: HttpTransport) {
  const config = table.parse(await readGameTable(ver, "config_ap", transport));
  const groups: Definitions = new Map();
  for (const row of config.AchievementTaskList) {
    const list = groups.get(row.AchievementId) ?? [];
    const prev = list.at(-1);
    if (
      prev &&
      (row.AchievementId === 14
        ? prev.completeValue < row.completeValue
        : prev.completeValue > row.completeValue)
    )
      throw new Error("Ambiguous achievement order");
    list.push(row);
    groups.set(row.AchievementId, list);
  }
  return groups;
}
export async function claimAchievements(
  send: Send,
  initial: unknown,
  enabled: () => boolean,
  reserve: () => boolean,
  log: (message: string, level?: "warn") => void,
  transport: HttpTransport = secureTransport,
) {
  const status = state.safeParse(initial).data?.role.achievement;
  if (!status) {
    log("缺少成就进度，跳过 other.claimAchievements", "warn");
    return;
  }
  if (!Object.keys(status).length) return;
  const ver = version.safeParse(await send("system_getdatabundlever")).data
    ?.dataBundleVer;
  if (!ver) {
    log("缺少配置版本，跳过 other.claimAchievements", "warn");
    return;
  }
  let groups: Definitions;
  try {
    if (transport !== secureTransport)
      groups = await definitions(ver, transport);
    else {
      if (cached?.version !== ver)
        cached = { version: ver, value: definitions(ver, transport) };
      groups = await cached.value;
    }
  } catch {
    if (cached?.version === ver) cached = undefined;
    log("成就配置不可用，跳过 other.claimAchievements", "warn");
    return;
  }
  let confirmed = 0;
  let progress = state.parse(await send("role_getroleinfo")).role.achievement;
  for (const [achievementId, list] of groups) {
    while (confirmed < 20 && enabled()) {
      const current = progress[achievementId];
      if (!current) break;
      const index =
        current.lastClaimId === 0
          ? -1
          : list.findIndex((s) => s.id === current.lastClaimId);
      if (current.lastClaimId !== 0 && index < 0) break;
      const next = list[index + 1];
      if (!next) break;
      if (
        achievementId === 14
          ? current.completeValue === 0 ||
            current.completeValue > next.completeValue
          : current.completeValue < next.completeValue
      )
        break;
      if (!confirmed && !reserve()) return;
      await send("task_claimachievement", { achievementId });
      progress = state.parse(await send("role_getroleinfo")).role.achievement;
      if (progress[achievementId]?.lastClaimId !== next.id)
        throw new Error("Achievement claim was not confirmed");
      confirmed++;
    }
  }
  log(`成就领奖回读确认 ${confirmed} 项`);
}
