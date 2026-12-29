import type { GameModuleKey } from "@xyzw/shared";
import { gameDate, type Send } from "../../modules/game/actions.js";
import { defaultPaceWait, type PaceWait } from "../../modules/game/battles.js";
import { GameFailure } from "../gameFailure.js";
import { taskReads } from "./report.js";

const PROFILE_INTERVAL_MS = 250;
const PROFILE_BACKOFF_MS = 1000;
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
  let lastProfile: number | undefined;
  const failures = new WeakMap<Error, string>();

  async function profile(send: Send, payload?: Record<string, unknown>) {
    const day = gameDate();
    async function issue(delay: number) {
      if (delay > 0) await wait(delay, signal);
      signal.throwIfAborted();
      if (day !== gameDate()) throw new Error("Task day changed");
      lastProfile = Date.now();
      return send("role_getroleinfo", payload);
    }
    try {
      return await issue(
        lastProfile === undefined
          ? 0
          : Math.max(0, PROFILE_INTERVAL_MS - (Date.now() - lastProfile)),
      );
    } catch (error) {
      if (
        !(
          error instanceof GameFailure &&
          error.rejected &&
          error.message === throttled
        )
      )
        throw error;
      log("角色查询被限流，等待 1 秒后仅重试本次查询", "warn");
      return issue(PROFILE_BACKOFF_MS);
    }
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
            ? await profile(send, payload)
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
