import { z } from "zod";
import type { RoleSettingValues } from "./settings.js";

// The catalog is also used to validate previews. No caller supplies a game command.
export const MarketPackKeySchema = z.enum([
  "event.bm.welcome",
  "event.bm.surprise",
  "event.bm.junior",
  "event.bm.mid",
  "event.bm.senior",
  "event.bm.rods",
  "event.bm.whiteJade",
  "event.bm.shell",
  "event.bm.supply",
]);
export const ApexProductKeySchema = z.enum([
  "event.apexShopCookie",
  "event.apexShopFruit",
  "event.apexShopMirror",
]);
export const AutomationCostKeySchema = z.enum([
  ...MarketPackKeySchema.options,
  ...ApexProductKeySchema.options,
  "club.campUpgradeReputation",
  "club.campBonfireDraw",
  "daily.recruitBuyIfShort",
  "event.colorJadeVein",
]);
export const AutomationApprovalKeySchema = z.enum([
  ...AutomationCostKeySchema.options,
  "club.campSignup",
  "club.monthlyCheer",
]);
export const AutomationKeySchema = z.enum([
  ...AutomationApprovalKeySchema.options,
  "club.campClaimReputationReward",
  "club.bigEventGift",
  "event.apexClaimTask",
  "event.apexClaimBet",
  "event.apexShopEnable",
  "event.tenPalacePack",
  "event.gachaClaimTotal",
  "event.recruitWelfare",
  "other.unlockSkinAdventure",
] as const satisfies readonly (keyof RoleSettingValues)[]);
export type AutomationKey = z.infer<typeof AutomationKeySchema>;
export type AutomationApprovalKey = z.infer<typeof AutomationApprovalKeySchema>;
export type MarketPackKey = z.infer<typeof MarketPackKeySchema>;
export type ApexProductKey = z.infer<typeof ApexProductKeySchema>;
export const AutomationModuleSchema = z.enum([
  "daily-tasks",
  "camp-challenge",
  "apex-challenge",
]);
export type AutomationModule = z.infer<typeof AutomationModuleSchema>;
export function automationModule(key: AutomationKey): AutomationModule {
  if (key.startsWith("club.camp")) return "camp-challenge";
  if (key.startsWith("event.apex")) return "apex-challenge";
  return "daily-tasks";
}
export function automationParent(
  key: AutomationKey,
): keyof RoleSettingValues | undefined {
  if (key === "daily.recruitBuyIfShort") return "daily.recruitEnable";
  if (key === "event.gachaClaimTotal") return "event.gachaWorkshop";
  if (key === "event.apexClaimTask" || key === "event.apexClaimBet")
    return "event.apexEnable";
  if (ApexProductKeySchema.safeParse(key).success)
    return "event.apexShopEnable";
  return undefined;
}
const numericId = z.string().regex(/^[1-9]\d{0,30}$/);
const maxCost = z.int().positive().max(1_000_000);
export const AutomationGrantSchema = z.discriminatedUnion("key", [
  z.strictObject({ key: AutomationCostKeySchema, maxCost }),
  z.strictObject({ key: z.literal("club.campSignup"), legionId: numericId }),
  z.strictObject({
    key: z.literal("club.monthlyCheer"),
    legionId: numericId,
    maxCost: z.literal(1),
  }),
]);
export type AutomationGrant = z.infer<typeof AutomationGrantSchema>;
const grants = z
  .array(AutomationGrantSchema)
  .max(AutomationApprovalKeySchema.options.length)
  .refine((a) => new Set(a.map((g) => g.key)).size === a.length);
