import { z } from "zod";
import type { MarketPackKey } from "@xyzw/contracts";
import { id, reward, uint, counts, hasVerifiedPrices } from "../../config/gameRules.js";
import {
  check,
  expense,
  quantity,
  requireEvidence,
  skip,
  type Inspect,
  type Plan,
} from "./inspect.js";

// Match the entire basket. Positions and historical merchandise ids are not
// stable across stores (in particular, merchandise 1408 is not a jade pack).
const baskets = {
  "event.bm.welcome": [
    [1001, 5],
    [1006, 1000],
  ],
  "event.bm.surprise": [
    [1001, 10],
    [1003, 2000],
  ],
  "event.bm.junior": [[1003, 6000]],
  "event.bm.mid": [
    [2004, 10],
    [2003, 10],
    [2002, 10],
    [2001, 10],
  ],
  "event.bm.senior": [
    [1001, 40],
    [3007, 50],
  ],
  "event.bm.rods": [
    [1011, 30],
    [1012, 30],
  ],
  "event.bm.whiteJade": [[1022, 2000]],
  "event.bm.shell": [[1033, 10]],
  "event.bm.supply": [
    [1016, 2000],
    [1026, 3000],
  ],
  "event.recruitWelfare": [[1001, 5]],
} as const satisfies Record<
  MarketPackKey | "event.recruitWelfare",
  readonly (readonly [number, number])[]
>;
type StoreKey = keyof typeof baskets;
const store = z.object({
  buyType: uint,
  itemId: uint,
  goodsList: z.array(z.unknown()).min(1).max(100),
});
const product = z.object({
  price: uint,
  limit: id.max(1000),
  paymentType: uint.optional(),
  buyType: uint.optional(),
  costItemID: z.literal(0).optional(),
  costItemId: z.literal(0).optional(),
  rewardList: z
    .array(reward.extend({ ext: z.literal(0).optional() }))
    .min(1)
    .max(10),
});
const activityTime = z
  .union([uint, z.date().transform((d) => d.getTime())])
  .refine((n) => Number.isSafeInteger(n) && n >= 0);
const events = z.object({
  activity: z
    .array(
      z.object({
        id: id,
        type: uint,
        openTime: activityTime,
        endTime: activityTime.refine((n) => n > 0),
        data: z.unknown(),
      }),
    )
    .max(500),
  myStoreInfo: z.record(z.string(), z.unknown()),
});
function match(key: StoreKey, value: unknown) {
  const goods = product.safeParse(value).data;
  if (!goods) return;
  const expected = baskets[key];
  if (
    goods.rewardList.length !== expected.length ||
    !expected.every(([itemId, n]) =>
      goods.rewardList.some((r) => r.itemId === itemId && r.value === n),
    )
  )
    return;
  return goods;
}
async function activeOffers(ctx: Inspect) {
  const raw = z
    .record(z.string(), z.unknown())
    .parse(await ctx.read("activity_get"));
  const body = z.record(z.string(), z.unknown()).parse(raw.body ?? raw);
  const info = events.parse(
    Array.isArray(body.activity) ? body : body.activity,
  );
  const active = info.activity.filter(
    (x) => x.openTime <= ctx.now && x.endTime > ctx.now,
  );
  check(new Set(active.map((a) => a.id)).size === active.length);
  return { active, usage: info.myStoreInfo };
}
type ActiveOffers = Awaited<ReturnType<typeof activeOffers>>;

