import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import { formatFishLabel, formatHeroLabel } from "@xyzw/shared";
import { growthOf, operationHero, pearlOf } from "@xyzw/protocol";
import type { Send } from "../../core/gameCommand.js";
import { readLineupAssets, type LineupObservation } from "./lineupAssets.js";
import { applyLineup, same } from "./lineups.js";
import { quoteGrowth } from "./lineups/growthBudget.js";
import { planExchanges, exchangeLabel, checkExchangeResult, type Exchange } from "./lineups/exchanges.js";
import { reviewLineup, stale, type Target } from "./lineupReview.js";
import { fingerprint } from "./operations/inspection.js";
import {
  operationVersion,
  rows,
  type OperationRulesLoader,
} from "./operations/rules.js";
import { research } from "./operations/research.js";

const stageOrder: c.FullLineupStage[] = [
  "team",
  "research",
  "pearl_unload",
  "enchant_unload",
  "toy",
  "equipment",
  "growth",
  "battle",
  "quench",
  "enchant_restore",
  "trump",
  "artifact",
  "pearl_restore",
];
const postBattleStages = new Set<c.FullLineupStage>([
  "battle",
  "quench",
  "enchant_restore",
  "trump",
  "artifact",
  "pearl_restore",
]);
const changed = (message: string): never => {
  throw stale(message);
};
type Hero = c.TeamSnapshot["heroes"][number];

export function checkRestoreIdentity(target: Target, identity: LineupObservation["identity"]) {
  const expected =
    target.snapshot.restorationIdentity ??
    target.snapshot.crystalIdentity ??
    target.snapshot.quenchIdentity;
  if (expected && !isDeepStrictEqual(expected, identity))
    throw stale("游戏角色或区服已变化");
}

