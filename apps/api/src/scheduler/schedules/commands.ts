import type { GameModuleKey } from "@xyzw/shared";
import { gameDate } from "../../core/gameCalendar.js";
import { type Send, GameFailure } from "../../core/gameCommand.js";
import { defaultPaceWait, type PaceWait } from "../../modules/game/battles.js";
import { taskReads } from "./report.js";

const PROFILE_INTERVAL_MS = 250;
// Several long jobs were throttled after ~20 reads in 8–14 seconds. This
// is a conservative local budget, not a claim about the server's quota.
const PROFILE_WINDOW_MS = 10_000;
const PROFILE_LIMIT = 3;
const throttled = "游戏服务拒绝请求（操作太快，请稍后再试）";

// One per job, shared by its modules. Never reuse a pre-write profile as a
// readback. The session still checks the role lock and pause state on each send.
export function taskCommands(
  log: (message: string, level?: "warn") => void,
  signal: AbortSignal,
  wait: PaceWait = defaultPaceWait,
) {
  let stage = "建立游戏连接";
  let readsOnly = true;
  const profiles: number[] = [];
  let profileQueue: Promise<void> = Promise.resolve();
  const failures = new WeakMap<Error, string>();

  async function profile(send: Send, day: string, payload?: Record<string, unknown>) {
    async function issue(backoff = 0) {
      const now = Date.now();
      const last = profiles.at(-1);
      const delay = Math.max(
        backoff,
        last === undefined ? 0 : last + PROFILE_INTERVAL_MS - now,
        profiles.length < PROFILE_LIMIT ? 0 : profiles[0]! + PROFILE_WINDOW_MS - now,
      );
      if (delay > 0) await wait(delay, signal);
      signal.throwIfAborted();
      if (day !== gameDate()) throw new Error("Task day changed");
      if (profiles.length === PROFILE_LIMIT) profiles.shift();
      profiles.push(Date.now());
      return send("role_getroleinfo", payload);
    }
    try {
      return await issue();
    } catch (error) {
      if (
        !(
          error instanceof GameFailure &&
          error.rejected &&
          error.message === throttled
        )
      )
        throw error;
      log("角色查询被限流，等待 10 秒后仅重试本次查询", "warn");
      return issue(PROFILE_WINDOW_MS);
    }
  }

  function enqueueProfile(send: Send, payload?: Record<string, unknown>) {
    const day = gameDate();
    const read = profileQueue.then(() => profile(send, day, payload));
    profileQueue = read.then(() => {}, () => {});
    return read;
  }

  function forModule(module: GameModuleKey, send: Send): Send {
    stage = module;
    return async (command, payload) => {
      const operation = module + " / " + command;
      stage = operation;
      if (!taskReads.has(command)) readsOnly = false;
      try {
        const data =
          command === "role_getroleinfo"
            ? await enqueueProfile(send, payload)
            : await send(command, payload);
        log("已收到回包 " + command);
        return data;
      } catch (error) {
        // A failed write may be followed by a successful verification read
        // or formation restore before the original exception is rethrown.
        if (error instanceof Error) failures.set(error, operation);
        throw error;
      }
    };
  }
  return {
    forModule,
    failedAt: (error: unknown) =>
      (error instanceof Error && failures.get(error)) || stage,
    get readsOnly() {
      return readsOnly;
    },
  };
}
