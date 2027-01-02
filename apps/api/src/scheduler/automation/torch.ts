import { z } from "zod";
import {
  TorchPreviewSchema,
  type TorchPreview,
  type PushTorch,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import type { Send } from "../../core/gameCommand.js";
import { PushStopped } from "../../modules/game/pushLineups.js";
import { readAutomation } from "../../modules/roles/automationApproval.js";
import { iso } from "../../core/time.js";
import { hasVerifiedPrices, type Definitions } from "../../config/gameRules.js";
import { inspector, quantity, type Inspect } from "./inspect.js";
import { attempted, reserveOnce } from "./reservation.js";

const types = { 1008: [1, 600], 1009: [50, 1200], 1010: [100, 1800] } as const;
const key = "push.torch";
async function inspect(
  db: Db,
  roleId: string,
  ctx: Inspect,
  itemId: PushTorch["itemId"],
): Promise<TorchPreview> {
  const [minimum, durationSeconds] = types[itemId];
  const activeSeconds = ctx.role.autoClickTime ?? null;
  const level = z.int().positive().parse(ctx.role.levelId);
  let stock: number | null = null;
  try {
    stock = quantity(ctx.role, itemId);
  } catch {
    /* Unreported inventory is unknown. */
  }
  let status: TorchPreview["status"] = "incomplete";
  if (attempted(db, roleId, key, ctx.date)) status = "attempted";
  else if (activeSeconds !== null && activeSeconds > 0) status = "active";
  else if (level < minimum) status = "locked";
  else if (stock === 0) status = "empty";
  else if (
    stock !== null &&
    activeSeconds === 0 &&
    ctx.role.autoClickType !== undefined &&
    hasVerifiedPrices(
      (await ctx.rules().catch(() => undefined))?.COMMIT_ID ?? "",
    )
  )
    status = "ready";
  return TorchPreviewSchema.parse({
    roleId,
    itemId,
    checkedAt: iso(ctx.now),
    level,
    stock,
    activeSeconds,
    durationSeconds,
    status,
  });
}
export async function previewTorch(
  db: Db,
  role: Role,
  send: Send,
  definitions: Definitions,
  itemId: PushTorch["itemId"],
) {
  const initial = await send("role_getroleinfo");
  const state = readAutomation(db, role);
  const ctx = await inspector(
    send,
    definitions,
    state.values,
    state.approval.gameRoleId,
  )(initial);
  return inspect(db, role.id, ctx, itemId);
}
export function torchSession(
  db: Db,
  role: Role,
  send: Send,
  definitions: Definitions,
  log: (message: string) => void,
) {
  const initial = readAutomation(db, role),
    option = initial.approval.options[key];
  if (!option || !initial.approval.gameRoleId) return;
  const { itemId } = option;
  const view = inspector(
    send,
    definitions,
    initial.values,
    initial.approval.gameRoleId,
  );
  const verify = () => {
    const current = readAutomation(db, role);
    if (
      current.binding !== initial.binding ||
      current.approval.updatedAt !== initial.approval.updatedAt ||
      current.approval.options[key]?.itemId !== itemId
    )
      throw new PushStopped("火把设置或角色身份已变化，已停止推图");
  };
  return async (level: number, checkLineups: () => void) => {
    verify();
    const before = await view();
    const quote = await inspect(db, role.id, before, itemId);
    verify();
    if (quote.status !== "ready" || quote.stock === null) {
      log(
        "本轮不使用火把，" +
          {
            active: "已有生效中的火把",
            empty: "库存不足",
            locked: "当前关卡未解锁",
            attempted: "今日已经尝试",
            incomplete: "无法核实库存或版本",
            ready: "库存未知",
          }[quote.status],
      );
      return false;
    }
    if (quote.level !== level || Date.now() - before.now > 30000)
      throw new PushStopped("火把核对期间关卡或时间已变化");
    checkLineups();
    if (!reserveOnce(db, role.id, key, before.date))
      throw new PushStopped("已跨日或今日已尝试使用火把");
    let acknowledged = true;
    try {
      const response = z
        .object({ success: z.boolean().optional() })
        .parse(await send("item_consume", { itemId, quantity: 1 }));
      acknowledged = response.success !== false;
    } catch {
      acknowledged = false;
    }
    let confirmed = false;
    try {
      const after = await view();
      const remaining = after.role.autoClickTime;
      const elapsed = Math.ceil((Date.now() - before.now) / 1000);
      confirmed =
        after.date === before.date &&
        after.role.dailyTask.dailyTime === before.role.dailyTask.dailyTime &&
        after.role.levelId === level &&
        after.role.autoClickType === itemId &&
        quantity(after.role, itemId) === quote.stock - 1 &&
        remaining !== undefined &&
        remaining > 0 &&
        remaining <= quote.durationSeconds &&
        remaining >= quote.durationSeconds - elapsed - 2;
    } catch {
      /* Never retry a consume when the authoritative read fails. */
    }
    if (!confirmed)
      throw new PushStopped(
        "火把下发后状态未确认，已停止推图，请核对库存和有效期",
      );
    log("已回读确认使用一支火把，编号 " + itemId);
    if (!acknowledged)
      throw new PushStopped("火把已生效，但原回执丢失，已停止推图");
    verify();
    checkLineups();
    return true;
  };
}
