import { z } from "zod";
import {
  secureTransport,
  type WechatTransport,
} from "../../modules/wechat/transport.js";

import { gameTableVersion, readGameTable } from "../../config/gameTables.js";
export const dataVersion = z.object({ dataBundleVer: gameTableVersion });
const config = z.object({
  COMMIT_ID: dataVersion.shape.dataBundleVer,
  ActFestivalConf: z.unknown().optional(),
  MissionConf: z.unknown().optional(),
  PackConf: z.unknown().optional(),
  ActMultiTowerScheduleConf: z.unknown().optional(),
  ActMultiTowerShowConf: z.unknown().optional(),
  ApexSeasonConf: z.unknown().optional(),
  ApexTaskConf: z.unknown().optional(),
  ApexScheduleConf: z.unknown().optional(),
  ApexShopConf: z.unknown().optional(),
  ClubWarConstantConf: z.unknown().optional(),
  ClubWarScheduleConf: z.unknown().optional(),
  ClubWarTalentConf: z.unknown().optional(),
  ClubWarChestConf: z.unknown().optional(),
  ClubWarTaskConf: z.unknown().optional(),
  GachaConstant: z.unknown().optional(),
  GachaAccumRewardConf: z.unknown().optional(),
  StudyConf: z.unknown().optional(),
  StudyRewardConf: z.unknown().optional(),
  StudyClothesConf: z.unknown().optional(),
  StudyActConf: z.unknown().optional(),
  RollUpPackConf: z.unknown().optional(),
  QuenchCarnivalConstant: z.unknown().optional(),
  QuenchCarnivalLevelConf: z.unknown().optional(),
  LegionScheduleConf: z.unknown().optional(),
  SeasonLegionScheduleConf: z.unknown().optional(),
  ConstantConf: z.unknown().optional(),
  ModuleConf: z.unknown().optional(),
  DailyTaskConf: z.unknown().optional(),
  DayLimitConf: z.unknown().optional(),
  WeekLimitConf: z.unknown().optional(),
  BattlePassBaseConf: z.unknown().optional(),
  BattlePassConf: z.unknown().optional(),
  TenDayConstantConf: z.unknown().optional(),
});
export type Rules = z.infer<typeof config> & {
  bookStages?: () => Promise<unknown>;
  boxStages?: () => Promise<unknown>;
};
export type Definitions = (version: string) => Promise<Rules>;
// Only loader-owned JSON snapshots may share derived data. The same version
// from a different loader (or a later reload) has a distinct object identity.
const snapshots = new WeakSet<Rules>();
function freezeJson(root: unknown) {
  const pending: unknown[] = [root];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object" || Object.isFrozen(item)) continue;
    Object.freeze(item);
    for (const value of Object.values(item)) {
      if (value && typeof value === "object") pending.push(value);
    }
  }
}
export function ruleView<K extends keyof Rules, T extends object>(
  fields: K[],
  build: (rules: Pick<Rules, K>) => T,
) {
  const views = new WeakMap<Rules, T>();
  return (rules: Rules) => {
    if (!snapshots.has(rules)) return build(rules);
    const existing = views.get(rules);
    if (existing) return existing;
    const view = build(rules);
    for (const field of fields) freezeJson(rules[field]);
    views.set(rules, view);
    return view;
  };
}
export function automationDefinitions(
  transport: WechatTransport = secureTransport,
): Definitions {
  let cached: { version: string; pending: Promise<Rules> } | undefined;
  async function load(version: string) {
    const parsed = config.parse(
      await readGameTable(version, "config", transport),
    );
    if (parsed.COMMIT_ID !== version) throw Error("Rules version mismatch");
    // Secondary tables are version-bound and loaded only for opted-in roles.
    let stages: Promise<{book:unknown;box:unknown}> | undefined;
    const secondary = () => (stages ??= readGameTable(version, "config_ap", transport)
      .then((raw) => ({book:raw.BookStageConf,box:raw.BoxStageConf}))
      .catch((error: unknown) => {
        stages = undefined;
        throw error;
      }));
    const rules = Object.freeze({
      ...parsed,
      bookStages: async () => (await secondary()).book,
      boxStages: async () => (await secondary()).box,
    });
    snapshots.add(rules);
    return rules;
  }
  return async (version) => {
    dataVersion.shape.dataBundleVer.parse(version);
    if (cached?.version !== version)
      cached = { version, pending: load(version) };
    const entry = cached;
    try {
      return await entry.pending;
    } catch (error) {
      if (cached === entry) cached = undefined;
      throw error;
    }
  };
}
export const uint = z.int().nonnegative();
export const id = z.int().positive();
export const numericId = z
  .union([id, z.bigint().positive(), z.string().regex(/^[1-9]\d{0,30}$/)])
  .transform(String);
export const counts = z.record(z.string().regex(/^(0|[1-9]\d{0,9})$/), uint);
export const flags = z.record(
  z.string().regex(/^(0|[1-9]\d{0,9})$/),
  z.union([z.boolean(), uint]),
);
export const slashDate = z
  .string()
  .refine(
    (x) =>
      /^20\d\d\/\d\d\/\d\d$/.test(x) &&
      z.iso.date().safeParse(x.replaceAll("/", "-")).success,
  );
export const midnight = (date: string) =>
  Date.parse(slashDate.parse(date).replaceAll("/", "-") + "T00:00:00+08:00");
export const reward = z.object({ type: z.literal(3), itemId: id, value: id });
export function table<T extends { id: number }>(
  source: unknown,
  schema: z.ZodType<T>,
  limit = 512,
): T[] {
  const entries = z
    .record(z.string().regex(/^[1-9]\d{0,9}$/), z.unknown())
    .refine(
      (entries) =>
        Object.keys(entries).length > 0 && Object.keys(entries).length <= limit,
    )
    .parse(source);
  return Object.entries(entries).map(([key, raw]) => {
    const value = schema.parse(raw);
    if (value.id !== Number(key)) z.literal(Number(key)).parse(value.id);
    return value;
  });
}

// Only versions for which the single ticket price, 16 GoodsConf entries and
// AutoConf levels/durations were checked against the independent tables.
export function hasVerifiedPrices(version: string) {
  return version === "da6870e190" || version === "2bc549c405";
}
