import { z } from "zod";
import { WarReportSchema } from "./battle.js";
import { AllianceHintSchema } from "../war.js";
import { ReceiptItemSchema } from "../operations.js";
import { onShanghaiDate } from "../resources.js";

const context = { roleId: z.uuid(), checkedAt: z.iso.datetime() };
const id = z.string().regex(/^[1-9]\d{0,31}$/);
const text = z.string().trim().min(1).max(100).nullable();
const power = z
  .string()
  .regex(/^\d{1,40}$/)
  .nullable();
const count = z.int().nonnegative();
const rank = z.int().positive().nullable();
const page = z.int().min(1).max(100);
const ranked = {
  rank,
  name: text,
  power,
  serverId: id.nullable(),
  score: count.nullable(),
};
const reward = ReceiptItemSchema.omit({ key: true });
const attack = z.strictObject({
  foughtAt: z.iso.datetime(),
  opponentId: id.nullable(),
  name: text,
  clubName: text,
  power,
  monsterId: z.int().positive().nullable(),
  difficulty: count.nullable(),
  isWin: z.boolean().nullable(),
  rewards: z.array(reward).max(100).nullable(),
});
const draw = z.strictObject({
  createdAt: z.iso.datetime(),
  rewardIndex: count.nullable(),
  reward: reward.nullable(),
});
const group = z.strictObject({
  ...ranked,
  clubId: id,
  division: count.nullable(),
});
const player = z.strictObject({ ...ranked, playerId: id, clubName: text });
const unique = (ids: string[]) => new Set(ids).size === ids.length;
export const CampRecordsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["attack", "group", "player"]) }),
  z.strictObject({ kind: z.literal("draw"), page }),
]);
export type CampRecordsRequest = z.infer<typeof CampRecordsRequestSchema>;
export const CampRecordsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...context,
    kind: z.literal("attack"),
    items: z.array(attack).max(1000),
  }),
  z.strictObject({
    ...context,
    kind: z.literal("draw"),
    page,
    last: z.boolean(),
    items: z.array(draw).max(100),
  }),
  z.strictObject({
    ...context,
    kind: z.literal("group"),
    items: z
      .array(group)
      .max(500)
      .refine((rows) => unique(rows.map((r) => r.clubId))),
  }),
  z.strictObject({
    ...context,
    kind: z.literal("player"),
    myRank: player.nullable(),
    items: z
      .array(player)
      .max(1000)
      .refine((rows) => unique(rows.map((r) => r.playerId))),
  }),
]);
export type CampRecords = z.infer<typeof CampRecordsSchema>;

export const SaltGroupsRequestSchema = z.strictObject({ date: z.iso.date() });
export type SaltGroupsRequest = z.infer<typeof SaltGroupsRequestSchema>;
const saltClub = z.strictObject({
  clubId: id,
  name: text,
  rank,
  serverId: id.nullable(),
  power,
  seasonScore: count.nullable(),
  battleScore: count.nullable(),
  alliance: AllianceHintSchema,
});
export const SaltGroupsSchema = z
  .strictObject({
    ...context,
    date: z.iso.date(),
    source: z.enum(["live", "history"]),
    status: z.enum(["available", "not_grouped", "no_records"]),
    currentClubId: id.nullable(),
    items: z.array(saltClub).max(500),
  })
  .refine(
    (v) =>
      unique(v.items.map((r) => r.clubId)) &&
      v.date <=
        new Date(Date.parse(v.checkedAt) + 28800000)
          .toISOString()
          .slice(0, 10) &&
      (v.source !== "live" || onShanghaiDate(v.checkedAt, v.date)) &&
      (v.items.length
        ? v.status === "available"
        : v.status === (v.source === "live" ? "not_grouped" : "no_records")),
  );
export type SaltGroups = z.infer<typeof SaltGroupsSchema>;

export const PeachLiveRequestSchema = z.strictObject({});
const liveClub = WarReportSchema.shape.own
  .extend({ id })
  .strict()
  .refine(
    (v) =>
      v.memberCount === v.members.length &&
      v.kills === v.members.reduce((n, m) => n + m.kills, 0) &&
      unique(v.members.flatMap((m) => (m.id ? [m.id] : []))),
  );
export const PeachLiveSchema = z
  .discriminatedUnion("status", [
    z.strictObject({
      ...context,
      date: z.iso.date(),
      status: z.enum(["outside_window", "not_matched"]),
    }),
    z.strictObject({
      ...context,
      date: z.iso.date(),
      status: z.literal("available"),
      own: liveClub,
      opponent: liveClub,
    }),
  ])
  .refine(
    (v) =>
      onShanghaiDate(v.checkedAt, v.date) &&
      (v.status !== "available" ||
        (v.own.id !== v.opponent.id &&
          unique(
            [...v.own.members, ...v.opponent.members].flatMap((m) =>
              m.id ? [m.id] : [],
            ),
          ))),
  );
export type PeachLive = z.infer<typeof PeachLiveSchema>;

const contactSource = z.enum(["friends", "following"]);
const contact = z.strictObject({
  playerId: id,
  name: text,
  power,
  serverId: id.nullable(),
  displayServerId: id.nullable(),
  level: count.nullable(),
  online: z.boolean().nullable(),
  avatarUrl: z.string().max(1024).nullable().optional(),
});
const selectedProfile = z.strictObject({
  playerId: id,
  name: text,
  power,
  level: count.nullable(),
  serverName: text,
  clubName: text,
  avatarUrl: z.string().max(1024).nullable().optional(),
  heroes: z
    .array(
      z.strictObject({
        slot: z.int().min(1).max(5),
        heroId: z.int().positive(),
      }),
    )
    .max(5)
    .refine(
      (rows) =>
        unique(rows.map((h) => String(h.slot))) &&
        unique(rows.map((h) => String(h.heroId))),
    )
    .nullable(),
});
export const GameContactsRequestSchema = z.strictObject({
  source: contactSource,
  targetId: z.int().positive().optional(),
});
export type GameContactsRequest = z.infer<typeof GameContactsRequestSchema>;
export const GameContactsSchema = z
  .strictObject({
    ...context,
    source: contactSource,
    selfId: id,
    selfServerId: id.optional(),
    items: z.array(contact).max(500),
    profile: selectedProfile.nullable(),
  })
  .refine(
    (v) =>
      unique(v.items.map((row) => row.playerId)) &&
      (!v.profile ||
        (v.profile.playerId !== v.selfId &&
          v.items.some((row) => row.playerId === v.profile?.playerId))),
  );
export type GameContacts = z.infer<typeof GameContactsSchema>;
