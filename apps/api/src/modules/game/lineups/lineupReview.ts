import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  LineupAssetDiffSchema,
  LineupPreviewSchema,
  LineupReviewSchema,
  lineupAssetResult,
  type CloudLineup,
  type LineupReview,
  type LineupStep,
  type LineupAssetDiff,
  type TeamSnapshot,
} from "@xyzw/contracts";
import { iso } from "../../../core/time.js";
import { ApiError } from "../../../core/errors.js";
import type { LineupObservation } from "./lineupAssets.js";
import { planPlacement } from "./lineups.js";

type Hero = TeamSnapshot["heroes"][number];
type Reason = LineupAssetDiff["reason"];
type Operation = LineupAssetDiff["operation"];
export type Target = Pick<CloudLineup, "id" | "updatedAt"> & {
  roleId: string;
  snapshot: TeamSnapshot;
};
export interface AssetMove {
  key: string;
  step: LineupStep;
  command:
    | "lordweapon_changedefaultweapon"
    | "artifact_load"
    | "trump_change"
    | "equipment_changequench";
  payload: Record<string, number>;
}
export const stale = (message: string) =>
  new ApiError(409, "CONFLICT", message);
export const moveKey = (heroId?: number) =>
  heroId === undefined ? "toy" : "hero-" + heroId;
export const crystalKey = (heroId: number) => "crystal-" + heroId;
export const quenchKey = (heroId: number, part: number) =>
  "quench-" + heroId + "." + part;

