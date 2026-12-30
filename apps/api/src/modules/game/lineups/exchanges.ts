import { isDeepStrictEqual } from "node:util";
import {
  HeroEquipmentSchema,
  type GameOperationReady,
  type TeamSnapshot,
} from "@xyzw/contracts";
import {
  gearIdentity,
  growthOf,
  operationHero,
  parseCurrentLineups,
  parseOperationActor,
  parseLineupQuenches,
  type OperationActor,
} from "@xyzw/protocol";
import { formatFishLabel, formatHeroLabel } from "@xyzw/shared";
import { lineupInventory, type LineupObservation } from "../lineupAssets.js";
import { stale } from "../lineupReview.js";
import { fingerprint } from "../operations/inspection.js";
import { anchorSource, complete, describeMatch } from "./anchorMatching.js";
import {
  isBasicLoadout,
  uniqueBasicSource,
  type BasicMatch,
} from "./emptyLoadout.js";

type Hero = TeamSnapshot["heroes"][number];
type Inventory = ReturnType<typeof lineupInventory>;
export type Exchange = {
  from: number;
  to: number;
  source: string;
  recipient: string;
  fish?: number;
  item?: number;
  owner?: number;
  anchor?: Hero;
  basic?: BasicMatch & { position: number };
  sourceFish?: { fish: number; item: number } | null;
  reason: string;
};

function signature(actor: OperationActor, id: number) {
  const h = operationHero(actor, id);
  const gear = gearIdentity(h);
  if (gear?.length !== 4)
    throw stale(`无法核实${formatHeroLabel(id)}的四件装备，已停止无损替换`);
  return fingerprint([
    growthOf(h),
    gear,
    HeroEquipmentSchema.parse(h.equipment ?? h.equips),
    parseLineupQuenches(h.equipment ?? h.equips),
  ]);
}

function fishHolder(inventory: Inventory, fish: number, item: number) {
  const owners = inventory.holders.get(item);
  if (inventory.books.get(item) !== fish || owners?.length !== 1) return;
  return owners[0];
}

function wornFish(inventory: Inventory, from: number, to: number) {
  const item = inventory.role?.heroes?.[from]?.artifactId;
  const fish = item && inventory.books.get(item);
  if (item != null && item <= 0) return null;
  if (!item || !fish || fishHolder(inventory, fish, item) !== from)
    throw stale(
      `${formatHeroLabel(to)}的替换来源${formatHeroLabel(from)}无法核实鱼灵归属，请重新同步`,
    );
  return { item, fish };
}

function wantedFish(saved: TeamSnapshot, h: Hero, obs: Inventory) {
  const fish = h.fish;
  if (!fish) return;
  const item = obs.role?.artifactBooks?.[fish]?.artifactId;
  if (
    !item ||
    item < 1 ||
    obs.books.get(item) !== fish ||
    (obs.holders.get(item)?.length ?? 0) > 1 ||
    saved.heroes.some((other) => other !== h && other.fish === fish)
  )
    throw stale(
      `${formatHeroLabel(h.heroId)}无法唯一匹配目标鱼灵，请核对鱼灵归属，不会自动升级`,
    );
  return { fish, item, owner: obs.holders.get(item)?.[0] };
}

function fishDifference(
  source: Exchange["sourceFish"],
  wanted: number | undefined,
) {
  const name = (id: number) => formatFishLabel(id, { includeId: false });
  if (source?.fish === wanted) return "";
  if (!wanted)
    return source
      ? `，原将带${name(source.fish)}，目标为空，若随换将转移将卸下`
      : "";
  return `，原将${source ? "带" + name(source.fish) : "无鱼灵"}，换将后核对并装配${name(wanted)}`;
}

