import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  LineupApplicationReceiptSchema,
  type ConfirmLineupApplication,
  type LineupApplicationReceipt,
  type LineupExecutionProgress,
} from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { lineupApplications } from "../../../db/schema/game.js";
import { iso } from "../../../core/time.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";

type Teams = NonNullable<LineupApplicationReceipt["result"]>;

export function createLineupApplications(db: Db) {
  const where = (roleId: string, requestId: string) => and(
    eq(lineupApplications.roleId, roleId),
    eq(lineupApplications.requestId, requestId),
  );
  function read(roleId: string, requestId: string) {
    const row = db.select().from(lineupApplications).where(where(roleId, requestId)).get();
    if (!row) throw missing();
    return row;
  }
  function save(candidate: LineupApplicationReceipt) {
    const receipt = LineupApplicationReceiptSchema.parse(candidate);
    const changed = db.update(lineupApplications)
      .set({ receipt, pending: receipt.status === "pending" })
      .where(where(receipt.roleId, receipt.requestId))
      .run();
    if (!changed.changes) throw missing();
    return receipt;
  }
  function finish(
    receipt: LineupApplicationReceipt,
    result: Teams | null,
    failure: LineupApplicationReceipt["failure"],
  ) {
    const { confirmed, unconfirmed, remaining } = receipt.progress;
    return save({
      ...receipt,
      finishedAt: iso(Math.max(Date.now(), Date.parse(receipt.createdAt))),
      status: result
        ? (unconfirmed || remaining.length ? "unconfirmed" : "applied")
        : (unconfirmed || confirmed.length ? "unconfirmed" : "rejected"),
      result,
      failure,
    });
  }
  for (const { receipt } of db.select({ receipt: lineupApplications.receipt })
    .from(lineupApplications).where(eq(lineupApplications.pending, true)).all())
    finish(receipt, null, { status: 502, code: "PROTOCOL_ERROR" });

  return {
    get(roleId: string, requestId: string) {
      return read(roleId, requestId).receipt;
    },
    async submit(
      roleId: string,
      lineupId: string,
      { requestId, expected, preview, restoreAssets = false }: ConfirmLineupApplication,
      execute: (report: (progress: LineupExecutionProgress) => void) => Promise<Teams>,
    ) {
      const inputSignature = createHash("sha256")
        .update(JSON.stringify([lineupId, expected, preview, restoreAssets]))
        .digest("hex");
      let receipt = LineupApplicationReceiptSchema.parse({
        roleId,
        lineupId,
        requestId,
        updatedAt: preview.expectedUpdatedAt,
        teamId: expected.teamId,
        restoreAssets,
        createdAt: iso(),
        finishedAt: null,
        status: "pending",
        progress: { confirmed: [], unconfirmed: null, remaining: [] },
        result: null,
        failure: null,
      });
      const reservation = db.insert(lineupApplications)
        .values({ roleId, requestId, inputSignature, pending: true, receipt })
        .onConflictDoNothing().run();
      if (!reservation.changes) {
        const prior = read(roleId, requestId);
        if (prior.inputSignature !== inputSignature) throw conflict();
        return prior.receipt;
      }
      let result: Teams;
      try {
        result = await execute((progress) => {
          receipt = save({ ...receipt, progress });
        });
      } catch (error) {
        return finish(receipt, null, error instanceof ApiError
          ? { status: error.statusCode, code: error.code }
          : { status: 500, code: "INTERNAL_ERROR" });
      }
      return finish(receipt, result, null);
    },
  };
}
