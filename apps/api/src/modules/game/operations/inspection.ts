import { createHash } from "node:crypto";
import { z } from "zod";
import { matchesGameOperation } from "@xyzw/contracts";
import type {
  GameOperation,
  GameOperationBlockedReasonSchema,
  GameOperationChange,
  GameOperationCost,
  GameOperationReady,
} from "@xyzw/contracts";
import {
  operationBalance,
  type OperationActor,
  type RoleOperationRequest,
} from "@xyzw/protocol";
import { iso } from "../../../core/time.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import type { OperationRules } from "./rules.js";

export class Blocked extends Error {
  constructor(
    readonly reason: z.infer<typeof GameOperationBlockedReasonSchema>,
    message: string,
  ) {
    super(message);
  }
}
export function requireState(
  condition: unknown,
  message = "当前资料不足，无法安全核实操作对象",
): asserts condition {
  if (!condition) throw new Blocked("incomplete", message);
}
export function eligible(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new Blocked("not_eligible", message);
}
export function unoccupied(condition: unknown): asserts condition {
  if (!condition)
    throw new Blocked("occupied", "目标已被占用，请先核对当前绑定");
}
export function checkBalance(
  actor: OperationActor,
  currency: GameOperationCost["currency"],
  itemId: number | null,
  amount: number,
) {
  z.int().positive().parse(amount);
  const balance = operationBalance(actor, currency, itemId);
  if (balance >= amount) return balance;
  const label =
    currency === "gold"
      ? "金币"
      : currency === "diamond"
        ? "金砖"
        : currency === "pearl_skill"
          ? `鱼珠技能 #${itemId}`
          : itemId === 1003
            ? "进阶石"
            : `道具 #${itemId}`;
  throw new Blocked(
    "insufficient_balance",
    `${label}库存不足，需要 ${amount}，现有 ${balance}，还差 ${amount - balance}。`,
  );
}
export const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type Plan = {
  request: RoleOperationRequest;
  scope: string;
  fingerprint: string;
  changes: GameOperationChange[];
  costs: GameOperationCost[];
  validUntil: number;
};

// Pin invariant identity fields across both reads. Mutable preconditions are
// compared again immediately before the one write, but may change afterwards.
export class Inspection {
  readonly date: string;
  readonly changes: GameOperationChange[] = [];
  readonly costs: GameOperationCost[] = [];
  private readonly invariants: unknown[] = [];
  private readonly conditions: unknown[] = [];
  validUntil: number;
  constructor(
    readonly actor: OperationActor,
    readonly rules: OperationRules,
    readonly operation: GameOperation,
    readonly now: number,
    readonly previous?: GameOperationReady,
  ) {
    this.date = shanghaiDay(now);
    this.validUntil = Date.parse(this.date + "T00:00:00+08:00") + 86400000;
    this.pin(this.date, actor.roleId);
  }
  get after() {
    return !!this.previous;
  }
  pin(...values: unknown[]) {
    this.invariants.push(...values);
  }
  watch(...values: unknown[]) {
    this.conditions.push(...values);
  }
  until(end: number) {
    eligible(end > this.now, "活动已结束");
    this.validUntil = Math.min(this.validUntil, end);
  }
  change(
    key: string,
    label: string,
    before: number | string,
    expected: number | string | null,
  ) {
    this.changes.push({
      key,
      label,
      before: String(before),
      expected: expected === null ? null : String(expected),
    });
  }
  cost(
    currency: GameOperationCost["currency"],
    itemId: number | null,
    amount: number,
    allowFree = false,
  ) {
    if (this.after || amount === 0) return;
    const balance = checkBalance(this.actor, currency, itemId, amount);
    this.costs.push({ currency, itemId, amount, allowFree, balance });
  }
  plan(request: RoleOperationRequest): Plan {
    if (!this.after && !this.changes.some((c) => c.before !== c.expected))
      throw new Blocked("unchanged", "当前状态已满足目标，无需再次执行");
    const scope = fingerprint(this.invariants);
    return {
      request,
      scope,
      fingerprint: fingerprint([
        scope,
        this.conditions,
        this.changes,
        this.costs,
        request,
        this.validUntil,
      ]),
      changes: this.changes,
      costs: this.costs,
      validUntil: this.validUntil,
    };
  }
  evidence(scope: string) {
    const previous = this.previous;
    if (!previous) throw new Error("Missing confirmation");
    const values = previous.changes.map((change) => {
      const observed = this.changes.find((c) => change.key === c.key);
      requireState(observed);
      return observed.before;
    });
    const balances = previous.costs.map((c) =>
      operationBalance(this.actor, c.currency, c.itemId),
    );
    const matches =
      fingerprint(this.invariants) === scope &&
      this.changes.length === previous.changes.length &&
      matchesGameOperation(previous, values, balances);
    return { values, balances, matches, checkedAt: iso() };
  }
}
