import { createHash } from "node:crypto";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import {
  parseArenaArea,
  parseArenaCandidates,
  parseArenaRanking,
  parseArenaStatistics,
  parseArenaTeam,
} from "@xyzw/protocol";
import type { Db } from "../../../db/client.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../plugins/auth.js";
import { ApiError } from "../../../plugins/errorHandler.js";
import { GameFailure } from "../../../scheduler/gameFailure.js";
import { readProfileRoleId } from "../../wechat/direct.js";
import type { Send } from "../actions.js";
import { monthlyPeriod } from "../monthly.js";
import { readArenaTickets } from "../resources.js";
import {
  arenaScoreToday,
  publicAvatar,
  readArenaRecords,
  syncArenaRecords,
} from "./store.js";

const active = z.object({
  presetTeamInfo: z.object({ useTeamId: c.TeamIdSchema }),
});
const unsupported = z.union([
  z.object({ success: z.literal(false) }),
  z.object({ rankType: z.literal(1) }),
]);
async function ranking(send: Send) {
  let data: unknown;
  try {
    data = await send("arena_getarearank", { rankType: 0 });
  } catch (error) {
    // Never issue extra commands on cancellation, expiry or an invalid frame.
    if (!(error instanceof GameFailure && error.rejected)) throw error;
    data = { success: false };
  }
  if (unsupported.safeParse(data).success)
    return {
      ...parseArenaRanking(await send("arena_getarearank", { rankType: 1 }), 1),
      rankSource: "peak_fallback" as const,
    };
  return { ...parseArenaRanking(data, 0), rankSource: "area_rank" as const };
}

type Player = ReturnType<typeof parseArenaCandidates>[number];
function candidate({
  serverId: _server,
  headImg,
  ...rest
}: Player): c.ArenaTargetCandidate {
  return { ...rest, avatarUrl: publicAvatar(headImg) };
}

async function enrich(
  send: Send,
  list: Array<
    Pick<
      c.ArenaRankItem,
      "roleId" | "name" | "avatarUrl" | "lineupType" | "heroIds"
    > & {
      isSelf?: boolean;
    }
  >,
) {
  const queue = list.filter(
    (v) => !v.isSelf && (!v.name || !v.lineupType || !v.avatarUrl),
  );
  async function worker() {
    for (let row = queue.shift(); row; row = queue.shift()) {
      const targetId = Number(row.roleId);
      if (!Number.isSafeInteger(targetId)) continue;
      let raw: unknown;
      try {
        raw = await send("role_gettargetteam", {
          targetId,
          teamType: 1,
          cCMonsterId: 0,
        });
      } catch (error) {
        if (error instanceof GameFailure && error.rejected) continue;
        // Stop dispatching after cancellation, expiry or a transport failure.
        queue.length = 0;
        throw error;
      }
      try {
        const detail = parseArenaTeam(raw, row.roleId);
        row.name ??= detail.name;
        row.avatarUrl ??= publicAvatar(detail.headImg);
        row.lineupType ??= detail.lineupType;
        if (detail.heroIds) row.heroIds ??= detail.heroIds;
      } catch {
        // An unverified optional profile must not replace the board entry.
      }
    }
  }
  // All issued reads must finish before withGame releases this role.
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(3, queue.length) }, worker),
  );
  for (const result of workers)
    if (result.status === "rejected") throw result.reason;
}

const SAFE_ARENA_ERRORS = new Set([
  "Ambiguous arena lists",
  "Conflicting arena identity",
  "Missing arena player",
  "Duplicate arena player",
  "Ambiguous arena team",
  "Arena ranking identity mismatch",
  "Arena opponent is self",
  "Missing arena record time",
  "Missing arena record evidence",
  "Missing arena records",
  "Inconsistent arena record",
  "Conflicting arena record identity",
]);

function describeArenaFailure(stage: string, error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof GameFailure)
    return new ApiError(502, "PROTOCOL_ERROR", error.message);
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    const path = first?.path.length ? first.path.join(".") : "root";
    const code = first?.code ?? "invalid";
    return new ApiError(
      502,
      "PROTOCOL_ERROR",
      `游戏服务未返回有效结果（${stage}: ${path} ${code}）`,
    );
  }
  const detail =
    error instanceof Error && SAFE_ARENA_ERRORS.has(error.message)
      ? error.message
      : "parse_error";
  return new ApiError(
    502,
    "PROTOCOL_ERROR",
    `游戏服务未返回有效结果（${stage}: ${detail}）`,
  );
}

function runStage<T>(stage: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw describeArenaFailure(stage, error);
  }
}

async function runStageAsync<T>(stage: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw describeArenaFailure(stage, error);
  }
}