// Missing live metadata is not proof that an asset changed or still matches.
function compare(
  saved: unknown,
  current: unknown,
  allowExtra = false,
): LineupAssetDiff["status"] {
  if (current == null) return "unavailable";
  if (typeof saved !== "object" || saved === null)
    return isDeepStrictEqual(saved, current) ? "matched" : "different";
  if (typeof current !== "object") return "unavailable";
  const entries = Object.entries(saved);
  if (!entries.length) return "unavailable";
  const results = entries.map(([key, value]) =>
    compare(value, Reflect.get(current, key)),
  );
  if (results.includes("different")) return "different";
  if (results.includes("unavailable")) return "unavailable";
  return allowExtra || entries.length === Object.keys(current).length
    ? "matched"
    : "different";
}
const empty = (id?: number) => id === 0 || id === -1;
function assetDiff(
  field: LineupAssetDiff["field"],
  saved: unknown,
  current: unknown,
  heroId?: number,
  knownEmpty = false,
  part?: number,
) {
  const status = knownEmpty
    ? "different"
    : compare(saved, current, field === "pearls");
  return LineupAssetDiffSchema.parse({
    field,
    saved,
    current: current ?? null,
    ...(heroId !== undefined && { heroId }),
    ...(part !== undefined && { part }),
    status,
    reason:
      status === "matched"
        ? "matched"
        : status === "unavailable"
          ? "unverified"
          : "compare_only",
    operation: "none",
    attempted: false,
  });
}
function block(diff: LineupAssetDiff, reason: Reason, holderHeroId?: number) {
  diff.reason = reason;
  if (diff.status === "matched") diff.status = "unavailable";
  if (holderHeroId !== undefined) diff.holderHeroId = holderHeroId;
  if (["ambiguous", "unverified", "hero_missing"].includes(reason))
    diff.status = "unavailable";
}
function ready(diff: LineupAssetDiff, operation: Operation) {
  diff.operation = operation;
  diff.reason = "ready";
}
function inspectHero(
  obs: LineupObservation,
  saved: TeamSnapshot,
  current: TeamSnapshot,
  h: Hero,
  assets: LineupAssetDiff[],
  moves: AssetMove[],
) {
  const { role, books, slotInfo } = obs;
  const actual = current.heroes.find((x) => x.heroId === h.heroId);
  const data = actual ?? obs.heroAssets(h.heroId);
  const live = role?.heroes?.[h.heroId];
  const absent = !!role?.heroes && !live;
  for (const field of ["equip", "enchant"] as const) {
    if (h[field] === undefined) continue;
    const row = assetDiff(field, h[field], data[field], h.heroId);
    if (absent) block(row, "hero_missing");
    assets.push(row);
  }
  if (h.crystal) {
    const state = data.crystal;
    const row = assetDiff("crystal", h.crystal, state, h.heroId);
    assets.push(row);
    if (absent) block(row, "hero_missing");
    else if (
      !state ||
      !saved.crystalIdentity ||
      !isDeepStrictEqual(saved.crystalIdentity, current.crystalIdentity)
    )
      block(row, "unverified");
    else if (
      state.face !== h.crystal.face &&
      state.activeId === h.crystal.reserveId &&
      state.reserveId === h.crystal.activeId
    ) {
      ready(row, "switch_crystal");
      moves.push({
        key: crystalKey(h.heroId),
        step: {
          operation: "switch_crystal",
          heroId: h.heroId,
          crystalId: h.crystal.activeId,
          face: h.crystal.face,
        },
        command: "trump_change",
        payload: { heroId: h.heroId },
      });
    }
  }
  for (const part of [1, 2, 3, 4] as const) {
    const wanted = h.quench?.[part];
    if (!wanted) continue;
    const state = data.quench?.[part];
    const row = assetDiff("quench", wanted, state, h.heroId, false, part);
    assets.push(row);
    if (absent) block(row, "hero_missing");
    else if (
      !state ||
      !saved.quenchIdentity ||
      !isDeepStrictEqual(saved.quenchIdentity, current.quenchIdentity)
    )
      block(row, "unverified");
    else if (
      state.pairFingerprint === wanted.pairFingerprint &&
      state.face !== wanted.face
    ) {
      ready(row, "switch_quench");
      moves.push({
        key: quenchKey(h.heroId, part),
        step: {
          operation: "switch_quench",
          heroId: h.heroId,
          part,
          face: wanted.face,
        },
        command: "equipment_changequench",
        payload: { heroId: h.heroId, part },
      });
    }
  }
  const pearlId =
    actual && slotInfo?.[current.teamId]?.teamInfo[actual.position]?.pearlId;
  const fish =
    h.fish &&
    assetDiff("fish", h.fish, data.fish, h.heroId, empty(live?.artifactId));
  const pearl =
    h.pearls &&
    assetDiff("pearls", h.pearls, actual?.pearls, h.heroId, empty(pearlId));
  if (fish) assets.push(fish);
  if (pearl) assets.push(pearl);
  if (!fish && !pearl) return;
  const pair = [fish, pearl].filter((r): r is LineupAssetDiff => !!r);
  if (absent) {
    for (const row of pair) block(row, "hero_missing");
    return;
  }
  const holders = (itemId: number) => obs.holders.get(itemId) ?? [];
  const itemId = h.fish && role?.artifactBooks?.[h.fish]?.artifactId;
  if (fish && h.fish) {
    if (
      saved.heroes.some((x) => x !== h && x.fish === h.fish) ||
      (itemId && books.get(itemId) === null)
    )
      block(fish, "ambiguous");
    else if (!role?.artifactBooks || !role.heroes) block(fish, "unverified");
    else if (!role.artifactBooks[h.fish] || empty(itemId))
      block(fish, "missing");
    else if (!itemId || itemId < 1 || books.get(itemId) !== h.fish)
      block(fish, "unverified");
    else {
      const owners = holders(itemId);
      if (owners.length > 1) block(fish, "ambiguous");
      else if (owners.length && owners[0] !== h.heroId)
        block(fish, "occupied", owners[0]);
      else if (fish.status !== "matched") {
        if (
          !live ||
          live.artifactId === undefined ||
          Object.values(role.heroes).some((x) => x.artifactId === undefined)
        )
          block(fish, "unverified");
        else if (!empty(live.artifactId)) block(fish, "target_occupied");
        else if (!actual || pearlId === undefined) block(fish, "unverified");
        else if (!empty(pearlId)) block(fish, "target_occupied");
        else if (
          !role.pearlMap ||
          Object.values(role.pearlMap).some((p) => p.artifactId === undefined)
        )
          block(fish, pearl ? "pair_blocked" : "unverified");
        else if (
          Object.values(role.pearlMap).some((p) => p.artifactId === itemId)
        )
          block(fish, "occupied");
        else ready(fish, pearl ? "load_pair" : "load_fish");
      }
    }
  }
  if (pearl && h.pearls) {
    const desired = h.pearls;
    const meta = role?.pearlMap?.[desired.id];
    const existing = obs.state.items
      .flatMap((t) => t.heroes)
      .find((x) => x.heroId !== h.heroId && x.pearls?.id === desired.id);
    if (saved.heroes.some((x) => x !== h && x.pearls?.id === desired.id))
      block(pearl, "ambiguous");
    else if (existing) block(pearl, "occupied", existing.heroId);
    else if (!role?.pearlMap) block(pearl, "unverified");
    else if (!meta) block(pearl, "missing");
    else if (
      meta.artifactId &&
      meta.artifactId > 0 &&
      meta.artifactId !== live?.artifactId
    ) {
      const owners = holders(meta.artifactId);
      block(
        pearl,
        owners.length > 1 ? "ambiguous" : "occupied",
        owners.length === 1 ? owners[0] : undefined,
      );
    } else if (pearl.status !== "matched") {
      if (!actual || pearlId === undefined || meta.artifactId === undefined)
        block(pearl, "unverified");
      else if (!empty(pearlId))
        block(
          pearl,
          pearlId === desired.id ? "compare_only" : "target_occupied",
        );
      else if (!empty(meta.artifactId)) block(pearl, "occupied");
      else if (!fish || fish.status === "matched")
        block(pearl, "pair_required");
      else if (
        compare(desired, { ...meta, id: desired.id }, true) !== "matched"
      )
        block(pearl, "pair_blocked");
      else if (fish.reason !== "ready") block(pearl, "pair_blocked");
      else ready(pearl, "load_pair");
    } else if (
      !live?.artifactId ||
      live.artifactId < 1 ||
      meta.artifactId !== live.artifactId
    )
      block(pearl, "unverified");
  }
  if (!fish || fish.reason !== "ready" || !itemId) return;
  if (pearl && pearl.reason !== "ready") {
    fish.reason = "pair_blocked";
    fish.operation = "none";
    return;
  }
  moves.push({
    key: moveKey(h.heroId),
    step: { operation: h.pearls ? "load_pair" : "load_fish", heroId: h.heroId },
    command: "artifact_load",
    payload: { heroId: h.heroId, itemId, pearlId: h.pearls?.id ?? 0 },
  });
}

