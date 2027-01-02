import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { gameOperations } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";
import { operationBatch } from "../../task-control/operationLogs.js";
import type { Send } from "../../../core/gameCommand.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import { inspectOperation, operationBinding } from "./planner.js";
import { operationVersion, type OperationRulesLoader } from "./rules.js";

type Quote = {
  preview: c.GameOperationReady;
  family: string;
  binding: string;
  fingerprint: string;
};
type Actor = { role: Role; family: string; recheck: () => void };
type Connect = <T>(work: (send: Send) => Promise<T>) => Promise<T>;

function sameConfirmation(
  preview: c.GameOperationReady,
  input: c.GameOperationExecute,
) {
  if (!isDeepStrictEqual(input, c.confirmGameOperation(preview, true)))
    throw conflict();
}

function finish(
  db: Db,
  original: c.GameOperationReceipt,
  reason: c.GameOperationReceipt["reason"],
  evidence: c.GameOperationEvidence | null = null,
) {
  const receipt = c.GameOperationReceiptSchema.parse({
    ...original,
    finishedAt: iso(
      Math.max(
        Date.now(),
        Date.parse(original.submittedAt),
        evidence ? Date.parse(evidence.checkedAt) : 0,
      ),
    ),
    status: reason ? "unconfirmed" : "confirmed",
    reason,
    evidence,
  });
  const changed = db
    .update(gameOperations)
    .set({ pending: false, receipt })
    .where(
      and(
        eq(gameOperations.roleId, receipt.preview.roleId),
        eq(gameOperations.requestId, receipt.preview.requestId),
        eq(gameOperations.pending, true),
      ),
    )
    .run();
  if (changed.changes !== 1) throw conflict();
  return receipt;
}
export function interruptPendingOperations(db: Db) {
  // The single scheduler never reconstructs a game write after a restart.
  for (const record of db
    .select({ receipt: gameOperations.receipt })
    .from(gameOperations)
    .where(eq(gameOperations.pending, true))
    .all())
    finish(
      db,
      c.GameOperationReceiptSchema.parse(record.receipt),
      "interrupted",
    );
}
export function createOperationService(db: Db, load: OperationRulesLoader) {
  interruptPendingOperations(db);
  const previews = new Map<string, Quote>();
  const prune = () => {
    for (const [key, q] of previews)
      if (q.preview.expiresAt <= iso()) previews.delete(key);
  };
  function row(role: Role, requestId: string) {
    const record = db
      .select()
      .from(gameOperations)
      .where(
        and(
          eq(gameOperations.roleId, role.id),
          eq(gameOperations.requestId, requestId),
        ),
      )
      .get();
    if (!record) return;
    const receipt = c.GameOperationReceiptSchema.parse(record.receipt);
    if (
      receipt.preview.roleId !== role.id ||
      receipt.preview.requestId !== requestId
    )
      throw missing();
    return { ...record, receipt };
  }
  function get(role: Role, requestId: string) {
    const record = row(role, requestId);
    if (!record) throw missing();
    return record;
  }
  function recent(role: Role) {
    const rows = db
      .select({ receipt: gameOperations.receipt })
      .from(gameOperations)
      .where(eq(gameOperations.roleId, role.id))
      .orderBy(desc(gameOperations.id))
      .limit(20)
      .all();
    return c.GameOperationListSchema.parse({
      roleId: role.id,
      items: rows.map((r) => r.receipt),
    });
  }
  async function preview(
    actor: Actor,
    operation: c.GameOperation,
    connect: Connect,
  ) {
    const { role, family } = actor;
    return connect(async (send) => {
      prune();
      previews.delete(role.id);
      const quote = await inspectOperation(db, role, operation, send, load);
      actor.recheck();
      const [title, risk, notice] = c.gameOperationCatalog[operation.kind];
      const checkedAt = iso();
      const base = {
        roleId: role.id,
        gameRoleId: quote.gameRoleId,
        operation,
        checkedAt,
        title,
        risk,
        notice,
      };
      if ("blocked" in quote)
        return c.GameOperationPreviewSchema.parse({
          ...base,
          status: "blocked",
          reason: quote.blocked.reason,
          message: quote.blocked.message,
        });
      if (previews.size >= 2000)
        throw new ApiError(
          429,
          "RATE_LIMITED",
          "待确认操作较多，请稍后重新预览",
        );
      const { plan, binding } = quote;
      const preview = c.GameOperationReadySchema.parse({
        ...base,
        status: "ready",
        requestId: randomUUID(),
        expiresAt: iso(
          Math.min(Date.parse(checkedAt) + 120000, plan.validUntil),
        ),
        configVersion: quote.configVersion,
        costs: plan.costs,
        changes: plan.changes,
      });
      previews.set(role.id, {
        preview,
        binding,
        family,
        fingerprint: plan.fingerprint,
      });
      return preview;
    });
  }
  function guard(actor: Actor, quote: Quote) {
    actor.recheck();
    const { role } = actor,
      { preview } = quote;
    const now = Date.now();
    if (
      previews.get(role.id) !== quote ||
      quote.family !== actor.family ||
      now < Date.parse(preview.checkedAt) ||
      now >= Date.parse(preview.expiresAt) ||
      operationBinding(db, role, preview.gameRoleId) !== quote.binding
    )
      throw new ApiError(409, "CONFLICT", "预览已失效，请重新核对角色和操作");
  }
  async function evidence(
    role: Role,
    send: Send,
    preview: c.GameOperationReady,
    binding: string,
    scope: string,
  ) {
    if (
      operationBinding(db, role, preview.gameRoleId) !== binding ||
      shanghaiDay() !== shanghaiDay(Date.parse(preview.checkedAt))
    )
      throw conflict();
    const current = await inspectOperation(
      db,
      role,
      preview.operation,
      send,
      load,
      preview,
    );
    if (
      "blocked" in current ||
      current.binding !== binding ||
      current.plan.scope !== scope
    )
      throw conflict();
    return current.ctx.evidence(scope);
  }
  async function execute(
    actor: Actor,
    input: c.GameOperationExecute,
    connect: Connect,
    onReserved?: () => void,
  ) {
    const { role } = actor;
    const found = row(role, input.requestId);
    if (found) {
      sameConfirmation(found.receipt.preview, input);
      return found.receipt;
    }
    prune();
    const quote = previews.get(role.id);
    if (!quote) throw conflict();
    guard(actor, quote);
    const { preview, binding } = quote;
    sameConfirmation(preview, input);
    return connect(async (send) => {
      guard(actor, quote);
      const current = await inspectOperation(
        db,
        role,
        preview.operation,
        send,
        load,
      );
      guard(actor, quote);
      if (
        "blocked" in current ||
        current.binding !== binding ||
        current.configVersion !== preview.configVersion ||
        current.plan.fingerprint !== quote.fingerprint
      ) {
        previews.delete(role.id);
        throw new ApiError(
          409,
          "CONFLICT",
          "执行前状态或费用已变化，未发出操作，请重新预览",
        );
      }
      const { plan } = current;
      // A scheduled data update can happen while reading the tower or camp.
      // Pin the version again at the last asynchronous boundary before debit.
      if (
        preview.configVersion &&
        (await operationVersion(preview.operation.kind, send)) !==
          preview.configVersion
      ) {
        previews.delete(role.id);
        throw new ApiError(409, "CONFLICT", "游戏配置版本已变化，请重新预览");
      }
      guard(actor, quote);
      const pending = c.GameOperationReceiptSchema.parse({
        preview,
        submittedAt: iso(),
        finishedAt: null,
        status: "pending",
        reason: null,
        evidence: null,
      });
      const batch = operationBatch(db, role.id, undefined, preview.requestId);
      // This durable reservation must precede the first byte of the mutation.
      // The unique request ID is also the batch ID used by operation logs.
      db.transaction(
        () => {
          guard(actor, quote);
          if (
            !db
              .insert(gameOperations)
              .values({
                requestId: preview.requestId,
                roleId: role.id,
                pending: true,
                receipt: pending,
                binding,
                scope: plan.scope,
              })
              .onConflictDoNothing()
              .run().changes
          )
            throw conflict();
          // An enclosing restore must only mark a write pending once all
          // read-only checks pass, atomically with its operation reservation.
          onReserved?.();
        },
        { behavior: "immediate" },
      );
      previews.delete(role.id);
      const apply = batch.wrap(send, preview.operation.kind);
      let acknowledged = false;
      try {
        const result = await apply(plan.request.command, plan.request.payload);
        acknowledged = z
          .object({
            success: z.literal(true).optional(),
            code: z.literal(0).optional(),
            ok: z.literal(true).optional(),
            error: z.literal("").nullish(),
          })
          .safeParse(result).success;
      } catch {
        // A timeout or a disconnected client cannot prove the write failed.
      }
      let check: c.GameOperationEvidence | null = null;
      try {
        check = await evidence(role, send, preview, binding, plan.scope);
      } catch {
        // Keep the reservation and report uncertainty without retrying.
      }
      return finish(
        db,
        pending,
        !acknowledged
          ? "reply_unconfirmed"
          : !check
            ? "readback_failed"
            : !check.matches
              ? "state_mismatch"
              : null,
        check,
      );
    });
  }
  async function verify(actor: Actor, requestId: string, connect: Connect) {
    const { role } = actor;
    const { receipt, binding, scope } = get(role, requestId);
    if (receipt.status === "pending") throw conflict();
    const { preview } = receipt;
    if (
      operationBinding(db, role, preview.gameRoleId) !== binding ||
      shanghaiDay() !== shanghaiDay(Date.parse(preview.checkedAt))
    )
      throw conflict();
    return connect(async (send) => {
      const data = await evidence(role, send, preview, binding, scope);
      actor.recheck();
      return c.GameOperationVerificationSchema.parse({
        roleId: role.id,
        requestId,
        gameRoleId: preview.gameRoleId,
        evidence: data,
      });
    });
  }
  return {
    preview,
    execute,
    verify,
    recent,
    get,
    clear: () => previews.clear(),
  };
}