function slotOf(target: Target, obs: LineupObservation) {
  checkRestoreIdentity(target, obs.identity);
  return (
    obs.state.items.find((s) => s.teamId === target.snapshot.teamId) ??
    changed("目标卡槽未解锁")
  );
}
function selection(h: Hero) {
  return (
    h.loadout ??
    (h.fish ? { fish: h.fish, pearlId: h.pearls?.id ?? null } : undefined)
  );
}
export async function fullLineupPreview(
  target: Target,
  obs: LineupObservation,
  send: Send,
  load: OperationRulesLoader,
) {
  const saved = target.snapshot;
  const slot = slotOf(target, obs);
  const { review } = reviewLineup(target, obs);
  if (!review.canApply) throw stale("站位或武将归属无法核实");
  const { pairs, origins, observations } = planExchanges(saved, obs);
  const budget = await quoteGrowth(saved, obs, origins, send, load);
  const goals = new Map<c.FullLineupStage, string[]>();
  const add = (stage: c.FullLineupStage, value: string) =>
    goals.set(stage, [...(goals.get(stage) ?? []), value]);
  add("team", `切换至 ${slot.teamId} 号卡槽`);
  if (saved.toyId) add("toy", "切换玩具至 " + saved.toyId);
  add(
    "battle",
    `${slot.teamId} 号槽站位 · ${saved.heroes.map((h) => h.heroId + "@" + h.position).join("、")}`,
  );
  for (const pair of pairs) add("equipment", exchangeLabel(pair));
  for (const h of saved.heroes) {
    if (h.growth)
      add(
        "growth",
        `${h.heroId} → ${h.growth.level} 级 / ${h.growth.order} 阶` +
          (origins.has(h.heroId) || !h.gearFingerprint ? "（仅核对）" : "，降阶可能下阵重生"),
      );
    if (h.quench) add("quench", `恢复 ${h.heroId} 已记录的装备洗练面`);
    if (h.crystal) add("trump", `恢复 ${h.heroId} 已记录的水晶面`);
    if (h.blessings) {
      add("enchant_unload", `清理 ${h.heroId} 冲突赐福`);
      add("enchant_restore", `恢复 ${h.heroId} 的 ${h.blessings.length} 条赐福关系`);
    }
    if (h.pearls?.skillId !== undefined) {
      if (h.pearls.skillId === 0)
        add("pearl_unload", `清空鱼珠 ${h.pearls.id} 的技能`);
      else
        add(
          "pearl_restore",
          `鱼珠 ${h.pearls.id} → 技能 ${h.pearls.skillId}，可消耗已拥有技能`,
        );
    }
    const loadout = selection(h);
    if (loadout)
      add(
        "artifact",
        `${h.heroId} → 鱼灵 ${loadout.fish ?? "空"} / 鱼珠 ${loadout.pearlId ?? "空"}`,
      );
  }
  if (
    saved.clubTech &&
    (saved.restorationIdentity || Object.keys(saved.clubTech).length)
  ) {
    const ids = new Set([
      ...Object.keys(saved.clubTech),
      ...Object.keys(slot.clubTech ?? {}),
    ]);
    const diff = [...ids].filter(
      (id) => (saved.clubTech![id] ?? 0) !== (slot.clubTech?.[id] ?? 0),
    );
    add(
      "research",
      diff.length
        ? "按快照恢复职业科技，可能重置职业并消耗金砖、金币或军团币"
        : "核对俱乐部科技等级",
    );
    for (const id of diff.slice(0, 250))
      add("research", `科技 ${id} → ${saved.clubTech[id] ?? 0} 级`);
  }
  const stages = stageOrder
    .filter((k) => goals.has(k))
    .map((stage) => ({ stage, targets: goals.get(stage)! }));
  const notes = [];
  notes.push(...observations);
  if (pairs.length) {
    notes.push("确认后将按以下配对互换等级、阶数和装备，可能影响其他阵容。替换未核实时停止，不会改用升级。");
    notes.push(...pairs.map(exchangeLabel));
  } else if (obs.state.active === saved.teamId && same(slot, saved)) {
    const unloads = saved.heroes.flatMap((h) => {
      const fish = slot.heroes.find(live => live.heroId === h.heroId)?.fish;
      if (!fish || h.loadout?.fish !== null || h.loadout.pearlId !== null) return [];
      return [`${formatHeroLabel(h.heroId, { includeId: false })}的${formatFishLabel(fish, { includeId: false })}`];
    });
    if (unloads.length)
      notes.push(`当前站位已一致，无需互换武将。按快照需卸下${unloads.join("、")}。`);
  }
  if (budget.version)
    notes.push(`武将调级和升阶最多消耗 ${budget.gold} 金币、${budget.stones} 进阶石。上阵后会重新核算费用。`);
  if (saved.heroes.some((h) => !h.growth || !h.blessings))
    notes.push(
      "仅恢复快照已记录的成长和赐福关系。未记录的项目会跳过。",
    );
  if (!saved.restorationIdentity)
    notes.push("旧快照按已保存的卡槽、站位和可核实资产恢复。");
  const previewHash = fingerprint([
    target,
    obs.state,
    obs.actor?.heroes,
    obs.actor?.enchantMap,
    obs.role?.artifactBooks,
    obs.role?.lordWeapon,
    obs.role?.pearlMap,
    obs.actor?.legionId,
    pairs,
    budget,
    stages,
  ]);
  const preview = c.FullLineupPreviewSchema.parse({
    roleId: target.roleId,
    lineupId: target.id,
    updatedAt: target.updatedAt,
    previewHash,
    stages,
    notes,
  });
  return { preview, budget, pairs };
}

type Move =
  | { kind: "operation"; op: c.GameOperation }
  | { kind: "toy"; weaponId: number }
  | { kind: "fish"; heroId: number; itemId: number; pearlId: number }
  | { kind: "bench"; heroId: number; position: number }
  | { kind: "place" };
const op = (value: c.GameOperation): Move => ({ kind: "operation", op: value });
type ResearchRow = z.infer<typeof research>;