export function reviewLineup(target: Target, obs: LineupObservation) {
  const saved = target.snapshot;
  const current = obs.state.items.find((t) => t.teamId === saved.teamId);
  if (!current) throw stale("目标卡槽不存在或尚未解锁，请重新同步卡槽");
  const positions: LineupReview["positions"] = [
    ...new Set([...saved.heroes, ...current.heroes].map((h) => h.position)),
  ]
    .sort((a, b) => a - b)
    .map((position) => {
      const wanted =
        saved.heroes.find((h) => h.position === position)?.heroId ?? null;
      const now =
        current.heroes.find((h) => h.position === position)?.heroId ?? null;
      const status =
        wanted === now
          ? "matched"
          : wanted === null
            ? "different"
            : !obs.role?.heroes
              ? "unverified"
              : !obs.role.heroes[wanted]
                ? "hero_missing"
                : "different";
      return { position, saved: wanted, current: now, status };
    });
  const canApply =
    positions.every(
      (x) => x.status === "matched" || x.status === "different",
    ) &&
    (positions.every((x) => x.status === "matched") ||
      saved.heroes.every((h) => obs.role?.heroes?.[h.heroId]));
  const assets: LineupAssetDiff[] = [],
    moves: AssetMove[] = [];
  if (saved.toyId !== undefined) {
    const weapon = obs.slotInfo?.[current.teamId]?.weapon?.weaponId;
    const toy = assetDiff(
      "toyId",
      saved.toyId,
      current.toyId,
      undefined,
      empty(weapon),
    );
    assets.push(toy);
    if (toy.status !== "matched") {
      if (!obs.role?.lordWeapon || weapon === undefined)
        block(toy, "unverified");
      else if (
        !Object.values(obs.role.lordWeapon).some(
          (w) => w.weaponId === saved.toyId,
        )
      )
        block(toy, "missing");
      else {
        ready(toy, "switch_toy");
        moves.push({
          key: moveKey(),
          step: { operation: "switch_toy", toyId: saved.toyId },
          command: "lordweapon_changedefaultweapon",
          payload: { weaponId: saved.toyId },
        });
      }
    }
  }
  if (saved.clubTech !== undefined)
    assets.push(assetDiff("clubTech", saved.clubTech, current.clubTech));
  for (const hero of saved.heroes)
    inspectHero(obs, saved, current, hero, assets, moves);
  const assetResult = lineupAssetResult(assets);
  const fields = {
    roleId: target.roleId,
    lineupId: target.id,
    updatedAt: target.updatedAt,
    active: obs.state.active,
    saved,
    current,
    canApply,
    positions,
    assets,
    assetResult,
  };
  const review = LineupReviewSchema.parse({ ...fields, checkedAt: iso() });
  const previewHash = createHash("sha256")
    .update(JSON.stringify([fields, moves]))
    .digest("hex");
  return { review, moves, previewHash };
}
export function previewLineup(target: Target, obs: LineupObservation) {
  const { review, previewHash, moves } = reviewLineup(target, obs);
  const steps = review.canApply
    ? [
        ...planPlacement(review.active, review.current, review.saved).map(
          (p) => p.step,
        ),
        ...moves.map((m) => m.step),
      ]
    : [];
  return LineupPreviewSchema.parse({ ...review, previewHash, steps });
}
