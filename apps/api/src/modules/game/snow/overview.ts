import { z } from "zod";
import {
  BOX_STAGES,
  BoxWalletSchema,
  SNOW_EVENT,
  SNOW_PACKS,
  snowPackSize,
  type SnowPackPlan,
  SNOW_ITEMS,
  SNOW_TASKS,
  SnowOverviewSchema,
  snowTiers,
  snowMissionId,
  type SnowTrack,
  type SnowOverview,
} from "@xyzw/contracts";
import { iso } from "../../../plugins/auth.js";
import { ApiError } from "../../../plugins/errorHandler.js";
import { GameFailure } from "../../../scheduler/gameFailure.js";
import {
  dataVersion,
  ruleView,
  type Definitions,
} from "../../../scheduler/automation/definitions.js";
import { readProfileRoleId } from "../../wechat/direct.js";
import type { Send } from "../actions.js";
import { readAssets } from "../resources.js";

const uint = z.int().nonnegative();
const record = z.record(z.string(), z.unknown());
const festival = z.object({
  id: uint,
  start: uint,
  end: uint,
  actType: z.literal(5),
  consumeGroup: uint,
});
const mission = z.object({
  id: uint,
  actId: uint,
  missionType: uint,
  missionStar: uint,
  missionNum: uint,
  missionReward: z
    .array(
      z.object({
        type: z.literal(3),
        itemId: uint,
        value: uint,
        weight: z.literal(1),
      }),
    )
    .min(1)
    .max(2),
});
const constants = z.object({
  consumeActivityRecruitNum: z.literal(30),
  consumeActivityChestNum: z.literal(30),
  consumeActivityAdvancedCaptureNum: z.literal(30),
});
export function ensureSnowOpen() {
  if (Date.now() < SNOW_EVENT.opens || Date.now() >= SNOW_EVENT.closes)
    throw new ApiError(409, "CONFLICT", "雪场假日悬赏当前未开放");
}

// Compare the version-bound tables to the compact, shared 200-tier view.
// Do not select an arbitrary common activity with a similar task map.
const verified = ruleView(["ActFestivalConf", "MissionConf", "ConstantConf"], (rules) => {
  const events = record.parse(rules.ActFestivalConf);
  constants.parse(rules.ConstantConf);
  const rows = z
    .array(z.object({ actId: uint }).loose())
    .max(4096)
    .parse(Object.values(record.parse(rules.MissionConf)));
  for (const id of [SNOW_EVENT.id, SNOW_EVENT.wishId]) {
    const isWish = id === SNOW_EVENT.wishId;
    const event = festival.parse(events[id]);
    if (
      event.id !== id ||
      event.consumeGroup !== Number(isWish) ||
      event.start * 1000 !== SNOW_EVENT.opens ||
      event.end * 1000 !== SNOW_EVENT.closes
    )
      throw new Error("Unexpected festival");
    const group = rows.filter((row) => row.actId === id).map((row) => mission.parse(row));
    const unique = new Set<string>();
    if (group.length !== 100) throw new Error("Incomplete missions");
    for (const row of group) {
      const task = SNOW_TASKS[row.missionType - 1];
      const tier = task && snowTiers(task)[row.missionStar - 1];
      const key = row.missionType + "/" + row.missionStar;
      const rewards = row.missionReward;
      const validRewards =
        tier &&
        (isWish
          ? rewards.length === 1 && rewards[0]?.itemId === 5311 && rewards[0].value === tier.wish
          : rewards.length === 2 &&
            rewards.some((r) => r.itemId === 5304 && r.value === tier.globe) &&
            rewards.some((r) => r.itemId === 5303 && r.value === tier.remote));
      if (
        !tier ||
        !task ||
        row.id !== snowMissionId(isWish ? "wish" : "snow", task, row.missionStar) ||
        unique.has(key) ||
        row.missionNum !== tier.target ||
        !validRewards
      )
        throw new Error("Unexpected mission");
      unique.add(key);
    }
  }
  return { ok: true };
});

export async function checkRules(send: Send, definitions: Definitions) {
  ensureSnowOpen();
  const version = dataVersion.parse(await send("system_getdatabundlever")).dataBundleVer;
  try {
    const rules = await definitions(version);
    if (rules.COMMIT_ID !== version) throw new Error("Wrong version");
    verified(rules);
    return rules;
  } catch {
    throw new ApiError(502, "PROTOCOL_ERROR", "未能核实本期悬赏规则，已暂停消耗");
  }
}

const stage = z.object({ id: uint, limit: uint, description: z.string().max(32) });
export function validBoxStages(raw: unknown) {
  const entries = record.safeParse(raw).data;
  if (!entries || Object.keys(entries).length !== BOX_STAGES.length) return false;
  return BOX_STAGES.every(([price, itemId], i) => {
    const row = stage.safeParse(entries[i + 1]).data;
    return row?.id === i + 1 && row.limit === price && row.description === "box_" + (itemId + 3000);
  });
}
const pointInfo = z.object({ role: z.object({ boxPoint: uint, boxPointLastReward: uint.max(9) }) });
function wallet(profile: unknown) {
  const role = pointInfo.safeParse(profile).data?.role;
  if (!role) return null;
  return (
    BoxWalletSchema.safeParse({
      balance: role.boxPoint,
      lastReward: role.boxPointLastReward % BOX_STAGES.length,
    }).data ?? null
  );
}

