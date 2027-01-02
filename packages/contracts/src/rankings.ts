import { z } from "zod";
import { AllianceHintSchema } from "./war.js";

const gameId = z.string().regex(/^[1-9]\d{0,31}$/);
const name = z.string().trim().min(1).max(100).nullable();
const power = z
  .string()
  .regex(/^\d{1,40}$/)
  .nullable();
const count = z.int().nonnegative();
const group = z.literal([1, 2, 3, 4, 5]);
export const RankingRequestSchema = z.discriminatedUnion("board", [
  z.strictObject({ board: z.enum(["peak", "server", "club", "tower"]) }),
  z.strictObject({ board: z.literal("gold"), group }),
]);
export type RankingRequest = z.infer<typeof RankingRequestSchema>;

const context = { roleId: z.uuid(), checkedAt: z.iso.datetime() };
const identity = { name, serverId: gameId.nullable(), power };
const ranked = {
  ...identity,
  rank: z.int().positive().nullable(),
  score: z.int().nullable(),
  redQuench: count.nullable().optional(),
};
const player = z.strictObject({
  ...ranked,
  playerId: gameId,
  avatarUrl: z.string().max(1024).nullable().optional(),
});
const club = z.strictObject({
  ...ranked,
  clubId: gameId,
  alliance: AllianceHintSchema,
});
export const TowerProgressSchema = z.strictObject({
  towerId: count,
  chapter: z.int().positive(),
  floor: z.int().min(1).max(10),
});
const member = z.strictObject({
  ...identity,
  playerId: gameId,
  avatarUrl: z.string().max(1024).nullable().optional(),
  progress: TowerProgressSchema.nullable(),
});
export const RankingSchema = z
  .discriminatedUnion("board", [
    z.strictObject({
      ...context,
      board: z.enum(["peak", "server"]),
      items: z.array(player).max(1000),
    }),
    z.strictObject({
      ...context,
      board: z.literal("club"),
      items: z.array(club).max(1000),
    }),
    z.strictObject({
      ...context,
      board: z.literal("gold"),
      group,
      startRank: z.int().min(1).max(401),
      endRank: z.int().min(100).max(500),
      items: z.array(club).max(100),
    }),
    z.strictObject({
      ...context,
      board: z.literal("tower"),
      clubId: gameId,
      clubName: name,
      unmatchedCount: count.max(500),
      items: z.array(member).max(500),
    }),
  ])
  .refine((value) => {
    const ids = value.items.map((row) =>
      "playerId" in row ? row.playerId : row.clubId,
    );
    if (new Set(ids).size !== ids.length) return false;
    if (value.board === "tower")
      return value.items.every(
        ({ progress: p }) =>
          !p ||
          (p.chapter === Math.floor(p.towerId / 10) + 1 &&
            p.floor === (p.towerId % 10) + 1),
      );
    if (value.board !== "gold") return true;
    return (
      value.startRank === value.group * 100 - 99 &&
      value.endRank === value.group * 100 &&
      value.items.every(
        ({ rank }) =>
          rank === null || (rank >= value.startRank && rank <= value.endRank),
      )
    );
  });
export type Ranking = z.infer<typeof RankingSchema>;

export const OpponentHeroSchema = z.object({
  slot: z.int().min(1).max(5),
  heroId: z.int().positive(),
  name: z.string().max(100).optional(),
  level: count.optional(),
  power: z.string().max(40).optional(),
  star: count.optional(),
  skinId: z.int().positive().optional(),
  redQuench: count.optional(),
  quenchHoles: count.optional(),
  holyBeastActive: z.boolean().optional(),
  holyBeastLevel: count.optional(),
  holyBeastStars: count.optional(),
});
export type OpponentHero = z.infer<typeof OpponentHeroSchema>;

export const SparringPetSchema = z.strictObject({
  petId: z.int().positive(),
  name: z.string().trim().min(1).max(100).optional(),
  level: count.optional(),
  starId: z.int().positive().optional(),
  star: count.max(105).optional(),
  showStar: count.max(20).optional(),
  evolution: z.int().min(0).max(2).optional(),
  redQuench: count.optional(),
  quenchHoles: count.optional(),
});
export type SparringPet = z.infer<typeof SparringPetSchema>;

export const DuelSummarySchema = z.strictObject({
  targetId: gameId,
  targetVerified: z.boolean(),
  selfVerified: z.boolean().optional(),
  selfName: name,
  selfServer: gameId.nullable(),
  selfAvatarUrl: z.string().max(1024).nullable().optional(),
  opponentAvatarUrl: z.string().max(1024).nullable().optional(),
  selfDefeated: count.max(5).nullable(),
  opponentDefeated: count.max(5).nullable(),
  timeSource: z.enum(["game", "observed"]),
  selfHeroes: z.array(OpponentHeroSchema).max(5).optional(),
  opponentHeroes: z.array(OpponentHeroSchema).max(5).optional(),
  selfPet: SparringPetSchema.nullable().optional(),
  opponentPet: SparringPetSchema.nullable().optional(),
});
export type DuelSummary = z.infer<typeof DuelSummarySchema>;
export const DuelImageParamsSchema = z.strictObject({
  roleId: z.uuid(),
  reportId: z.uuid(),
});
export const DuelImageSchema = z
  .string()
  .max(32768)
  .startsWith("<svg")
  .endsWith("</svg>");

export const SparringSideSummarySchema = z.strictObject({
  name: name.optional(),
  server: z.string().trim().min(1).max(64).nullable().optional(),
  power: power.optional(),
  avatarUrl: z.string().max(1024).nullable().optional(),
  clubName: name.optional(),
  redQuench: count.nullable().optional(),
  quenchHoles: count.nullable().optional(),
  holyBeastCount: count.max(5).nullable().optional(),
  pet: SparringPetSchema.nullable().optional(),
});
export type SparringSideSummary = z.infer<typeof SparringSideSummarySchema>;