function nextMove(
  stage: c.FullLineupStage,
  target: Target,
  obs: LineupObservation,
  researchRows: ResearchRow[],
): Move | undefined {
  const saved = target.snapshot;
  const slot = slotOf(target, obs);
  const actor = obs.actor;
  if (
    !actor &&
    [
      "equipment",
      "growth",
      "pearl_unload",
      "pearl_restore",
      "enchant_unload",
      "enchant_restore",
    ].includes(stage)
  )
    throw stale("缺少核实角色身份或资产的资料，无法继续恢复");
  if (stage === "research" && saved.clubTech) {
    if (!slot.clubTech) throw stale("未取得当前俱乐部科技");
    const keys = new Set([
      ...Object.keys(slot.clubTech),
      ...Object.keys(saved.clubTech),
    ]);
    const mismatched = [...keys]
      .map(Number)
      .filter((id) => (slot.clubTech![id] ?? 0) !== (saved.clubTech![id] ?? 0));
    const descending = mismatched.find(
      (id) => (slot.clubTech![id] ?? 0) > (saved.clubTech![id] ?? 0),
    );
    const id = descending ?? mismatched[0];
    if (id === undefined) return;
    const config = researchRows.find((r) => r.ID === id);
    if (!config || (saved.clubTech[id] ?? 0) > config.researchMaxLevel)
      throw stale("缺少此版本的科技职业或等级表");
    return descending
      ? op({ kind: "research.reset", type: config.work })
      : op({
          kind: "research.upgrade",
          researchId: id,
          mode: saved.clubTech[id] === config.researchMaxLevel ? "max" : "one",
        });
  }
  if (stage === "toy" && saved.toyId && slot.toyId !== saved.toyId) {
    if (
      !Object.values(obs.role?.lordWeapon ?? {}).some(
        (w) => w.weaponId === saved.toyId,
      )
    )
      throw stale("目标玩具尚未解锁");
    if (slot.toyId && slot.toyId > 0) return { kind: "toy", weaponId: 0 };
    return { kind: "toy", weaponId: saved.toyId };
  }
  for (const h of saved.heroes) {
    const live = slot.heroes.find((row) => row.heroId === h.heroId);
    if (stage === "pearl_unload" && h.pearls?.skillId === 0 && actor) {
      const current = pearlOf(actor, h.pearls.id);
      if (current.skillId !== 0)
        return op({ kind: "pearl.unloadSkill", pearlId: h.pearls.id });
    }
    if (stage === "enchant_unload" && h.blessings) {
      const current = obs.gear?.blessings.get(h.heroId);
      if (!current) throw stale("当前赐福关系不完整");
      const extra = current.find(
        (row) => !h.blessings!.some((w) => isDeepStrictEqual(w, row)),
      );
      if (extra)
        return op({
          kind: "equipment.cancelEnchant",
          heroId: extra.sourceHeroId,
          part: extra.part,
          face: extra.face,
        });
      const missing = h.blessings.find(
        (w) => !current.some((row) => isDeepStrictEqual(row, w)),
      );
      if (missing) {
        const occupied = [...obs.gear!.blessings.values()].some((list) =>
          list.some((row) => isDeepStrictEqual(row, missing)),
        );
        if (occupied)
          return op({
            kind: "equipment.cancelEnchant",
            heroId: missing.sourceHeroId,
            part: missing.part,
            face: missing.face,
          });
      }
    }
    if (stage === "growth" && h.growth && actor) {
      const current = growthOf(operationHero(actor, h.heroId));
      const desired = h.growth;
      if (desired.order < current.order && desired.level === current.level) {
        if (live)
          return { kind: "bench", heroId: h.heroId, position: live.position };
        return op({ kind: "hero.rebirth", heroId: h.heroId });
      }
      if (current.level !== desired.level) {
        // A benched hero is ineligible for hero_batchsetlevel. Placement may
        // itself change growth, so never reuse the pre-deployment quote.
        if (actor.battleTeam == null)
          throw stale("缺少实际上阵资料，无法确认调级对象，请先同步游戏卡槽");
        if (!live) return { kind: "place" };
        return op({
          kind: "hero.setLevels",
          levels: [{ heroId: h.heroId, level: desired.level }],
        });
      }
      if (current.order < desired.order)
        return op({ kind: "hero.upgradeOrder", heroId: h.heroId });
    }
    if (stage === "quench") {
      for (const part of [1, 2, 3, 4] as const) {
        const wanted = h.quench?.[part],
          current = live?.quench?.[part];
        if (!wanted || isDeepStrictEqual(wanted, current)) continue;
        if (
          !saved.quenchIdentity ||
          !isDeepStrictEqual(saved.quenchIdentity, slot.quenchIdentity) ||
          wanted.pairFingerprint !== current?.pairFingerprint
        )
          throw stale("洗练面所属装备与快照不符");
        return op({ kind: "equipment.switchQuench", heroId: h.heroId, part });
      }
    }
    if (stage === "enchant_restore" && h.blessings) {
      const current = obs.gear?.blessings.get(h.heroId);
      if (!current) throw stale("当前赐福关系不完整");
      const extra = current.find(
        (row) => !h.blessings!.some((w) => isDeepStrictEqual(w, row)),
      );
      if (extra)
        return op({
          kind: "equipment.cancelEnchant",
          heroId: extra.sourceHeroId,
          part: extra.part,
          face: extra.face,
        });
      const missing = h.blessings.find(
        (w) => !current.some((row) => isDeepStrictEqual(row, w)),
      );
      if (missing) {
        const occupied = [...obs.gear!.blessings.values()].some((list) =>
          list.some((row) => isDeepStrictEqual(row, missing)),
        );
        if (occupied)
          return op({
            kind: "equipment.cancelEnchant",
            heroId: missing.sourceHeroId,
            part: missing.part,
            face: missing.face,
          });
        return op({
          kind: "equipment.enchant",
          heroId: missing.sourceHeroId,
          part: missing.part,
          face: missing.face,
          targetHeroId: h.heroId,
        });
      }
    }
    if (stage === "trump") {
      if (h.crystal && !isDeepStrictEqual(h.crystal, live?.crystal)) {
        if (
          !saved.crystalIdentity ||
          !isDeepStrictEqual(saved.crystalIdentity, slot.crystalIdentity) ||
          live?.crystal?.reserveId !== h.crystal.activeId ||
          live.crystal.activeId !== h.crystal.reserveId
        )
          throw stale("水晶双面与快照不匹配");
        return op({ kind: "crystal.switch", heroId: h.heroId });
      }
    }
    if (stage === "pearl_restore" && h.pearls?.skillId !== undefined && actor) {
      const wanted = h.pearls;
      const current = pearlOf(actor, wanted.id);
      if (current.skillId === wanted.skillId) continue;
      if (!wanted.skillId)
        return op({ kind: "pearl.unloadSkill", pearlId: wanted.id });
      const donor = Object.entries(obs.role?.pearlMap ?? {}).find(
        ([id, p]) =>
          Number(id) !== wanted.id &&
          p.skillId === wanted.skillId &&
          !saved.heroes.some(
            (hero) =>
              hero.pearls?.id === Number(id) &&
              hero.pearls.skillId === p.skillId,
          ),
      );
      return donor
        ? op({
            kind: "pearl.exchangeSkill",
            pearlId: wanted.id,
            targetPearlId: Number(donor[0]),
          })
        : op({
            kind: "pearl.replaceSkill",
            pearlId: wanted.id,
            skillId: wanted.skillId,
          });
    }
    if (stage === "artifact") {
      const wanted = selection(h);
      if (!wanted) continue;
      const actual =
        live?.loadout ??
        (live?.fish
          ? { fish: live.fish, pearlId: live.pearls?.id ?? null }
          : undefined);
      if (actual && isDeepStrictEqual(actual, wanted)) {
        if (
          wanted.pearlId &&
          obs.role?.pearlMap?.[wanted.pearlId]?.artifactId !==
            obs.role?.heroes?.[h.heroId]?.artifactId
        )
          throw stale("鱼珠绑定与当前武将不一致");
        continue;
      }
      const hero = obs.role?.heroes?.[h.heroId];
      if (hero?.artifactId == null || !live)
        throw stale("无法确认当前鱼灵占用");
      if (hero.artifactId > 0) {
        if (wanted.fish && !obs.role?.artifactBooks?.[wanted.fish]?.artifactId)
          throw stale("目标鱼灵不在当前背包");
        return op({ kind: "artifact.unload", heroId: h.heroId });
      }
      if (wanted.fish === null) {
        if (wanted.pearlId || !actual) throw stale("无法核实空装配");
        continue;
      }
      const itemId = obs.role?.artifactBooks?.[wanted.fish]?.artifactId;
      if (!itemId || obs.books.get(itemId) !== wanted.fish)
        throw stale("未取得目标鱼灵实例");
      const holders = obs.holders.get(itemId) ?? [];
      if (holders.length > 1) throw stale("鱼灵归属不唯一");
      if (holders.length)
        return op({ kind: "artifact.unload", heroId: holders[0]! });
      if (wanted.pearlId) {
        const meta = obs.role?.pearlMap?.[wanted.pearlId];
        if (meta?.artifactId == null) throw stale("鱼珠归属不明");
        if (meta.artifactId > 0) {
          const owners = obs.holders.get(meta.artifactId);
          if (owners?.length !== 1) throw stale("无法核实鱼珠的原宿主");
          return op({ kind: "artifact.unload", heroId: owners[0]! });
        }
      }
      return {
        kind: "fish",
        heroId: h.heroId,
        itemId,
        pearlId: wanted.pearlId ?? 0,
      };
    }
  }
}

