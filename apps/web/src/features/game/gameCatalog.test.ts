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
  getWeaponName,
  normalizeHeroSkinId,
  resolveHeroDisplayName,
} from "@xyzw/shared";

test("HERO_DICT ports all 63 heroes and resolves names with unambiguous IDs", () => {
  assert.equal(Object.keys(HERO_DICT).length, 63);
  assert.deepEqual(getHeroInfo(101), { id: 101, name: "司马懿", faction: "魏国" });
  assert.equal(getHeroName(107), "吕布");
  assert.equal(getHeroName(314), "孟获");
  // Same-name heroes across tiers remain distinguishable via ID
  assert.equal(formatHeroLabel(117), "典韦 (#117)");
  assert.equal(formatHeroLabel(203), "典韦 (#203)");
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

test("FISH_DICT ports all 75 fish spirits and supports both fishId and artifactId prefixes", () => {
  assert.equal(Object.keys(FISH_DICT).length, 75);
  assert.equal(getFishName(1101), "黄金锦鲤");
  assert.equal(getFishName(1121), "回响");
  assert.equal(getFishName(1122), "惊雷");
  assert.equal(getFishName(1125), "公乘风");
  assert.equal(getFishName(1126), "母乘风");
  assert.equal(getFishName(1201), "龙鱼·幽影");
  assert.equal(getFishName(1221), "龙鱼·远见");
  assert.equal(getFishName(1222), "龙鱼·奇袭");
  assert.equal(getFishName(1304), "赤羽");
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

test("heroSkins catalog maps all 167 skins and 63 default hero standees with cross-hero guard", () => {
  assert.equal(HERO_SKIN_COUNT, 167);
  assert.equal(HERO_DEFAULT_ASSET_COUNT, 63);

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
