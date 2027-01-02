import { z } from "zod";
import type { AutomationOptions, RoleSettingValues } from "@xyzw/contracts";
import { dataVersion, hasVerifiedPrices } from "../config/gameRules.js";
import type { Send } from "../core/gameCommand.js";

type ShopKey = Extract<keyof RoleSettingValues, `club.shop.${string}`>;
export type Settings = () => RoleSettingValues;
export type ReadOptions = () => AutomationOptions;
const uint = z.int().nonnegative();
const purchases = z.object({
  buyGoods: z.record(z.string().regex(/^\d+$/), uint),
});
const quantity = z.union([
  uint,
  z.object({ quantity: uint }).transform((i) => i.quantity),
]);
export const wallet = z.object({
  role: z.object({
    items: z.record(z.string(), z.unknown()),
    dailyTask: z.object({ dailyTime: uint.positive() }),
  }),
});
export function balance(items: Record<string, unknown>, itemId: number) {
  const amount = quantity.safeParse(items[itemId]);
  return amount.success ? amount.data : undefined;
}

// LegionStoreConf (da6870e190). The setting names do not follow the store order.
export const goods = {
  "club.shop.ingot.skinCoin": [1, 1019, 2, 5],
  "club.shop.ingot.legionCoin": [2, 1019, 100, 1],
  "club.shop.ingot.advanceStone": [3, 1019, 100, 1],
  "club.shop.ingot.iron": [4, 1019, 100, 1],
  "club.shop.ingot.whiteJade": [5, 1019, 100, 1],
  "club.shop.ingot.fourSaintsShard": [6, 1019, 40, 1],
  "club.shop.cheer.redShard": [7, 2101, 20, 1],
  "club.shop.cheer.whiteJade": [8, 2101, 20, 1],
  "club.shop.cheer.legionCoin": [9, 2101, 20, 1],
  "club.shop.cheer.advanceStone": [10, 2101, 20, 20],
  "club.shop.cheer.iron": [11, 2101, 20, 20],
  "club.shop.cheer.starMirror": [12, 2101, 150, 1],
  "club.shop.goldSalt.spiritShell": [101, 1035, 100, 1],
  "club.shop.goldSalt.pearl": [102, 1035, 100, 1],
  "club.shop.goldSalt.whiteJade": [103, 1035, 100, 1],
  "club.shop.goldSalt.legionCoin": [104, 1035, 100, 1],
  "club.shop.crystal.blueJade": [201, 1038, 10, 60],
  "club.shop.crystal.redJade": [202, 1038, 10, 60],
  "club.shop.crystal.cookie": [203, 1038, 10, 60],
  "club.shop.crystal.fruit": [204, 1038, 10, 60],
  "club.shop.crystal.egg": [205, 1038, 1, 4],
} as const satisfies Record<ShopKey, readonly [number, number, number, number]>;
export const shopKeys = Object.keys(goods) as ShopKey[];

export async function shopClub(
  send: Send,
  settings: Settings,
  stamp: number,
  reserve: (key: ShopKey) => boolean,
) {
  const choices = shopKeys.filter((key) => settings()[key]);
  if (!choices.length) return;
  const read = async () =>
    purchases.parse(await send("legion_storegoodslist")).buyGoods;
  let bought = await read();
  for (const key of choices) {
    const [id, currency, cost, limit] = goods[key];
    const used = bought[id] ?? 0;
    if (!settings()[key] || used >= limit) continue;
    const { role } = wallet.parse(await send("role_getroleinfo"));
    if (role.dailyTask.dailyTime !== stamp)
      throw new Error("Club store day changed");
    if (
      (balance(role.items, currency) ?? 0) < cost ||
      !settings()[key] ||
      !reserve(key)
    )
      continue;
    await send("legion_storebuygoods", { id, num: 0 });
    bought = await read();
    if (bought[id] !== used + 1) throw new Error("Club purchase not confirmed");
  }
}

const single = z.object({
  goodsList: z.record(
    z.string(),
    z.object({
      buy_quantity: uint,
      discount: z.number().min(0).max(1).optional(),
    }),
  ),
});
// GoodsConf and StoreConf 1, version da6870e190. Only diamond purchases
// with one purchase allowed per entry are supported. No wooden box exists.
export const fallbackGoods = {
  bronze: [1, 400],
  gold: [2, 375],
  platinum: [3, 625],
  stone: [4, 300],
  iron: [5, 200],
  recruit: [6, 2500],
  redShard: [7, 400],
  orangeShard: [8, 300],
  purpleShard: [9, 200],
  nightmare: [10, 1000],
  rod: [11, 1000],
  goldRod: [12, 2500],
  arenaTicket: [13, 300],
  whiteJade: [14, 1600],
  colorJade: [15, 500],
  wrench: [16, 800],
  wood: null,
} as const satisfies Record<
  | RoleSettingValues["daily.blackMarketFallbackItem"]
  | NonNullable<AutomationOptions["daily.blackMarketFallbackItem"]>["item"],
  readonly [number, number] | null
>;
const fallbackWallet = z.object({
  role: z.object({
    diamond: uint,
    levelId: uint,
    dailyTask: z.object({ dailyTime: uint }),
  }),
});
export async function fallbackBuy(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  log: (message: string, level: "warn") => void,
  stamp: number,
  options: ReadOptions = () => ({}),
) {
  const override = options()["daily.blackMarketFallbackItem"];
  const item = override?.item ?? settings()["daily.blackMarketFallbackItem"];
  const goods = fallbackGoods[item];
  if (!goods) {
    log("黑市没有已核实的木质宝箱商品，跳过兜底", "warn");
    return false;
  }
  const [goodsId, price] = goods;
  const version = dataVersion.safeParse(
    await send("system_getdatabundlever"),
  ).data;
  if (!version || !hasVerifiedPrices(version.dataBundleVer)) {
    log("黑市商品版本未经核实，跳过兜底", "warn");
    return false;
  }
  const read = async () =>
    single.parse(await send("store_goodslist", { storeId: 1 })).goodsList[
      goodsId
    ];
  const row = await read();
  if (!row || row.buy_quantity !== 0 || row.discount === undefined)
    return false;
  const cost = Math.round(
    price * (Math.round(row.discount * 10) === 0 ? 1 : row.discount),
  );
  const before = fallbackWallet.parse(await send("role_getroleinfo")).role;
  const v = settings();
  const actual = options()["daily.blackMarketFallbackItem"];
  if (
    !v["daily.blackMarket"] ||
    !v["daily.blackMarketFallbackBuy"] ||
    (actual?.item ?? v["daily.blackMarketFallbackItem"]) !== item ||
    actual?.maxCost !== override?.maxCost ||
    (override && cost > override.maxCost) ||
    before.dailyTask.dailyTime !== stamp ||
    before.levelId < 30 ||
    cost < 1 ||
    before.diamond < cost ||
    !reserve()
  )
    return false;
  await send("store_buy", { goodsId });
  const next = await read();
  const after = fallbackWallet.parse(await send("role_getroleinfo")).role;
  if (
    next?.buy_quantity !== 1 ||
    after.dailyTask.dailyTime !== stamp ||
    after.diamond !== before.diamond - cost
  )
    throw new Error("Fallback purchase not confirmed");
  return true;
}
