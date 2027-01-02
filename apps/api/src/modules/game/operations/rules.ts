import { z } from "zod";
import type { GameOperationKind } from "@xyzw/contracts";
import { gameTableVersion, readGameTable } from "../../../config/gameTables.js";
import type { HttpTransport } from "../../../infrastructure/transport.js";
import type { Send } from "../../../core/gameCommand.js";

const primary = z.object({
  COMMIT_ID: gameTableVersion,
  HeroOrder: z.unknown().optional(),
  HeroConf: z.unknown().optional(),
  HeroStarSpend: z.unknown().optional(),
  ConstantConf: z.unknown().optional(),
  ClubWarScheduleConf: z.unknown().optional(),
  ClubWarChestConf: z.unknown().optional(),
  ClubWarConstantConf: z.unknown().optional(),
  EvoTowerScheduleConf: z.unknown().optional(),
  EvoTowerTaskConf: z.unknown().optional(),
  EvoTowerClubPrivilegeConf: z.unknown().optional(),
  ActMergeItemCostProgressConf: z.unknown().optional(),
  ActMergeProgressConf: z.unknown().optional(),
  ActMergeItemConf: z.unknown().optional(),
});
const secondary = z.object({
  ResearchConf: z.unknown().optional(),
  LegionResearchConf: z.unknown().optional(),
  BookConf: z.unknown().optional(),
});
const levelTable = z.object({ HeroLvSpend: z.unknown() });
export type OperationRules = Partial<
  z.infer<typeof primary> &
    z.infer<typeof secondary> &
    z.infer<typeof levelTable>
>;
type Table = "config" | "config_ap" | "level";
const sources: Partial<Record<GameOperationKind, Table[]>> = {
  "book.upgrade": ["config", "config_ap"],
  "research.upgrade": ["config", "config_ap"],
  "research.reset": ["config", "config_ap"],
  "camp.replaceReward": ["config"],
  "tower.buyEnergy": ["config"],
  "tower.claimTask": ["config"],
  "tower.claimPrivilege": ["config"],
  "merge.auto": ["config"],
  "merge.claimCost": ["config"],
  "hero.upgradeLevel": ["config", "level"],
  "hero.setLevels": ["config", "level"],
  "hero.upgradeOrder": ["config"],
  "hero.upgradeStar": ["config"],
};
export class RulesUnavailable extends Error {}
export async function operationVersion(kind: GameOperationKind, send: Send) {
  if (!sources[kind]) return null;
  return z
    .object({ dataBundleVer: gameTableVersion })
    .parse(await send("system_getdatabundlever")).dataBundleVer;
}
export function operationRules(transport?: HttpTransport) {
  let activeVersion: string | undefined;
  const pending = new Map<Table, Promise<OperationRules>>();
  function read(version: string, table: Table) {
    const existing = pending.get(table);
    if (existing) return existing;
    const promise = readGameTable(version, table, transport).then((raw) => {
      if (table === "config") {
        const parsed = primary.parse(raw);
        if (parsed.COMMIT_ID !== version) throw new RulesUnavailable();
        return parsed;
      }
      return table === "config_ap"
        ? secondary.parse(raw)
        : levelTable.parse(raw);
    });
    pending.set(table, promise);
    void promise.catch(() => {
      if (pending.get(table) === promise) pending.delete(table);
    });
    return promise;
  }
  return async (
    kind: GameOperationKind,
    version: string | null,
  ): Promise<OperationRules> => {
    const tables = sources[kind];
    if (!tables) return {};
    if (!version) throw new RulesUnavailable();
    if (activeVersion !== version) {
      pending.clear();
      activeVersion = version;
    }
    try {
      const parts = await Promise.all(
        tables.map((name) => read(version, name)),
      );
      return parts.reduce<OperationRules>(
        (acc, part) => ({ ...acc, ...part }),
        {},
      );
    } catch {
      throw new RulesUnavailable();
    }
  };
}
export type OperationRulesLoader = ReturnType<typeof operationRules>;

export const natural = z.int().nonnegative();
export const positive = z.int().positive();
export function rows<T extends z.ZodType>(
  raw: unknown,
  schema: T,
  key: "id" | "Id" | "ID" | "mergeItemId" = "id",
  limit = 512,
) {
  const source = z
    .record(z.string().regex(/^(?:0|[1-9]\d{0,10})$/), z.unknown())
    .parse(raw);
  const entries = Object.entries(source);
  if (!entries.length || entries.length > limit) throw new RulesUnavailable();
  return entries.map(([k, value]) => {
    const row = schema.parse(value);
    if (!row || typeof row !== "object" || Reflect.get(row, key) !== Number(k))
      throw new RulesUnavailable();
    return row as z.output<T>;
  });
}
export function rule<T extends z.ZodType>(
  raw: unknown,
  index: number,
  schema: T,
): z.output<T> {
  if (!raw || typeof raw !== "object" || !Object.hasOwn(raw, String(index)))
    throw new RulesUnavailable();
  const row = schema.parse(Reflect.get(raw, String(index)));
  if (!row || typeof row !== "object" || Reflect.get(row, "id") !== index)
    throw new RulesUnavailable();
  return row;
}
export function one<T>(matches: T[]) {
  if (matches.length !== 1) throw new RulesUnavailable();
  return matches[0]!;
}