function offer({ active, usage }: ActiveOffers, key: StoreKey) {
  const welfare = key === "event.recruitWelfare";
  const week = active.filter((x) => x.type === 1);
  if (welfare && week.length !== 1) return;
  const candidates = active
    .filter((x) => x.type === 4)
    .flatMap((x) => {
      const data = store.safeParse(x.data).data;
      if (
        !data ||
        data.itemId !== 0 ||
        (data.buyType !== 3 && !(welfare && data.buyType === 0))
      )
        return [];
      if (
        !welfare &&
        !data.goodsList.some((g) => match("event.bm.welcome", g)) &&
        !data.goodsList.some((g) => match("event.bm.surprise", g))
      )
        return [];
      return data.goodsList.flatMap((raw, index) => {
        const goods = match(key, raw);
        if (
          !goods ||
          [goods.paymentType, goods.buyType].some(
            (x) => x !== undefined && x !== data.buyType,
          ) ||
          (welfare ? goods.price !== 0 || goods.limit !== 1 : goods.price === 0)
        )
          return [];
        const complete = z
          .object({ complete: counts })
          .parse(usage[x.id]).complete;
        const used = complete[index] ?? 0;
        check(used <= goods.limit);
        return [
          {
            id: x.id,
            index,
            used,
            limit: goods.limit,
            price: goods.price,
            start: x.openTime,
            end: welfare ? Math.min(x.endTime, week[0]!.endTime) : x.endTime,
            week: welfare ? week[0]!.id : null,
          },
        ];
      });
    });
  check(candidates.length <= 1);
  return candidates[0];
}
export async function market(ctx: Inspect, key: StoreKey): Promise<Plan> {
  const before = offer(await activeOffers(ctx), key);
  if (!before) return skip("当前没有可核实的对应活动商品");
  if (before.used >= before.limit) return skip("本期已达领取或购买上限");
  const cost = before.price ? expense(ctx.role, null, before.price) : undefined;
  return {
    reason: before.price
      ? "本期黑市商品、金砖价格与限额已核对"
      : "招募周免费领取 5 张招募令",
    expense: cost,
    work: {
      command: "activity_buystoregoods",
      fingerprint: JSON.stringify(before),
      payload: { activityId: before.id, goodsIndex: before.index, buyNum: 1 },
      validUntil: before.end,
      verify: async (after) => {
        const next = offer(await activeOffers(after), key);
        return (
          !!next &&
          next.id === before.id &&
          next.index === before.index &&
          next.price === before.price &&
          next.week === before.week &&
          next.limit === before.limit &&
          next.start === before.start &&
          next.end === before.end &&
          next.used === before.used + 1 &&
          (!cost || after.role.diamond === cost.balance - cost.amount)
        );
      },
    },
  };
}
export async function recruitPurchase(ctx: Inspect): Promise<Plan> {
  const { role, values } = ctx;
  const state = requireEvidence(role.dailyTask.complete);
  const used = z
    .int()
    .min(-1)
    .parse(state[4] ?? 0);
  const target = Number(values["daily.recruitTimes"]);
  if (used < 0 || used >= target) return skip("当日招募目标已完成");
  const freeAt = uint.parse(
    requireEvidence(role.statistics)["recruit:one:free"] ?? 0,
  );
  check(freeAt * 1000 <= ctx.now);
  const tickets = quantity(role, 1001);
  const shortage =
    target - used - (freeAt * 1000 < ctx.midnight ? 1 : 0) - tickets;
  if (shortage !== 1) return skip("扣除免费次数和已有招募令后，缺口不等于一张");
  const offers = await activeOffers(ctx);
  const welfare = offers.active.some((event) => event.type === 1)
    ? requireEvidence(offer(offers, "event.recruitWelfare"))
    : null;
  if (welfare && welfare.used < welfare.limit)
    return skip("本期招募周免费福利待领，暂停补购招募令");
  const rules = await ctx.rules();
  // ItemConf 1001 has a direct diamond price of 300 in this verified release.
  // Regular store goods 6 is a ten-pack and must never substitute for one ticket.
  check(
    hasVerifiedPrices(rules.COMMIT_ID) &&
      z
        .object({ recruitTicketId: z.literal(1001) })
        .safeParse(rules.ConstantConf).success,
  );
  const cost = expense(role, null, 300);
  return {
    reason: "只差一张招募令，按单张金砖价补购",
    expense: cost,
    work: {
      command: "system_buyitem",
      fingerprint: JSON.stringify([used, tickets, freeAt, welfare]),
      validUntil: welfare?.end,
      payload: { itemId: 1001, buyNum: 1 },
      verify: (after) =>
        after.role.diamond === cost.balance - 300 &&
        quantity(after.role, 1001) === tickets + 1,
    },
  };
}
