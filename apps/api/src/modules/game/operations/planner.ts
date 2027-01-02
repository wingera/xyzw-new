import { eq } from "drizzle-orm";
import { type GameOperation, type GameOperationReady } from "@xyzw/contracts";
import {
  parseOperationActor,
  roleOperationCommands,
  type RoleOperationRequest,
} from "@xyzw/protocol";
import type { Db } from "../../../db/client.js";
import { scannedRoles } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { ApiError, conflict } from "../../../core/errors.js";
import { readAutomation } from "../../roles/automationApproval.js";
import {
  checkLoginServer,
  checkProfileServer,
  readLoginServer,
  readProfileRoleId,
} from "../../wechat/direct.js";
import type { Send } from "../../../core/gameCommand.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import { equipmentOperation } from "./equipment.js";
import { growthOperation } from "./growth.js";
import { eventOperation } from "./events.js";
import { researchOperation } from "./research.js";
import { Inspection, Blocked } from "./inspection.js";
import {
  operationVersion,
  RulesUnavailable,
  type OperationRulesLoader,
  type OperationRules,
} from "./rules.js";

async function select(
  ctx: Inspection,
  send: Send,
): Promise<RoleOperationRequest> {
  const op = ctx.operation;
  switch (op.kind) {
    case "artifact.unload":
    case "equipment.switchQuench":
    case "equipment.cancelEnchant":
    case "equipment.enchant":
    case "crystal.switch":
    case "pearl.unloadSkill":
    case "pearl.exchangeSkill":
    case "pearl.replaceSkill":
      return equipmentOperation(ctx, op);
    case "hero.rebirth":
    case "hero.exchange":
    case "hero.setLevels":
    case "hero.upgradeLevel":
    case "hero.upgradeOrder":
    case "hero.upgradeStar":
    case "book.upgrade":
      return growthOperation(ctx, op);
    case "research.reset":
    case "research.upgrade":
      return researchOperation(ctx, op);
    case "camp.replaceReward":
    case "tower.buyEnergy":
    case "tower.claimTask":
    case "tower.claimPrivilege":
    case "merge.auto":
    case "merge.claimCost":
      return eventOperation(ctx, op, send);
    default: {
      const exhaustive: never = op;
      throw new Error("Unknown operation " + String(exhaustive));
    }
  }
}
export function operationBinding(db: Db, role: Role, id: string) {
  const { binding, approval } = readAutomation(db, role);
  if (approval.gameRoleId !== id) throw conflict();
  return binding;
}
export async function operationProfile(db: Db, role: Role, send: Send) {
  const data = await send("role_getroleinfo");
  const actor = parseOperationActor(data);
  const id = actor.roleId;
  if (readProfileRoleId(data) !== id || !/^[1-9]\d{0,30}$/.test(id))
    throw new ApiError(502, "PROTOCOL_ERROR", "无法核实当前游戏角色");
  const scan = db
    .select()
    .from(scannedRoles)
    .where(eq(scannedRoles.roleId, role.id))
    .get();
  const binding = operationBinding(db, role, id);
  const explicit = readLoginServer(actor);
  const reported = explicit === undefined ? readLoginServer(data) : explicit;
  if (reported === null)
    throw new ApiError(502, "PROTOCOL_ERROR", "当前区服字段冲突");
  // This is a live role profile, which may identify a merged host rather
  // than the original login server. Never relax an explicit slot or role ID.
  if (scan) {
    if (scan.gameRoleId !== id) throw conflict();
    checkProfileServer(data, scan.serverId, true);
  } else if (reported !== undefined) {
    checkLoginServer(data, reported);
  }
  return { actor, server: scan?.serverId ?? reported, reported, binding };
}
export async function inspectOperation(
  db: Db,
  role: Role,
  operation: GameOperation,
  send: Send,
  load: OperationRulesLoader,
  previous?: GameOperationReady,
) {
  const now = Date.now();
  let version: string | null = null,
    rules: OperationRules = {},
    unavailable = false;
  try {
    version = await operationVersion(operation.kind, send);
    rules = await load(operation.kind, version);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    unavailable = true;
  }
  // Read the live profile after loading any public tables. Never use the
  // workbench's profile cache as proof of inventory or asset ownership.
  const { actor, server, reported, binding } = await operationProfile(db, role, send);
  const id = actor.roleId;
  const context = {
    roleId: role.id,
    gameRoleId: id,
    operation,
    configVersion: version,
    binding,
  };
  if (
    previous &&
    (previous.gameRoleId !== id ||
      previous.configVersion !== version ||
      shanghaiDay(Date.parse(previous.checkedAt)) !== shanghaiDay(now))
  )
    throw conflict();
  const ctx = new Inspection(actor, rules, operation, now, previous);
  ctx.pin(version, server ?? null);
  if (reported !== server) ctx.pin("profileServer", reported ?? null);
  try {
    if (unavailable) throw new RulesUnavailable();
    const request = await select(ctx, send);
    roleOperationCommands[request.command].payload.parse(request.payload);
    const plan = ctx.plan(request);
    if (
      Date.now() >= plan.validUntil ||
      Date.now() - now > 30000 ||
      operationBinding(db, role, id) !== binding
    )
      throw conflict();
    return { ...context, ctx, plan };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (previous) throw conflict();
    if (error instanceof Blocked) return { ...context, blocked: error };
    if (error instanceof RulesUnavailable)
      return {
        ...context,
        blocked: new Blocked(
          "config_unavailable",
          "无法核实当前游戏版本的价格、活动或等级表",
        ),
      };
    if (error instanceof Error) {
      return {
        ...context,
        blocked: new Blocked(
          "incomplete",
          "当前角色、活动或资产资料不完整，未下发操作",
        ),
      };
    }
    throw error;
  }
}
