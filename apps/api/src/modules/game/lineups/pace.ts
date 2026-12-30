import { ApiError } from "../../../plugins/errorHandler.js";
import { GameFailure } from "../../../scheduler/gameFailure.js";
import type { Send } from "../actions.js";
import { defaultPaceWait, type PaceWait } from "../battles.js";
import { shanghaiDay } from "../reports.js";

// Local pacing, not a claim about the game server's rate-limit window.
// Unknown commands are writes for retry purposes.
const reads = new Set<Parameters<Send>[0]>([
  "role_getroleinfo",
  "presetteam_getinfo",
  "system_getdatabundlever",
]);
const queryGap = 250;
const repeatGap = 500;
const backoff = 2000;
const profileWindow = 10_000;
const profileLimit = 3;
const tooFast = "游戏服务拒绝请求（操作太快，请稍后再试）";

// One wrapper for the whole confirmed application, including nested
// quotes and readbacks. Each call gets a fresh reply on the same session.
export function paceLineup(
  send: Send,
  signal: AbortSignal,
  wait: PaceWait = defaultPaceWait,
  mode: "reviewed" | "restore" = "reviewed",
): Send {
  const day = shanghaiDay();
  const lastRead = new Map<Parameters<Send>[0], number>();
  // Full restores can run dozens of nested checks. Space bursts across
  // stages as well as individual requests. Never share data between reads.
  const profiles: number[] = [];
  let nextRead = 0;
  let retried = false;
  return async (command, payload) => {
    const read = reads.has(command);
    async function issue(retry = false) {
      signal.throwIfAborted();
      if (read) {
        const profile = mode === "restore" && command === "role_getroleinfo";
        const previous = lastRead.get(command);
        const due = Math.max(
          nextRead,
          previous === undefined ? 0 : previous + repeatGap,
          profile && profiles.length === profileLimit
            ? profiles[0]! + profileWindow
            : 0,
        );
        const delay = Math.max(retry ? backoff : 0, due - Date.now());
        if (delay > 0) await wait(delay, signal);
        signal.throwIfAborted();
        const now = Date.now();
        if (profile) {
          if (profiles.length === profileLimit) profiles.shift();
          profiles.push(now);
        }
        lastRead.set(command, now);
      }
      if (day !== shanghaiDay())
        throw new ApiError(409, "CONFLICT", "已跨游戏日，请重新同步并预览阵容");
      // Never wait inside the write reservation. Leave time for a change
      // to settle before the next read instead.
      try {
        return await send(command, payload);
      } finally {
        nextRead = Date.now() + (read ? queryGap : repeatGap);
      }
    }
    let retry = false;
    for (;;) {
      try {
        return await issue(retry);
      } catch (error) {
        if (
          !read ||
          !(error instanceof GameFailure) ||
          !error.rejected ||
          error.message !== tooFast
        )
          throw error;
        if (retried)
          throw new ApiError(
            502,
            "PROTOCOL_ERROR",
            "阵容查询仍被游戏服限流，已停止。请稍后同步当前阵容并重新预览。",
          );
        retried = true;
        retry = true;
      }
    }
  };
}