// A legacy editor must never inadvertently enable a new choice when saving
// the existing 155 fields or importing an older template.
export const ExtraMarketItemSchema = z.enum([
  "gold",
  "platinum",
  "recruit",
  "redShard",
  "orangeShard",
  "purpleShard",
  "nightmare",
  "rod",
  "goldRod",
  "arenaTicket",
  "whiteJade",
  "colorJade",
  "wrench",
]);
export const PushTorchSchema = z.strictObject({
  itemId: z.literal([1008, 1009, 1010]),
  maxPerDay: z.literal(1),
});
export type PushTorch = z.infer<typeof PushTorchSchema>;
export const TorchPreviewRequestSchema = PushTorchSchema.pick({ itemId: true });
export const TorchPreviewSchema = z.strictObject({
  roleId: z.uuid(),
  checkedAt: z.iso.datetime(),
  itemId: PushTorchSchema.shape.itemId,
  level: z.int().positive(),
  stock: z.int().nonnegative().nullable(),
  activeSeconds: z.int().nonnegative().nullable(),
  durationSeconds: z.literal([600, 1200, 1800]),
  status: z.enum([
    "ready",
    "active",
    "empty",
    "locked",
    "attempted",
    "incomplete",
  ]),
});
export type TorchPreview = z.infer<typeof TorchPreviewSchema>;
export const DailyExtrasSchema = z.strictObject({
  "daily.arenaPass": z.literal(true).optional(),
  // Presence enables 4 hang-up extensions after each hang-up reward claim;
  // keep maxPerDay (1..4) for wire and stored approval compatibility.
  "daily.hangupExtend": z
    .strictObject({ maxPerDay: z.int().min(1).max(4) })
    .optional(),
  "daily.monthlyArena": z
    .strictObject({
      maxPerDay: z.int().min(1).max(10),
      monthlyTarget: z.literal(240),
    })
    .optional(),
});
export type DailyExtras = z.infer<typeof DailyExtrasSchema>;
export const DailyExtrasPreviewRequestSchema = DailyExtrasSchema.refine(
  (v) => Object.keys(v).length > 0,
);
export const DailyExtrasPreviewSchema = z.strictObject({
  roleId: z.uuid(),
  checkedAt: z.iso.datetime(),
  items: z
    .array(
      z.strictObject({
        key: DailyExtrasSchema.keyof(),
        status: z.enum(["ready", "unavailable", "incomplete", "attempted"]),
        planned: z.int().min(0).max(100),
        reason: z.string().min(1).max(160),
      }),
    )
    .max(3),
});
export type DailyExtrasPreview = z.infer<typeof DailyExtrasPreviewSchema>;
export const AutomationOptionsSchema = z.strictObject({
  ...DailyExtrasSchema.shape,
  "push.torch": PushTorchSchema.optional(),
  "living.quizFromGameTable": z.literal(true).optional(),
  // Daily chest batch size: omitted or 10 opens a full batch of 10 (default,
  // matching game client behavior when stock >= 10); explicit 3 opts out to
  // the legacy remaining 1–3 count.
  "daily.woodenChestBatchSize": z.literal([3, 10]).optional(),
  "club.campFormation": z.literal("current").optional(),
  "dungeon.lampSlot": z.enum(["5", "6"]).optional(),
  "dungeon.deepSeaSlot": z.enum(["5", "6"]).optional(),
  "daily.blackMarketFallbackItem": z
    .strictObject({
      item: ExtraMarketItemSchema,
      maxCost: z.int().positive().max(2500),
    })
    .optional(),
});
export type AutomationOptions = z.infer<typeof AutomationOptionsSchema>;
export const AutomationApprovalSchema = z.strictObject({
  roleId: z.uuid(),
  gameRoleId: numericId.nullable(),
  settingsUpdatedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  grants,
  options: AutomationOptionsSchema,
});
export type AutomationApproval = z.infer<typeof AutomationApprovalSchema>;
export const UpdateAutomationApprovalSchema = z
  .strictObject({
    expectedUpdatedAt: z.iso.datetime(),
    expectedSettingsUpdatedAt: z.iso.datetime(),
    expectedGameRoleId: numericId.nullable(),
    grants,
    options: AutomationOptionsSchema.default({}),
  })
  .refine(
    (v) =>
      (v.grants.length === 0 && Object.keys(v.options).length === 0) ||
      v.expectedGameRoleId !== null,
  );
export type UpdateAutomationApproval = z.infer<
  typeof UpdateAutomationApprovalSchema
>;
const keys = z
  .array(AutomationKeySchema)
  .min(1)
  .max(AutomationKeySchema.options.length)
  .refine((items) => new Set(items).size === items.length);
export const AutomationPreviewRequestSchema = z
  .strictObject({
    keys,
    cheerLegionId: numericId.optional(),
  })
  .refine((v) => !v.cheerLegionId || v.keys.includes("club.monthlyCheer"));
export type AutomationPreviewRequest = z.infer<
  typeof AutomationPreviewRequestSchema
>;
export const AutomationExpenseSchema = z
  .strictObject({
    currency: z.enum(["diamond", "item"]),
    itemId: z.int().positive().nullable(),
    amount: z.int().positive(),
    balance: z.int().nonnegative(),
  })
  .refine((x) => (x.currency === "diamond") === (x.itemId === null));
export type AutomationExpense = z.infer<typeof AutomationExpenseSchema>;
export const AutomationCheckSchema = z.strictObject({
  key: AutomationKeySchema,
  module: AutomationModuleSchema,
  status: z.enum([
    "ready",
    "disabled",
    "needs_approval",
    "over_limit",
    "unavailable",
    "incomplete",
    "attempted",
  ]),
  reason: z.string().min(1).max(160),
  expense: AutomationExpenseSchema.nullable(),
  legionId: numericId.nullable(),
});
export type AutomationCheck = z.infer<typeof AutomationCheckSchema>;
export const AutomationPreviewSchema = z.strictObject({
  roleId: z.uuid(),
  gameRoleId: numericId,
  checkedAt: z.iso.datetime(),
  settingsUpdatedAt: z.iso.datetime(),
  approvalUpdatedAt: z.iso.datetime(),
  items: z
    .array(AutomationCheckSchema)
    .min(1)
    .max(AutomationKeySchema.options.length),
});
export type AutomationPreview = z.infer<typeof AutomationPreviewSchema>;