// Never rank similar gear or select a substitute by level alone. The saved
// fish identifies one live holder, whose entire recorded set must also match.
function legacySource(saved: TeamSnapshot, h: Hero, obs: LineupObservation) {
  const fail = () =>
    stale(
      `${formatHeroLabel(h.heroId)}无法唯一匹配原武将的等级、阶数、四件装备和鱼灵，已停止无损替换，不会自动升级。`,
    );
  const fish = h.fish;
  if (
    !obs.actor ||
    !saved.restorationIdentity ||
    !fish ||
    !complete(h.equip) ||
    (h.loadout && h.loadout.fish !== fish) ||
    saved.heroes.some((other) => other !== h && other.fish === fish)
  )
    throw fail();
  const item = obs.role?.artifactBooks?.[fish]?.artifactId;
  if (!item || item < 1) throw fail();
  const id = fishHolder(obs, fish, item);
  if (
    !id ||
    id < 101 ||
    id > 599 ||
    saved.heroes.some((row) => row.heroId === id)
  )
    throw fail();
  const source = operationHero(obs.actor, id);
  if (
    !isDeepStrictEqual(growthOf(source), h.growth) ||
    !isDeepStrictEqual(obs.heroAssets(id).equip, h.equip) ||
    (h.equipmentAnchors &&
      !isDeepStrictEqual(
        obs.heroAssets(id).equipmentAnchors,
        h.equipmentAnchors,
      ))
  )
    throw fail();
  return { id, fish, item };
}

export function planExchanges(saved: TeamSnapshot, obs: LineupObservation) {
  const pairs: Exchange[] = [];
  const origins = new Map<number, number>();
  const observations: string[] = [];
  const origin = (id: number) => origins.get(id) ?? id;
  const actor = obs.actor;
  const sources = new Set<number>();
  const basicTargets: Hero[] = [];
  for (const h of saved.heroes) {
    if (!h.growth && !h.gearFingerprint) continue;
    if (!actor) throw stale("无法核对武将成长和装备归属");
    const to = h.heroId;
    let original: number;
    let fish: number | undefined,
      item: number | undefined,
      owner: number | undefined;
    let anchor: Hero | undefined;
    let sourceFish: Exchange["sourceFish"];
    let reason = "四件装备实例一致";
    if (h.gearFingerprint) {
      const matches = [...(obs.gear?.fingerprints ?? [])].filter(
        ([, fp]) => fp === h.gearFingerprint,
      );
      if (matches.length !== 1) throw stale("无法唯一定位快照中的装备组");
      original = matches[0]![0];
    } else {
      const sameGrowth = isDeepStrictEqual(
        growthOf(operationHero(actor, to)),
        h.growth,
      );
      const current = obs.heroAssets(to);
      if (
        sameGrowth &&
        (!h.equipmentAnchors ||
          (isDeepStrictEqual(h.equipmentAnchors, current.equipmentAnchors) &&
            isDeepStrictEqual(h.equip, current.equip)))
      )
        continue;
      const hit = saved.restorationIdentity && anchorSource(h, obs);
      if (hit) {
        original = hit.id;
        reason = describeMatch(hit);
        if (original === to) {
          observations.push(
            `${formatHeroLabel(to)}仍持有目标装备，${reason}。保留当前洗练。`,
          );
          continue;
        }
        if (saved.heroes.some((other) => other.heroId === original))
          throw stale(
            "洗练匹配的武将也在目标阵容中，无法可靠地分配装备，请检查配对",
          );
        anchor = h;
        if (h.loadout) {
          sourceFish = wornFish(obs, original, to);
          reason += fishDifference(sourceFish, h.fish);
        }
        if (h.fish) {
          ({ fish, item, owner } = wantedFish(saved, h, obs)!);
          if (owner && owner !== original)
            reason += `，鱼灵现由${formatHeroLabel(owner)}持有，将另行核对装配`;
          else if (!owner && !h.loadout) reason += "，鱼灵未装配，将另行核对";
        }
      } else {
        if (saved.restorationIdentity && isBasicLoadout(h)) {
          const holder = wantedFish(saved, h, obs)?.owner;
          // Reserve exact matches first. An unequipped target fish (or
          // one already on the recipient) identifies no gear donor.
          if (!holder || holder === to) {
            basicTargets.push(h);
            continue;
          }
        }
        if (!h.fish && !h.loadout && !h.pearls)
          throw stale(
            `${formatHeroLabel(to)}的快照未记录鱼灵和鱼珠是否为空，无法核实替换对象，请重新采集目标阵容`,
          );
        const holder = legacySource(saved, h, obs);
        original = holder.id;
        fish = holder.fish;
        item = holder.item;
        owner = original;
        reason = "等级、阶数、四件装备及鱼灵完全对应";
      }
    }
    if (sources.has(original))
      throw stale("多个目标指向同一套装备，已停止无损替换");
    sources.add(original);
    const from =
      [...origins].find(([, value]) => value === original)?.[0] ?? original;
    if (from === to) continue;
    if (fish && from !== original) throw stale("鱼灵归属与装备替换计划冲突");
    const other = origin(to);
    pairs.push({
      from,
      to,
      source: signature(actor, original),
      recipient: signature(actor, other),
      fish,
      item,
      owner,
      reason,
      anchor,
      sourceFish,
    });
    origins.set(from, other);
    origins.set(to, original);
  }
  if (actor && basicTargets.length) {
    const excluded = [
      ...new Set([...saved.heroes.map((h) => h.heroId), ...origins.keys()]),
    ];
    for (const wanted of basicTargets) {
      const to = wanted.heroId;
      const match = { teamId: saved.teamId, wanted, excluded };
      const { heroId: from, position } = uniqueBasicSource(match, actor, obs);
      if (sources.has(from) || origins.has(to))
        throw stale("多个目标指向同一名基础装备武将，无法唯一配对");
      sources.add(from);
      const sourceFish = wornFish(obs, from, to);
      const desired = wantedFish(saved, wanted, obs);
      const change = fishDifference(sourceFish, wanted.fish);
      pairs.push({
        from,
        to,
        source: signature(actor, from),
        recipient: signature(actor, to),
        basic: { ...match, position },
        sourceFish,
        ...desired,
        reason: `在阵唯一匹配，${wanted.growth!.level} 级 ${wanted.growth!.order} 阶，四件基础装备${change || "、无鱼灵、无鱼珠"}`,
      });
      origins.set(from, to);
      origins.set(to, from);
    }
  }
  return { pairs, origins, observations };
}