export async function arenaOverview(
  db: Db,
  role: Role,
  send: Send,
  request: c.ArenaOverviewRequest,
) {
  const profile = await send("role_getroleinfo");
  const { gameRoleId, stats, tickets } = runStage("profile", () => ({
    gameRoleId: readProfileRoleId(profile) ?? role.gameRoleId,
    stats: parseArenaStatistics(profile),
    tickets: readArenaTickets(profile),
  }));
  const activeTeamId =
    active.safeParse(await send("presetteam_getinfo")).data?.presetTeamInfo
      .useTeamId ?? null;
  let area: { rank: number | null; score: number | null } = {
    rank: null,
    score: null,
  };
  try {
    const rawArea = await send("arena_startarea");
    area = runStage("area", () => parseArenaArea(rawArea));
  } catch (error) {
    if (!(error instanceof GameFailure && error.rejected))
      throw describeArenaFailure("area", error);
  }
  const board = await runStageAsync("ranking", () => ranking(send));
  if (board.self.roleId && gameRoleId && gameRoleId !== board.self.roleId)
    throw describeArenaFailure(
      "ranking",
      new Error("Arena ranking identity mismatch"),
    );
  const selfId = gameRoleId ?? board.self.roleId;
  const myRow = board.list.find((row) => row.roleId === selfId);
  const rankList = board.list.slice(0, 20).map((row) => ({
    ...candidate(row),
    serverId: row.serverId,
    isSelf: row.roleId === selfId,
  }));
  if (request.enrichTopLineups) await enrich(send, rankList);
  let candidates: c.ArenaTargetCandidate[] = [];
  if (request.includeCandidates) {
    try {
      const rawCandidates = await send("arena_getareatarget", {
        refresh: false,
      });
      candidates = runStage("candidates", () =>
        parseArenaCandidates(rawCandidates)
          .filter((row) => row.roleId !== selfId)
          .slice(0, 50)
          .map(candidate),
      );
    } catch (error) {
      if (!(error instanceof GameFailure && error.rejected))
        throw describeArenaFailure("candidates", error);
    }
  }
  const now = Date.now();
  let synced: ReturnType<typeof syncArenaRecords> | null = null;
  if (request.syncRecords) {
    try {
      const rawRecords = await send("arena_getbattlerecord");
      synced = runStage("records", () =>
        syncArenaRecords(db, role.id, selfId, rawRecords, now),
      );
    } catch (error) {
      if (!(error instanceof GameFailure && error.rejected))
        throw describeArenaFailure("records", error);
    }
  }
  const history = synced ?? readArenaRecords(db, role.id, now);
  if (candidates.length > 0) {
    const rankById = new Map(rankList.map((row) => [row.roleId, row]));
    const recById = new Map<string, (typeof history.items)[number]>();
    for (const rec of history.items) {
      if (rec.opponentRoleId && !recById.has(rec.opponentRoleId)) {
        recById.set(rec.opponentRoleId, rec);
      }
    }
    for (const item of candidates) {
      const ranked = rankById.get(item.roleId);
      const rec = recById.get(item.roleId);
      item.avatarUrl ??= ranked?.avatarUrl ?? rec?.opponentAvatarUrl ?? null;
      item.name ??= ranked?.name ?? rec?.opponentName ?? null;
      item.lineupType ??= ranked?.lineupType ?? rec?.detectedLineupType ?? null;
      if (ranked?.heroIds) item.heroIds ??= ranked.heroIds;
    }
    if (request.enrichTopLineups) {
      // A partial or rejected ranking lookup must not be retried for the same
      // player in the candidate list during this refresh.
      await enrich(
        send,
        candidates.slice(0, 12).filter((row) => !rankById.has(row.roleId)),
      );
    }
  }
  return runStage("schema", () =>
    c.ArenaOverviewSchema.parse({
      roleId: role.id,
      checkedAt: iso(now),
      activityOpen: monthlyPeriod(now).arenaOpen,
      openWindow: "06:00-22:00",
      rankSource: board.rankSource,
      self: {
        gameRoleId: selfId,
        rank:
          area.rank ??
          (board.rankSource === "area_rank"
            ? (myRow?.rank ?? board.self.rank)
            : null) ??
          stats.rank,
        score:
          area.score ??
          (board.rankSource === "area_rank"
            ? (myRow?.score ?? board.self.score)
            : null) ??
          stats.score,
        todayScoreDelta: arenaScoreToday(history.items, now),
        tickets,
        activeTeamId,
      },
      rankList,
      candidates,
      recordsSyncedCount: synced?.syncedCount ?? null,
      ...(request.knownRecordsDigest &&
        request.knownRecordsDigest ===
          createHash("sha256").update(JSON.stringify(history.items)).digest("hex") &&
        { recordsUnchanged: true }),
    }),
  );
}
