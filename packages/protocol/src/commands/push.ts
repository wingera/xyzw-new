import { z } from "zod";

const positive = z.int().positive();
const stageFields = z.object({
  currLevel: positive.optional(),
  levelId: positive.optional(),
  bossName: z.string().trim().max(64).nullish(),
});
const stage = stageFields.extend({
  role: stageFields.optional(),
  body: stageFields.optional(),
});
// Only exact, known opponents identify a slot. Never infer from a level modulo or a partial name.
const mainNames = new Set(
  "诸葛亮 陆绩 关羽 吕布 夏侯渊 文丑 吕蒙 甄姬 机甲·周瑜 许褚 张星彩 机甲·郭嘉 机甲·吕布 关平 黄忠 小乔 庞统 关银屏 马岱 于禁 保包蛇 机甲·关羽 机甲·华佗 柴油兄弟 周泰 机甲·诸葛亮 黄月英 张飞 潘凤 小贼 典韦 机甲·太史慈 机甲·黄月英 蔡文姬 祝融夫人 癫癫蛙 魏延 马超 黄盖 贾诩 华雄 机甲·甄姬 赵云 张昭 袁绍 机甲·贾诩 荀彧 甘宁 机甲·司马懿 司马懿 鲁肃 程普 郭嘉 吕玲绮 张角 陆逊 张辽 周瑜 孙策 孟获 夏侯惇 颜良 邢道荣 机甲·孙策 徐晃 太史慈 貂蝉 许攸".split(
    " ",
  ),
);
function opponent(
  name: string | undefined,
): "huatuo" | "dongzhuo" | "weiweiyu" | "main" | null {
  if (name === "华佗") return "huatuo";
  if (name === "董卓") return "dongzhuo";
  if (name === "畏尾鱼") return "weiweiyu";
  return name && mainNames.has(name) ? "main" : null;
}
export function parsePushStage(data: unknown) {
  const r = stage.parse(data),
    parts = [r, r.body, r.role];
  const levels = new Set(
    parts
      .flatMap((x) => [x?.currLevel, x?.levelId])
      .filter((x) => x !== undefined),
  );
  const names = new Set(
    parts.map((x) => x?.bossName).filter((x): x is string => !!x),
  );
  const level = levels.size === 1 ? [...levels][0]! : null;
  const name = level !== null && names.size === 1 ? [...names][0] : undefined;
  return {
    level,
    boss: opponent(name),
    hasOpponent: names.size > 0,
    name: name && opponent(name) ? name : null,
  };
}
const flag = z
  .union([z.boolean(), z.literal([0, 1, "0", "1"])])
  .transform((value) => value === true || value === 1 || value === "1");
const teamId = positive.max(6);
const position = z.string().regex(/^[0-5]$/);
const hero = z.union([
  z.int().nonnegative(),
  z
    .object({
      heroId: z.int().nonnegative().optional(),
      id: z.int().nonnegative().optional(),
    })
    .refine(
      (v) => v.heroId === undefined || v.id === undefined || v.id === v.heroId,
    )
    .transform((v) => v.heroId ?? v.id)
    .pipe(z.int().nonnegative()),
]);
const team = z.object({
  teamId: teamId.optional(),
  presetTeamId: teamId.optional(),
  teamInfo: z.record(position, hero).optional(),
  locked: flag.optional(),
  isLocked: flag.optional(),
  isLock: flag.optional(),
  unlocked: flag.optional(),
  isUnlocked: flag.optional(),
  isUnlock: flag.optional(),
  open: flag.optional(),
  isOpen: flag.optional(),
});
const preset = z.object({
  presetTeamInfo: z.object({
    useTeamId: teamId,
    unlockTeamCnt: z.int().min(0).max(10).optional(),
    unlockedTeamCnt: z.int().min(0).max(10).optional(),
    presetTeamInfo: z.record(z.string().regex(/^(?:[1-9]|10)$/), z.unknown()),
  }),
});
function readSlots(data: unknown, automatic: boolean) {
  const { presetTeamInfo: info } = preset.parse(data),
    active = info.useTeamId;
  const limits = [info.unlockTeamCnt, info.unlockedTeamCnt].filter(
    (x) => x !== undefined,
  );
  let activePositionBase: 0 | 1 | undefined;
  const slots = Array.from({ length: 6 }, (_, i) => {
    const teamId = i + 1,
      raw = info.presetTeamInfo[teamId];
    const unknown = {
      teamId,
      status: "unknown" as const,
      heroCount: null,
      heroes: null,
    };
    if (raw == null) return unknown;
    const entry = team.parse(raw);
    if (
      [entry.teamId, entry.presetTeamId].some(
        (x) => x !== undefined && x !== teamId,
      )
    ) {
      if (!automatic) throw new Error("Mismatched preset team ID");
      return unknown;
    }
    const open = [
      entry.unlocked,
      entry.isUnlocked,
      entry.isUnlock,
      entry.open,
      entry.isOpen,
    ];
    const locks = [entry.locked, entry.isLocked, entry.isLock];
    if (
      locks.includes(true) ||
      open.includes(false) ||
      limits.some((n) => teamId > n)
    )
      return { ...unknown, status: "locked" as const };
    if (!entry.teamInfo) {
      if (!automatic) throw new Error("Missing preset team");
      return unknown;
    }
    // Empty positions are evidence too. A sparse 1–4 roster alone cannot
    // distinguish zero-based slots from a one-based preset.
    if (teamId === active) {
      const zero = Object.hasOwn(entry.teamInfo, "0");
      const five = Object.hasOwn(entry.teamInfo, "5");
      if (zero !== five) activePositionBase = zero ? 0 : 1;
    }
    const heroes = Object.entries(entry.teamInfo)
      .filter(([, id]) => id > 0)
      .map(([pos, heroId]) => ({ position: Number(pos), heroId }));
    if (!heroes.length)
      return { ...unknown, status: "empty" as const, heroCount: 0 };
    if (
      new Set(heroes.map((x) => x.heroId)).size !== heroes.length ||
      (heroes.some((h) => h.position === 0) &&
        heroes.some((h) => h.position === 5))
    ) {
      if (!automatic) throw new Error("Conflicting preset positions");
      return unknown;
    }
    if (
      automatic &&
      teamId !== active &&
      !limits.length &&
      !open.includes(true) &&
      !locks.includes(false)
    )
      return { ...unknown, heroCount: heroes.length };
    return {
      teamId,
      status: "usable" as const,
      heroCount: heroes.length,
      heroes,
    };
  });
  return { active, slots, activePositionBase };
}

export function parsePushSlots(data: unknown) {
  return readSlots(data, true);
}

// Manual lineup reads also support older slot replies without unlock flags.
// An explicit lock always excludes a slot, including one with a stale roster.
export function parseLineupSlots(data: unknown) {
  const { active, slots } = readSlots(data, false);
  return {
    active,
    items: slots
      .filter((s) => s.status === "usable" || s.status === "empty")
      .map((s) => ({ teamId: s.teamId, heroes: s.heroes ?? [] })),
  };
}
