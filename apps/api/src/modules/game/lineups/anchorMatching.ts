import { isDeepStrictEqual } from "node:util";
import {
  HeroEquipmentSchema,
  quenchPalette,
  type EquipmentAnchors,
  type QuenchLine,
  type TeamSnapshot,
} from "@xyzw/contracts";
import { parseLineupQuenches } from "@xyzw/protocol";
import { formatHeroLabel } from "@xyzw/shared";
import type { lineupInventory } from "../lineupAssets.js";
import { stale } from "../lineupReview.js";

type Hero = TeamSnapshot["heroes"][number];
type Inventory = ReturnType<typeof lineupInventory>;
const parts = [1, 2, 3, 4] as const;
const sides = ["primary", "secondary"] as const;

export function complete(
  equip: Hero["equip"],
): equip is NonNullable<Hero["equip"]> {
  return (
    !!equip &&
    Object.keys(equip).length === 4 &&
    parts.every((part) => {
      const e = equip[part];
      return (
        e &&
        e.level !== undefined &&
        e.quenchTimes !== undefined &&
        e.curQuenchId !== undefined &&
        e.quenchAttackExt !== undefined &&
        e.quenchDefenseExt !== undefined &&
        e.quenchHpExt !== undefined
      );
    })
  );
}

function sameLine(a: QuenchLine, b: QuenchLine) {
  return (
    a.slot === b.slot &&
    a.attrId === b.attrId &&
    a.attrNum === b.attrNum &&
    a.colorId === b.colorId
  );
}

function identifiable(line: QuenchLine) {
  return (
    (line.attrId ?? 0) > 0 && line.attrNum !== undefined && line.attrNum !== 0
  );
}

// These are conservative operating limits for XYZW. Counts and colors
// alone are not ownership evidence, even when there is only one candidate.
function compare(h: Hero, live: EquipmentAnchors, equipment: Hero["equip"]) {
  const saved = h.equipmentAnchors;
  if (!saved || !complete(h.equip) || !complete(equipment)) return;
  const palette = quenchPalette(saved);
  const distinctParts = new Set<number>();
  let red = 0,
    orange = 0,
    changed = 0,
    changedPart = 0;
  let changeLocation = "";
  for (const part of parts) {
    const a = h.equip[part]!,
      b = equipment[part]!;
    if (
      a.level !== b.level ||
      a.curQuenchId !== b.curQuenchId ||
      b.quenchTimes! < a.quenchTimes!
    )
      return;
    const before2 = saved[part]?.secondaryTimes,
      after2 = live[part]?.secondaryTimes;
    if (
      (before2 === undefined) !== (after2 === undefined) ||
      (before2 !== undefined && after2! < before2)
    )
      return;
    const primaryChanged = b.quenchTimes! > a.quenchTimes!;
    const secondaryChanged = before2 !== undefined && after2! > before2;
    let different = !isDeepStrictEqual(a, b) || secondaryChanged;
    for (const side of sides) {
      const left = saved[part]?.[side],
        right = live[part]?.[side];
      if (!left && !right) continue;
      if (!left || !right || left.length !== right.length) return;
      for (const [i, line] of left.entries()) {
        const other = right[i]!;
        if (other.slot !== line.slot) return;
        if (!sameLine(line, other)) {
          if (!(side === "primary" ? primaryChanged : secondaryChanged)) return;
          if (!identifiable(line) || !identifiable(other) || ++changed > 1)
            return;
          changeLocation = `第 ${side === "primary" ? 1 : 2} 面槽 ${line.slot}`;
          different = true;
          continue;
        }
        if (!identifiable(line) || line.colorId < palette.orange) continue;
        distinctParts.add(part);
        if (line.colorId >= palette.red) red++;
        else orange++;
      }
    }
    if (different) {
      if (changedPart || !saved[part] || (!primaryChanged && !secondaryChanged))
        return;
      changedPart = part;
    }
  }
  if (red + orange < 3 || distinctParts.size < 2) return;
  return {
    red,
    orange,
    changed,
    changedPart,
    changeLocation,
    parts: distinctParts.size,
  };
}

export function anchorSource(h: Hero, inventory: Inventory) {
  if (!h.growth || !h.equipmentAnchors || !complete(h.equip)) return;
  const matches = [];
  for (const [key, candidate] of Object.entries(inventory.role?.heroes ?? {})) {
    const id = Number(key);
    if (
      id < 101 ||
      id > 599 ||
      candidate.level !== h.growth.level ||
      candidate.order !== h.growth.order
    )
      continue;
    if (candidate.equipment && candidate.equips) continue;
    const equipment = candidate.equipment ?? candidate.equips;
    const live = parseLineupQuenches(equipment);
    if (!live) continue;
    const evidence = compare(
      h,
      live,
      HeroEquipmentSchema.safeParse(equipment).data,
    );
    if (evidence) matches.push({ id, evidence });
  }
  if (matches.length > 1) {
    const names = matches
      .slice(0, 3)
      .map((m) => formatHeroLabel(m.id))
      .join("、");
    throw stale(
      `${formatHeroLabel(h.heroId)}的洗练特征同时匹配${names}，无法唯一确认装备归属，未安排替换。`,
    );
  }
  return matches[0];
}

export function describeMatch(
  hit: NonNullable<ReturnType<typeof anchorSource>>,
) {
  const { red, orange, changed, changedPart, changeLocation, parts } =
    hit.evidence;
  const diff = changedPart
    ? `部位 ${changedPart} ${changed ? "有 1 条洗练变化（" + changeLocation + "）" : "洗练次数或加成变化"}`
    : "四件装备一致";
  return `${parts} 个部位吻合，红 ${red} 条、橙 ${orange} 条，${diff}`;
}
