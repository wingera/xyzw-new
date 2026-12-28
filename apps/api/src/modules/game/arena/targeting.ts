import { z } from "zod";
import {
  ArenaSmartBattleOptionsSchema,
  sortArenaTargetsByWinRatePreference,
  type ArenaAvoid,
  type ArenaRecordItem,
  type ArenaSmartBattleOptions,
  type ResourceAction,
} from "@xyzw/contracts";
import {
  parseArenaCandidates,
  parseArenaTeam,
  parseOpponent,
} from "@xyzw/protocol";
import { GameFailure } from "../../../scheduler/gameFailure.js";
import type { Send } from "../actions.js";

export interface ArenaSelection {
  options: ArenaSmartBattleOptions;
  history: readonly ArenaRecordItem[];
  selfId: string | null;
  verifyRefresh: () => Promise<void>;
}

export function hasArenaOptions(action: ResourceAction) {
  return (
    action.actionId === "arena" &&
    Object.keys(ArenaSmartBattleOptionsSchema.shape).some((key) =>
      Object.hasOwn(action, key),
    )
  );
}

const numericId = z.int().positive();
const normalize = (value: string) => value.trim().toLowerCase();

export async function chooseArenaTarget(
  send: Send,
  guard: (() => void) | undefined,
  avoid?: ArenaAvoid,
  selection?: ArenaSelection,
  onLog?: (message: string) => void,
) {
  const manual = new Map(
    selection?.options.manualLineups?.map((entry) => [
      entry.key,
      entry.lineupType,
    ]),
  );
  const skipped = new Set(avoid?.lineupTypes?.map(normalize));
  for (const refresh of [false, true]) {
    guard?.();
    if (refresh) onLog?.("候选全部命中避战，刷新候选池…");
    let rawPool: unknown;
    try {
      rawPool = await send("arena_getareatarget", { refresh });
    } catch (error) {
      if (
        error instanceof GameFailure &&
        error.rejected &&
        error.message.includes("暂无可匹配的竞技场对手")
      ) {
        onLog?.("竞技场暂无可匹配对手");
        break;
      }
      throw error;
    }
    const pool = parseArenaCandidates(rawPool);
    guard?.();
    // Refresh can have its own cost. Never count a change during refresh
    // as payment for a fight that has not been issued yet.
    if (refresh && selection) await selection.verifyRefresh();
    if (!pool.length) {
      onLog?.("候选池为空");
      break;
    }
    const players = selection
      ? sortArenaTargetsByWinRatePreference(
          pool,
          selection.options.preferredWinRate,
          selection.history,
        )
      : pool;
    if (selection && selection.history.length > 0) {
      const statsMap = new Map<string, { wins: number; total: number }>();
      for (const rec of selection.history) {
        if (!rec.opponentRoleId || typeof rec.isWin !== "boolean") continue;
        const curr = statsMap.get(rec.opponentRoleId) ?? { wins: 0, total: 0 };
        curr.total += 1;
        if (rec.isWin) curr.wins += 1;
        statsMap.set(rec.opponentRoleId, curr);
      }
      const topHints = players
        .filter((p) => p.roleId !== selection.selfId && statsMap.has(p.roleId))
        .slice(0, 3)
        .map((p) => {
          const st = statsMap.get(p.roleId)!;
          const rate = Math.round((st.wins / st.total) * 100);
          return `${p.name ?? p.roleId}(${rate}%,${st.wins}/${st.total})`;
        });
      if (topHints.length > 0) {
        onLog?.(`优先候选：${topHints.join(" | ")}`);
      }
    }
    for (const player of players) {
      const { roleId, name } = player;
      if (roleId === selection?.selfId) continue;
      const label = name ? `${name}(${roleId})` : `ID ${roleId}`;
      const targetId = numericId.parse(Number(roleId));
      if (avoid?.roleIds?.includes(targetId)) {
        onLog?.(`跳过对手 ${label}（ID避战）`);
        continue;
      }
      let lineup =
        manual.get(roleId) ??
        (name ? manual.get("name:" + name) : undefined) ??
        player.lineupType;
      if (lineup && skipped.has(normalize(lineup))) {
        onLog?.(`跳过对手 ${label}（流派 ${lineup}）`);
        continue;
      }
      if (avoid?.heroIds || (!lineup && skipped.size)) {
        guard?.();
        const raw = await send("role_gettargetteam", {
          targetId,
          teamType: 1,
          cCMonsterId: 0,
        });
        guard?.();
        if (avoid?.heroIds) {
          const { heroes } = parseOpponent(raw, targetId);
          if (
            !heroes.length ||
            heroes.some((h) => avoid.heroIds!.includes(h.heroId))
          ) {
            onLog?.(`跳过对手 ${label}（武将避战）`);
            continue;
          }
        }
        if (!lineup && skipped.size) {
          try {
            lineup = parseArenaTeam(raw, roleId).lineupType;
          } catch {
            lineup = null;
          }
        }
      }
      if (skipped.size && (!lineup || skipped.has(normalize(lineup)))) {
        onLog?.(`跳过对手 ${label}（流派 ${lineup ?? "未核实"}）`);
        continue;
      }
      onLog?.(`选中对手 ${label}（${lineup ?? "未知流派"}）`);
      return targetId;
    }
    if (!selection?.options.refreshOnAllSkipped) break;
  }
  if (!avoid && !selection) throw new Error("Missing arena opponent");
  onLog?.("未找到可用目标");
  return undefined;
}
