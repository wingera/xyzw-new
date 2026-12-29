import { z } from "zod";
import type { AutomationExpense, RoleSettingValues } from "@xyzw/contracts";
import {
  automationReadNames,
  type AutomationReadName,
  type CommandName,
} from "@xyzw/protocol";
import type { Send } from "../../modules/game/actions.js";
import { shanghaiDay } from "../../modules/game/reports.js";
import { readLoginRoleId } from "../../modules/wechat/direct.js";
import {
  dataVersion,
  id,
  midnight,
  numericId,
  uint,
  type Definitions,
  type Rules,
} from "./definitions.js";

const dayMs = 86400000;
export const dayNumber = (ms: number) =>
  shanghaiDay(ms).slice(2).replaceAll("-", "");
export const weekStart = (ms: number) =>
  midnight(shanghaiDay(ms).replaceAll("-", "/")) -
  ((new Date(ms + 28800000).getUTCDay() + 6) % 7) * dayMs;
const fields = z.record(z.string(), z.unknown());
const actor = z.object({
  roleId: numericId,
  id: numericId.optional(),
  legionId: z.unknown().optional(),
  autoClickType: uint.optional(),
  autoClickTime: uint.optional(),
  levelId: uint.optional(),
  lord: z.object({ level: uint }).optional(),
  // BON date values are already decoded to Date. Keep numeric seconds and
  // milliseconds unchanged for the existing account-age checks.
  createAt: z
    .union([uint, z.date().transform((date) => date.getTime()).pipe(uint)])
    .optional(),
  dailyTask: z.object({
    dailyTime: id.max(253402300799),
    complete: fields.optional(),
  }),
  diamond: uint.optional(),
  items: fields.optional(),
  statistics: fields.optional(),
  statisticsTime: fields.optional(),
  study: z.unknown().optional(),
  hangUp: z.unknown().optional(),
});
export type Actor = z.infer<typeof actor>;
export class MissingEvidence extends Error {}
export function requireEvidence<T>(value: T | null | undefined): T {
  if (value == null) throw new MissingEvidence();
  return value;
}
export function check(condition: unknown): asserts condition {
  if (!condition) throw new MissingEvidence();
}
const inventoryItem = z.union([
  uint,
  z.object({
    quantity: uint,
    id: uint.optional(),
    itemId: uint.optional(),
    count: uint.optional(),
    num: uint.optional(),
  }),
]);
export function quantity(role: Actor, itemId: number) {
  const item = inventoryItem.parse(role.items?.[itemId]);
  if (typeof item === "number") return item;
  check(
    [item.id, item.itemId].every((id) => id === undefined || id === itemId) &&
      [item.count, item.num].every(
        (n) => n === undefined || n === item.quantity,
      ),
  );
  return item.quantity;
}
export function expense(
  role: Actor,
  itemId: number | null,
  amount: number,
): AutomationExpense {
  return {
    currency: itemId === null ? "diamond" : "item",
    itemId,
    amount: id.parse(amount),
    balance:
      itemId === null ? uint.parse(role.diamond) : quantity(role, itemId),
  };
}
// These extra checks are for planning only, never for credential renewal.
type InspectionRead = AutomationReadName | "apex_getguesslist";
export type Inspect = {
  now: number;
  date: string;
  day: string;
  midnight: number;
  week: number;
  role: Actor;
  values: RoleSettingValues;
  cheerLegionId?: string;
  read: (
    command: InspectionRead,
    payload?: Record<string, unknown>,
  ) => Promise<unknown>;
  rules: () => Promise<Rules>;
};
export type Work = {
  command: CommandName;
  payload?: Record<string, unknown>;
  validUntil?: number;
  fingerprint?: string;
  verify: (after: Inspect) => Promise<boolean> | boolean;
};
export type Plan = {
  reason: string;
  gate?: boolean;
  expense?: AutomationExpense;
  legionId?: string;
  work?: Work;
};
export function skip(reason: string): Plan {
  return { reason };
}

// The planning code receives only the read-only view. Each mutation and each
// readback gets a fresh view, with no responses shared across game sessions.
export function inspector(
  send: Send,
  definitions: Definitions,
  values: RoleSettingValues,
  expected: string | null,
  cheerLegionId?: string,
) {
  const allowed = new Set<InspectionRead>([
    ...automationReadNames,
    "apex_getguesslist",
  ]);
  let rules: Promise<Rules> | undefined;
  let identity = expected;
  return async (initial?: unknown): Promise<Inspect> => {
    const now = Date.now(),
      date = shanghaiDay(now).replaceAll("-", "/");
    const reads = new Map<string, Promise<unknown>>();
    function read(command: InspectionRead, payload?: Record<string, unknown>) {
      if (!allowed.has(command)) throw new Error("Unexpected automation read");
      const tag = command + JSON.stringify(payload ?? {});
      const existing = reads.get(tag);
      if (existing) return existing;
      const pending = send(command, payload);
      reads.set(tag, pending);
      return pending;
    }
    const raw = initial ?? (await read("role_getroleinfo"));
    const { role } = z.object({ role: actor }).parse(raw);
    if (
      readLoginRoleId(raw) !== role.roleId ||
      (role.id && role.roleId !== role.id) ||
      (identity && identity !== role.roleId)
    )
      throw new Error("Automation identity changed");
    if (
      shanghaiDay(role.dailyTask.dailyTime * 1000) !== shanghaiDay(now) ||
      role.dailyTask.dailyTime > Math.floor(Date.now() / 1000) ||
      shanghaiDay(now) !== shanghaiDay()
    )
      throw new Error("Automation day changed");
    identity = role.roleId;
    return {
      now,
      date,
      day: dayNumber(now),
      midnight: midnight(date),
      week: weekStart(now),
      role,
      values,
      cheerLegionId,
      read,
      rules: () =>
        (rules ??= read("system_getdatabundlever")
          .then((raw) => definitions(dataVersion.parse(raw).dataBundleVer))
          .catch(() => {
            throw new MissingEvidence();
          })),
    };
  };
}