export function exchangeLabel(pair: Exchange) {
  return `无损替换　${formatHeroLabel(pair.from)} ↔ ${formatHeroLabel(pair.to)} · ${pair.reason}`;
}

export function checkExchange(pair: Exchange, raw: unknown, preset?: unknown) {
  const actor = parseOperationActor(raw);
  const inventory = lineupInventory(raw);
  if (pair.basic) {
    const current = uniqueBasicSource(
      pair.basic,
      actor,
      parseCurrentLineups(preset, raw),
    );
    if (
      current.heroId !== pair.from ||
      current.position !== pair.basic.position
    )
      throw stale("基础装备武将或站位已变化，请重新预览");
  }
  if (
    signature(actor, pair.from) !== pair.source ||
    signature(actor, pair.to) !== pair.recipient ||
    (pair.sourceFish !== undefined &&
      !isDeepStrictEqual(
        wornFish(inventory, pair.from, pair.to),
        pair.sourceFish,
      )) ||
    (pair.anchor && anchorSource(pair.anchor, inventory)?.id !== pair.from) ||
    (pair.fish &&
      pair.item &&
      (inventory.books.get(pair.item) !== pair.fish ||
        (inventory.holders.get(pair.item)?.length ?? 0) > 1 ||
        inventory.holders.get(pair.item)?.[0] !== pair.owner))
  )
    throw stale("无损替换前武将、装备或鱼灵已变化，请重新预览");
}

export function checkExchangeResult(pair: Exchange, obs: LineupObservation) {
  if (
    !obs.actor ||
    signature(obs.actor, pair.to) !== pair.source ||
    signature(obs.actor, pair.from) !== pair.recipient
  )
    throw stale(
      "未确认双方的等级、阶数和装备已互换，已停止后续操作，请同步核对",
    );
}

// The game may transfer a fish with the gear or leave it behind. Never
// unload an unrelated instance that appeared after the user confirmed.
export function checkExchangeUnload(
  pairs: readonly Exchange[],
  quote: GameOperationReady,
) {
  const op = quote.operation;
  if (op.kind !== "artifact.unload") return;
  const pair = pairs.find(
    (p) => p.sourceFish !== undefined && p.to === op.heroId,
  );
  if (!pair) return;
  const item = Number(
    quote.changes.find((c) => c.key === "hero.artifact")?.before,
  );
  if (item !== pair.sourceFish?.item && item !== pair.item)
    throw stale(
      `${formatHeroLabel(op.heroId)}的鱼灵与预览不一致，已停止卸载，请重新核对`,
    );
}
