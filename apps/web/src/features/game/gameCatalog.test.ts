import test from "node:test";
import assert from "node:assert/strict";
import {
  FISH_DICT,
  HERO_DEFAULT_ASSET_COUNT,
  HERO_DICT,
  HERO_SKIN_COUNT,
  LEGACY_TIER_DICT,
  LEGION_TECH_MAX_LEVEL,
  LEGION_TECH_NAME,
  LINEUP_RULES,
  PEARL_SKILL_DICT,
  PEARL_SLOT_COLOR_DICT,
  PET_CATALOG_COUNT,
  WEAPON_DICT,
  formatFishLabel,
  formatHeroLabel,
  formatLegionTechLabel,
  formatPearlSkillLabel,
  formatPearlSlotColor,
  formatWeaponLabel,
  getFishInfo,
  getFishName,
  getHeroBodyUrl,
  getHeroInfo,
  getHeroName,
  getHeroSkinHeadUrl,
  getHeroSkinInfo,
  getHeroSkinName,
  getHeroSkinRarityLabel,
  getLegacyTierInfo,
  getLegionTechName,
  getLegionTechType,
  getLineupType,
  getPearlSkillName,
  getPearlSlotColor,
  getPetIconUrl,
  getPetInfo,
  getPetName,
  getWeaponName,
  normalizeHeroSkinId,
  resolveHeroDisplayName,
  resolvePetDisplayName,
  resolvePetStarProgress,
} from "@xyzw/shared";

test("HERO_DICT resolves all 64 official heroes and distinguishes same-name IDs", () => {
  assert.equal(Object.keys(HERO_DICT).length, 64);
  assert.deepEqual(getHeroInfo(101), { id: 101, name: "司马懿", faction: "魏国" });
  assert.equal(getHeroName(107), "吕布");
  assert.equal(getHeroName(314), "孟获");
  // Same-name heroes across tiers remain distinguishable via ID
  assert.equal(formatHeroLabel(117), "典韦 (#117)");
  assert.equal(formatHeroLabel(203), "典韦 (#203)");
  assert.deepEqual(getHeroInfo(122), { id: 122, name: "张辽", faction: "魏国" });
  assert.equal(formatHeroLabel(213), "张辽 (#213)");
  assert.equal(formatHeroLabel(107, { includeId: false }), "吕布");
  assert.equal(formatHeroLabel(999), "武将 #999");
  assert.equal(getHeroName(0), null);

  // resolveHeroDisplayName keeps real server names, replaces missing/numeric placeholders
  assert.equal(resolveHeroDisplayName(101, "吕布"), "吕布");
  assert.equal(resolveHeroDisplayName(101, undefined), "司马懿 (#101)");
  assert.equal(resolveHeroDisplayName(101, "101"), "司马懿 (#101)");
  assert.equal(resolveHeroDisplayName(101, "武将 101"), "司马懿 (#101)");
  assert.equal(resolveHeroDisplayName(999, undefined), "武将 #999");
});

test("FISH_DICT uses the 75 official fish names for both base and full IDs", () => {
  assert.equal(Object.keys(FISH_DICT).length, 75);
  assert.equal(getFishName(1101), "黄金锦鲤");
  assert.equal(getFishName(1121), "回响");
  assert.equal(getFishName(1122), "惊雷");
  for (const [id, name] of [
    [1106, "同心"], [1108, "协力"], [1111, "铁血"], [1113, "丹心"],
    [1116, "剑胆"], [1119, "琴心"], [1125, "乘风"],
  ] as const) {
    assert.equal(getFishName(id), name + "♂");
    assert.equal(getFishName(id + 1), name + "♀");
  }
  assert.equal(getFishName(1201), "龙鱼·幽影");
  assert.equal(getFishName(1221), "龙鱼·远见");
  assert.equal(getFishName(1222), "龙鱼·奇袭");
  assert.equal(getFishName(1304), "赤羽");
  assert.equal(getFishName(1404), "诅咒花鳅");
  assert.equal(getFishName("14105"), "粒突箱豚");
  assert.equal(formatFishLabel(1404005), "诅咒花鳅 (#1404005)");
  assert.equal(getFishName(1412), "蓝心胖头");
  assert.equal(getFishName(1506), "长鳍镰");
  assert.equal(getFishName(1604), "箱豚鱼");

  // Full artifactId falls back to 4-digit prefix
  assert.deepEqual(getFishInfo(1304005), { id: 1304, name: "赤羽" });
  assert.equal(formatFishLabel(1304), "赤羽 (#1304)");
  assert.equal(formatFishLabel(1304005), "赤羽 (#1304005)");
  assert.equal(formatFishLabel(1304, { includeId: false }), "赤羽");
  assert.equal(formatFishLabel(33), "鱼灵 #33");
});

