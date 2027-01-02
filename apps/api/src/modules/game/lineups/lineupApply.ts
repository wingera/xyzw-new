import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  LineupInterruptionSchema,
  type ApplyLineupRequest,
  type LineupExecutionProgress,
  type LineupAssetDiff,
  type LineupStep,
} from "@xyzw/contracts";
import { ApiError } from "../../../core/errors.js";
import type { Send } from "../../../core/gameCommand.js";
import { applyLineup, same } from "./lineups.js";
import { readLineupAssets } from "./lineupAssets.js";
import {
  reviewLineup,
  stale,
  moveKey,
  crystalKey,
  quenchKey,
  type Target,
} from "./lineupReview.js";

function rowKey(row: LineupAssetDiff) {
  if (row.field === "fish" || row.field === "pearls")
    return moveKey(row.heroId);
  if (row.field === "crystal") return crystalKey(row.heroId);
  if (row.field === "quench") return quenchKey(row.heroId, row.part);
  return row.field === "toyId" ? moveKey() : "compare-only";
}

export async function applyReviewedLineup(
  send: Send,
  target: Target,
  input: ApplyLineupRequest,
  reportProgress?: (progress: LineupExecutionProgress) => void,
) {
  const { snapshot } = target;
  const { expected, preview, restoreAssets = false } = input;
  const read = async () => {
    const observation = await readLineupAssets(send);
    return { state: observation.state, ...reviewLineup(target, observation) };
  };
  const before = await read();
  if (
    !isDeepStrictEqual(before.review.current, expected) ||
    preview.previewHash !== before.previewHash
  )
    throw stale("预览后卡槽或资产已变化，请重新预览并确认");
  if (!before.review.canApply)
    throw stale("目标武将缺失或无法核验，不能应用该阵容");
  const confirmed: LineupStep[] = [];
  const remaining: LineupStep[] = [];
  let unconfirmed: LineupStep | null = null;
  const report = () => reportProgress?.({
    confirmed: confirmed.slice(),
    remaining: remaining.slice(),
    unconfirmed,
  });
  const progress = {
    plan(steps: LineupStep[]) {
      remaining.push(...steps);
      if (restoreAssets)
        remaining.push(...before.moves.map((move) => move.step));
      report();
    },
    begin() {
      const next = remaining.shift();
      if (!next || unconfirmed) throw new Error("Unexpected lineup step");
      unconfirmed = next;
      report();
    },
    confirm() {
      if (!unconfirmed) throw new Error("Missing lineup step");
      confirmed.push(unconfirmed);
      unconfirmed = null;
      report();
    },
  };
  try {
    await applyLineup(
      send,
      snapshot,
      expected,
      before.review.active,
      progress,
    );
    const afterPlacement = async () => {
      const observed = await read();
      if (
        observed.state.active !== snapshot.teamId ||
        !same(observed.review.current, snapshot)
      )
        throw stale("应用期间卡槽或站位已变化，已停止，请重新读取");
      return observed;
    };
    let observed = await afterPlacement();
    const attempted = new Set<string>();
    let failed = false;
    if (restoreAssets) {
      // A later read may invalidate a planned move but never adds a new one.
      for (const move of before.moves) {
        const changesFace =
          move.command === "trump_change" ||
          move.command === "equipment_changequench";
        if (!observed.moves.some((m) => isDeepStrictEqual(m, move))) {
          if (changesFace)
            throw stale("资产双面或角色身份已变化，请重新预览");
          failed = true;
          break;
        }
        progress.begin();
        const result = await send(move.command, move.payload);
        if (changesFace)
          z.object({ success: z.literal(true).optional() }).parse(result);
        attempted.add(move.key);
        observed = await afterPlacement();
        const unverified = observed.review.assets.filter(
          (row) => attempted.has(rowKey(row)) && row.status !== "matched",
        );
        if (unverified.length) {
          if (unverified.some(({ field }) => field === "crystal" || field === "quench"))
            throw new ApiError(502, "PROTOCOL_ERROR", "资产切面回读结果未确认");
          failed = true;
          break;
        }
        progress.confirm();
      }
    }
    const { state, review } = observed;
    for (const row of review.assets) {
      const key = rowKey(row);
      row.attempted = attempted.has(key);
      if (row.status === "matched") continue;
      if (row.attempted) row.reason = "readback_failed";
      else if (row.reason === "ready")
        row.reason = !restoreAssets
          ? "not_requested"
          : failed
            ? "stopped"
            : "not_previewed";
      row.operation = "none";
    }
    const assetChecks = review.assets.map((row) => ({
      ...("heroId" in row && { heroId: row.heroId }),
      ...(row.field === "quench" && { part: row.part }),
      field: row.field,
      status: row.status,
    }));
    return { ...state, review, assetChecks };
  } catch (error) {
    if (!confirmed.length && !unconfirmed) throw error;
    if (error instanceof ApiError && ![409, 502].includes(error.statusCode))
      throw error;
    const stale = error instanceof ApiError && error.statusCode === 409;
    const detail = LineupInterruptionSchema.parse({
      kind: "lineup_interrupted",
      roleId: target.roleId,
      lineupId: target.id,
      updatedAt: target.updatedAt,
      teamId: snapshot.teamId,
      confirmed,
      unconfirmed,
      remaining,
    });
    throw new ApiError(
      stale ? 409 : 502,
      stale ? "CONFLICT" : "PROTOCOL_ERROR",
      "阵容应用中止，已有操作可能生效，请重新读取卡槽与资产后再预览",
      [detail],
    );
  }
}
