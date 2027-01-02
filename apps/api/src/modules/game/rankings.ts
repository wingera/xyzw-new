import {
  RankingSchema,
  type RankingRequest,
  type Ranking,
} from "@xyzw/contracts";
import {
  parsePlayerRanking,
  parseClubRanking,
  parseClubRoster,
  parseTowerRanking,
} from "@xyzw/protocol";
import { iso } from "../../core/time.js";
import { safeAvatarUrl } from "../../core/avatar.js";
import { guessAlliance } from "./war/warRules.js";
import type { Send } from "../../core/gameCommand.js";

export async function readRanking(
  roleId: string,
  request: RankingRequest,
  send: Send,
): Promise<Ranking> {
  const { board } = request;
  const finish = (data: object) =>
    RankingSchema.parse({ ...data, roleId, checkedAt: iso(), board });
  switch (board) {
    case "server":
    case "peak": {
      const data =
        board === "peak"
          ? await send("arena_getarearank", { rankType: 1 })
          : await send("rank_getserverrank");
      return finish({
        items: parsePlayerRanking(data, board).map((row) => ({
          ...row,
          avatarUrl: safeAvatarUrl(row.avatarUrl),
        })),
      });
    }
    case "club":
    case "gold": {
      const range =
        board === "gold"
          ? {
              startRank: request.group * 100 - 99,
              endRank: request.group * 100,
            }
          : undefined;
      const data = range
        ? await send("legionwar_getgoldmonthwarrank", range)
        : await send("legion_getarearank");
      const items = parseClubRanking(data, range).map(
        ({ announcement, ...row }) => ({
          ...row,
          alliance: guessAlliance(announcement),
        }),
      );
      return finish({ ...request, ...range, items });
    }
    case "tower": {
      const group = parseClubRoster(await send("legion_getinfo"));
      const ranked = parseTowerRanking(
        group,
        await send("evotower_getlegionjoinmembers"),
      );
      return finish({
        ...ranked,
        items: ranked.items.map((row) => ({
          ...row,
          avatarUrl: safeAvatarUrl(row.avatarUrl),
        })),
      });
    }
  }
}