test("only confirmed seasonal item IDs display seasonal names", () => {
  assert.deepEqual(getFishInfo("250102011"), { id: 1101, name: "末路·黄金锦鲤" });
  assert.equal(getFishName(250102075), "末路·同心♀");
  assert.equal(getFishName(1215), "龙鱼·古锭");
  assert.equal(getFishName(12155), "龙鱼·古锭");
  for (let star = 1; star <= 5; star += 1) {
    assert.equal(getFishName(250103150 + star), "末路·古锭");
  }
  assert.equal(formatFishLabel(250104055), "末路·千年笛 (#250104055)");
  assert.equal(getFishName(250103150), null);
  assert.equal(getFishName(250103156), null);
  assert.equal(getFishName(250103171), null);
});

test("PEARL_SKILL_DICT and PEARL_SLOT_COLOR_DICT map pearl skills and wash colors", () => {
  assert.equal(Object.keys(PEARL_SKILL_DICT).length, 12);
  assert.equal(getPearlSkillName(1033007), "碎盾");
  assert.equal(getPearlSkillName(1033010), "冰清");
  assert.equal(getPearlSkillName(1033014), "合力");
  assert.equal(getPearlSkillName(1033017), "回元");
  assert.equal(getPearlSkillName(1033018), "安澜");
  assert.equal(formatPearlSkillLabel(1033007), "碎盾 (#1033007)");
  assert.equal(formatPearlSkillLabel(1033007, { includeId: false }), "碎盾");
  assert.equal(formatPearlSkillLabel(0), "技能 0");
  assert.equal(formatPearlSkillLabel(9), "技能 9");

  assert.equal(Object.keys(PEARL_SLOT_COLOR_DICT).length, 6);
  assert.deepEqual(getPearlSlotColor(6), { id: 6, label: "红色", value: "red" });
  assert.equal(formatPearlSlotColor(6), "红色(6)");
  assert.equal(formatPearlSlotColor(1), "白色(1)");
  // Explicit 0 must remain untouched
  assert.equal(formatPearlSlotColor(0), "0");
});

test("WEAPON_DICT, LEGACY_TIER_DICT, LEGION_TECH_NAME, and LINEUP_RULES resolve accurately", () => {
  assert.equal(Object.keys(WEAPON_DICT).length, 9);
  assert.equal(getWeaponName(1), "一支穿云箭");
  assert.equal(getWeaponName(8), "驱蚊花露水");
  assert.equal(formatWeaponLabel(8), "驱蚊花露水 (#8)");
  assert.equal(formatWeaponLabel(99), "玩具 #99");

  assert.equal(Object.keys(LEGACY_TIER_DICT).length, 7);
  assert.deepEqual(getLegacyTierInfo(7), {
    id: 7,
    name: "珍·至尊",
    value: "gold",
  });

  assert.equal(Object.keys(LEGION_TECH_NAME).length, 84);
  assert.equal(Object.keys(LEGION_TECH_MAX_LEVEL).length, 84);
  assert.equal(getLegionTechType(101), 1);
  assert.equal(getLegionTechType(614), 6);
  assert.equal(getLegionTechType(999), null);
  assert.equal(getLegionTechName(101), "战士生命");
  assert.equal(formatLegionTechLabel(101), "战士生命 (#101)");
  assert.equal(formatLegionTechLabel(2), "科技 #2");

  assert.equal(LINEUP_RULES.length, 11);
  assert.equal(getLineupType([106, 111, 105]), "吴国");
  assert.equal(getLineupType([{ heroId: 107 }, { heroId: 116 }, { heroId: 118 }]), "吕赵");
  assert.equal(getLineupType([{ heroId: 107 }, { heroId: 116 }, { heroId: 108 }]), "吕布");
  assert.equal(getLineupType([108, 112, 120]), "毒爆");
  assert.equal(getLineupType([101, 113]), "司马懿");
  assert.equal(getLineupType([301, 302]), "其他");
});