export async function runFullLineup(
  target: Target,
  send: Send,
  initial: LineupObservation,
  stages: c.FullLineupStage[],
  pairs: readonly Exchange[],
  load: OperationRulesLoader,
  apply: (operation: c.GameOperation, markPending: () => void, pair?: Exchange) => Promise<void>,
  progress: (
    stage: c.FullLineupStage,
    pending: string | null,
    verified?: boolean,
  ) => void,
) {
  let obs = initial;
  let tech: ResearchRow[] = [];
  const saved = target.snapshot;
  const fixedGrowth = saved.heroes.filter((h) => h.growth && (
    !h.gearFingerprint || pairs.some(p => p.to === h.heroId) ||
    (initial.actor && isDeepStrictEqual(growthOf(operationHero(initial.actor, h.heroId)), h.growth))
  ));
  async function restorePlacement(stage: "growth" | "battle") {
    const slot = slotOf(target, obs);
    if (obs.state.active !== saved.teamId) throw stale("当前卡槽已变化");
    // An already matched formation needs only the fresh verification below.
    if (!same(slot, saved)) {
      const plan: c.LineupStep[] = [];
      await applyLineup(send, saved, slot, obs.state.active, {
        plan: (steps) => plan.push(...steps),
        begin: () => {
          const step = plan.shift();
          progress(stage, step?.operation === "remove_hero" ? "武将下阵" : "调整站位");
        },
        confirm: () => progress(stage, null),
      });
    }
    const refreshed = await readLineupAssets(send);
    if (refreshed.state.active !== saved.teamId || !same(slotOf(target, refreshed), saved))
      throw stale("未确认目标站位，已停止后续恢复");
    return refreshed;
  }
  for (const stage of stages) {
    progress(stage, null);
    if (stage === "team") {
      if (obs.state.active !== saved.teamId) {
        progress(stage, "切换卡槽");
        await send("presetteam_saveteam", { teamId: saved.teamId });
        obs = await readLineupAssets(send);
        if (obs.state.active !== saved.teamId)
          throw stale("未确认目标卡槽切换，已停止后续恢复");
        progress(stage, null);
      }
    } else if (stage === "equipment") {
      for (const pair of pairs) {
        if (obs.state.active !== saved.teamId) throw stale("当前卡槽已变化");
        await apply(
          { kind: "hero.exchange", heroId: pair.from, targetHeroId: pair.to },
          () => progress(stage, exchangeLabel(pair)),
          pair,
        );
        obs = await readLineupAssets(send);
        slotOf(target, obs);
        checkExchangeResult(pair, obs);
        if (obs.state.active !== saved.teamId) throw stale("替换时卡槽已变化");
        progress(stage, null);
      }
    } else if (stage === "battle") {
      obs = await restorePlacement(stage);
    } else {
      if (stage === "research" && saved.clubTech) {
        const current = slotOf(target, obs).clubTech;
        if (!current) throw stale("缺少当前俱乐部科技等级");
        if (
          Object.keys({ ...current, ...saved.clubTech }).some(
            (k) => (current[k] ?? 0) !== (saved.clubTech![k] ?? 0),
          )
        ) {
          const rules = await load(
            "research.upgrade",
            await operationVersion("research.upgrade", send),
          );
          tech = rows(rules.ResearchConf, research, "ID", 256);
        }
      }
      const seen = new Set<string>();
      for (;;) {
        if (
          obs.state.active !== saved.teamId ||
          (postBattleStages.has(stage) && !same(slotOf(target, obs), saved))
        )
          throw stale("当前卡槽或站位已变化");
        if (stage === "growth") {
          for (const h of fixedGrowth) {
            if (!obs.actor || !isDeepStrictEqual(growthOf(operationHero(obs.actor, h.heroId)), h.growth))
              throw stale("无损替换后的武将成长与快照不符，已停止，不会自动升级");
          }
        }
        const move = nextMove(stage, target, obs, tech);
        if (!move) break;
        const key = fingerprint([
          move,
          slotOf(target, obs),
          obs.actor?.legionResearch,
          obs.role?.pearlMap,
          [...obs.holders],
          [...(obs.gear?.blessings ?? [])],
          obs.actor?.battleTeam,
        ]);
        if (seen.has(key) || seen.size >= (stage === "research" ? 8500 : 64))
          throw stale("回读状态没有向目标推进，已停止");
        seen.add(key);
        if (move.kind === "place") {
          if (stage !== "growth") throw stale("当前阶段不能调整站位");
          obs = await restorePlacement(stage);
          continue;
        }
        const label =
          move.kind === "operation"
            ? c.gameOperationCatalog[move.op.kind][0]
            : move.kind === "toy"
              ? move.weaponId === 0
                ? "卸载当前玩具"
                : "装配玩具"
              : move.kind === "fish" ? "装配鱼灵与鱼珠" : "临时下阵";
        const markPending = () => progress(stage, label);
        if (move.kind === "operation") await apply(move.op, markPending);
        else {
          markPending();
          const result =
            move.kind === "toy"
              ? await send("lordweapon_changedefaultweapon", {
                  weaponId: move.weaponId,
                })
              : move.kind === "fish"
                ? await send("artifact_load", {
                    heroId: move.heroId,
                    itemId: move.itemId,
                    pearlId: move.pearlId,
                  })
                : await send("hero_gobackbattle", { slot: move.position });
          z.object({
            success: z.literal(true).optional(),
            code: z.literal(0).optional(),
          }).parse(result);
        }
        obs = await readLineupAssets(send);
        const current = slotOf(target, obs);
        if (
          obs.state.active !== saved.teamId ||
          (move.kind === "toy" &&
            (move.weaponId === 0
              ? (current.toyId ?? 0) !== 0
              : current.toyId !== move.weaponId)) ||
          (move.kind === "fish" &&
            (!obs.holders.get(move.itemId)?.includes(move.heroId) ||
              (current.heroes.find((h) => h.heroId === move.heroId)?.pearls
                ?.id ?? 0) !== move.pearlId)) ||
          (move.kind === "bench" &&
            current.heroes.some((h) => h.heroId === move.heroId))
        )
          throw stale("游戏回读与当前恢复步骤不符");
        progress(stage, null);
      }
    }
    progress(stage, null, true);
  }
  if (saved.heroes.some(h => h.gearFingerprint && obs.gear?.fingerprints.get(h.heroId) !== h.gearFingerprint))
    throw stale("最终装备归属与阵容快照不符");
  if (
    !same(slotOf(target, obs), saved) ||
    obs.state.active !== saved.teamId ||
    stages.some(
      (stage) =>
        stage !== "team" &&
        stage !== "battle" &&
        nextMove(stage, target, obs, tech),
    )
  )
    throw stale("最终游戏状态与阵容快照不符");
}
