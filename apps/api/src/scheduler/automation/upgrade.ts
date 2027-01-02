import { z } from "zod";
import { id, table, uint } from "../../config/gameRules.js";
import {
  check,
  expense,
  quantity,
  skip,
  type Inspect,
  type Plan,
  type Work,
} from "./inspect.js";

const level = z.object({ id, cost: id });
export function upgrade(
  ctx: Inspect,
  config: unknown,
  current: number,
  itemId: number,
  command: Extract<
    Work["command"],
    "club_upgradelevel" | "activity_upgradequenchcarnivallevel"
  >,
  readLevel: (ctx: Inspect) => Promise<number>,
): Plan {
  const levels = table(config, level);
  check(levels.every((l, i) => l.id === i + 1) && current <= levels.length);
  const wallet = quantity(ctx.role, itemId);
  let to = current,
    cost = 0;
  // The command has no count parameter. The client previews the full number
  // of affordable levels, so a cap below that total must block the entire call.
  for (const row of levels.slice(current)) {
    if (wallet - cost < row.cost) break;
    cost += row.cost;
    to++;
  }
  if (to === current)
    return skip(
      to === levels.length ? "已达到已知最高等级" : "当前材料不足以升级",
    );
  return {
    reason: `预计从 ${current} 级升至 ${to} 级`,
    expense: expense(ctx.role, itemId, cost),
    work: {
      command,
      verify: async (after) =>
        (await readLevel(after)) === to &&
        quantity(after.role, itemId) === wallet - cost,
    },
  };
}
export function jadeLevels(source: unknown) {
  let total = 0;
  return Object.fromEntries(
    table(source, level.extend({ stage: id })).map((row) => {
      total += row.cost;
      check(row.stage === total);
      return [row.id, row];
    }),
  );
}
export const currentLevel = uint.max(1000);