test("heroSkins maps 167 appearances and all 64 default hero standees with cross-hero guard", () => {
  assert.equal(HERO_SKIN_COUNT, 167);
  assert.equal(HERO_DEFAULT_ASSET_COUNT, 64);
  for (const id of Object.keys(HERO_DICT)) assert.ok(getHeroBodyUrl(Number(id)), id);
  assert.equal(getHeroBodyUrl(122), getHeroSkinInfo(12201, 122)?.bodyUrl);
  assert.notEqual(getHeroBodyUrl(122), getHeroBodyUrl(213));

  const mechaSima = getHeroSkinInfo(10101, 101);
  assert.ok(mechaSima);
  assert.equal(mechaSima.name, "机甲·司马懿");
  assert.equal(mechaSima.color, 5);
  assert.match(mechaSima.headUrl, /^\/game-assets\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);
  assert.match(mechaSima.bodyUrl, /^\/game-assets\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);

  assert.equal(getHeroSkinInfo(10101, 107), null);
  assert.equal(getHeroSkinName(1008, 107), "战神·吕布");
  assert.equal(getHeroSkinRarityLabel(6), "典藏");
  assert.equal(getHeroSkinHeadUrl(10101, 101), mechaSima.headUrl);
  assert.equal(getHeroBodyUrl(101, 10101), mechaSima.bodyUrl);
  assert.match(getHeroBodyUrl(101) ?? "", /^\/game-assets\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);

  assert.equal(normalizeHeroSkinId(0, 101), undefined);
  assert.equal(normalizeHeroSkinId(-1, 101), undefined);
  assert.equal(normalizeHeroSkinId(101, 101), undefined);
  assert.equal(normalizeHeroSkinId(10109, 101), 10109);
});

test("pets catalog resolves all 28 official pets, starId progress, and evolution icon URLs", () => {
  assert.equal(PET_CATALOG_COUNT, 28);
  const octopus = getPetInfo(701);
  assert.ok(octopus);
  assert.equal(octopus.name, "黄金章鱼");
  assert.equal(octopus.color, 7);
  assert.equal(octopus.colorLabel, "金");
  assert.equal(octopus.iconUrls.length, 3);
  assert.equal(getPetName(602), "炎鬃狮");
  assert.equal(resolvePetDisplayName(702, undefined), "赤兔马");
  assert.equal(resolvePetDisplayName(999, undefined), "宠物 #999");

  // PetStarConf mapping: 701 starId 1001..1106 -> star 0..105, showStar 0..20, evo 0..2
  assert.deepEqual(resolvePetStarProgress(701, { starId: 1001 }), {
    star: 0,
    showStar: 0,
    subNodes: 0,
    evolution: 0,
    evolutionLabel: "幼年体",
  });
  assert.deepEqual(resolvePetStarProgress(701, { starId: 1016 }), {
    star: 15,
    showStar: 3,
    subNodes: 0,
    evolution: 1,
    evolutionLabel: "完全体",
  });
  assert.deepEqual(resolvePetStarProgress(702, { starId: 2061 }), {
    star: 60,
    showStar: 12,
    subNodes: 0,
    evolution: 2,
    evolutionLabel: "究极体",
  });
  assert.deepEqual(resolvePetStarProgress(704, { starId: 4106 }), {
    star: 105,
    showStar: 20,
    subNodes: null,
    evolution: 2,
    evolutionLabel: "究极体",
  });

  // Evolution changes gold pet icon URL cleanly while non-gold pets stay on their single icon
  const evo0 = getPetIconUrl(701, 0);
  const evo1 = getPetIconUrl(701, 1);
  const evo2 = getPetIconUrl(701, 2);
  assert.match(evo0 ?? "", /^\/game-assets\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);
  assert.notEqual(evo0, evo1);
  assert.notEqual(evo1, evo2);
  assert.equal(getPetIconUrl(602, 2), getPetIconUrl(602, 0));
});