const jarSlots = z.object({
  role: z.object({
    bottleHelpers: z.object({
      bottleHelper: z.record(
        z.string().regex(/^[0-2]$/),
        z.object({ bottleType: uint.max(2), obtainCnt: uint }),
      ),
    }),
  }),
});
async function jarCount(send: Send) {
  const value = jarSlots.safeParse(
    await send("bottlehelper_getinfo").catch((error: unknown) => {
      if (error instanceof GameFailure && error.rejected) return null;
      throw error;
    }),
  );
  if (!value.success) return null;
  const slots = Object.entries(value.data.role.bottleHelpers.bottleHelper);
  if (slots.some(([key, v]) => Number(key) !== v.bottleType)) return null;
  return slots.reduce((total, [, v]) => total + v.obtainCnt, 0);
}

const activity = z.object({ commonActivityInfo: record });
const taskInfo = z.object({ task: z.record(z.string(), uint) });
function progress(entry: unknown) {
  const { task } = taskInfo.parse(entry);
  // The server omits counters that have not advanced. The map itself is required.
  return Object.fromEntries(SNOW_TASKS.map((key, i) => [key, task[i + 1] ?? 0]));
}
// H5 looks up a marker by mission ID. In live responses positive numeric
// markers can exceed 1. Their magnitude is not a number of claimed tiers.
const missionRecords = z.object({
  record: z
    .record(z.string().regex(/^[1-9]\d{0,9}$/), z.unknown())
    .refine((rows) => Object.keys(rows).length <= 200),
});
const missionMarker = z.union([z.boolean(), uint]);
export function claimedTiers(
  entry: unknown,
  track: SnowTrack,
  counters: Record<string, number> | null,
) {
  const raw = missionRecords.safeParse(entry).data?.record;
  const first = snowMissionId(track, "recruit", 1);
  const belongs = (key: string) => Number(key) >= first && Number(key) < first + 100;
  // An empty map is normal for a new player. An unrelated map must never
  // authorize every tier as unclaimed. Only inspect this track's own IDs.
  const seen = raw && (!Object.keys(raw).length || Object.keys(raw).some(belongs)) ? raw : null;
  return Object.fromEntries(
    SNOW_TASKS.map((task) => {
      if (!seen || !counters) return [task, null];
      let count = 0;
      for (const [i, tier] of snowTiers(task).entries()) {
        const id = snowMissionId(track, task, i + 1);
        if (!Object.hasOwn(seen, id)) continue;
        const flag = missionMarker.safeParse(seen[id]);
        // A malformed entry only invalidates this task, not the other four.
        if (!flag.success) return [task, null];
        if (!flag.data) continue;
        if (i !== count || (counters[task] ?? 0) < tier.target) return [task, null];
        count++;
      }
      return [task, count];
    }),
  );
}
const item = z.union([uint, z.object({ quantity: uint })]);
const packRule = z.object({
  id: uint,
  type: z.literal(1),
  packShow: z
    .array(z.object({ type: uint, itemId: uint, value: uint }))
    .min(1)
    .max(128),
});
function validPack(rules: Awaited<ReturnType<Definitions>>, plan: SnowPackPlan) {
  const pair = SNOW_PACKS[plan.kind];
  const row = packRule.safeParse(record.safeParse(rules.PackConf).data?.[pair.packId]).data;
  const limit = z.object({ openPackNumUplimit: uint }).safeParse(rules.ConstantConf).data;
  return (
    limit &&
    limit.openPackNumUplimit >= snowPackSize(plan) &&
    row?.id === pair.packId &&
    row.packShow.some((r) => r.type === 3 && r.itemId === pair.goldId && r.value === 1)
  );
}

export async function readSnow(
  roleId: string,
  send: Send,
  definitions: Definitions,
  previous?: Pick<SnowOverview, "jars" | "box">,
  pack?: SnowPackPlan,
) {
  ensureSnowOpen();
  const profile = await send("role_getroleinfo");
  if (!readProfileRoleId(profile)) throw new Error("Missing role identity");
  const rules = previous ? undefined : await checkRules(send, definitions);
  if (pack && (!rules || !validPack(rules, pack)))
    throw new ApiError(502, "PROTOCOL_ERROR", "普通道具奖池或批量上限未核实，已停止开启");
  const points = wallet(profile);
  const box =
    points &&
    (previous ? !!previous.box : validBoxStages(await rules?.boxStages?.().catch(() => undefined)))
      ? points
      : null;
  const data = record.parse(await send("activity_get"));
  const body = record.parse(data.body ?? data);
  const events = activity.parse(
    Array.isArray(body.activity) ? body : (body.activity ?? body),
  ).commonActivityInfo;
  const base = progress(events[SNOW_EVENT.id]);
  const wish = events[SNOW_EVENT.wishId];
  const wishProgress = wish === undefined ? null : progress(wish);
  const bag = z.object({ role: z.object({ items: record }) }).parse(profile).role.items;
  const items = Object.fromEntries(
    SNOW_ITEMS.map((id) => {
      const entry = item.parse(Object.hasOwn(bag, id) ? bag[id] : 0);
      return [id, typeof entry === "number" ? entry : entry.quantity];
    }),
  );
  const assets = readAssets(profile);
  const stock = Object.fromEntries(
    Object.keys(SnowOverviewSchema.shape.stock.shape).map((key) => [
      key,
      assets[key as keyof typeof assets],
    ]),
  );
  const jars = previous ? previous.jars : await jarCount(send);
  ensureSnowOpen();
  const overview = SnowOverviewSchema.parse({
    roleId,
    sampledAt: iso(),
    activityId: SNOW_EVENT.id,
    progress: base,
    box,
    wishProgress,
    claimed: {
      snow: claimedTiers(events[SNOW_EVENT.id], "snow", base),
      wish: claimedTiers(wish, "wish", wishProgress),
    },
    items,
    packMaterials: { iron: assets.iron, pearl: assets.pearl },
    stock,
    jars,
  });
  return { overview, profile };
}
