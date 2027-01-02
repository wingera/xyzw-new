import { commandFailure, GameFailure, type Send } from "../../core/gameCommand.js";
import type { GameProtocolAdapter, BattlefieldTarget } from "@xyzw/shared";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";
import { unseal } from "../../infrastructure/crypto.js";
import { saveRoleProfile } from "../../modules/roles/profile.js";
import { renewableReads, type DirectRenewal } from "../../modules/wechat/renewal.js";
import type { EmitTaskEvent } from "./events.js";

export function createGameConnection({
  db, adapter, key, emit, renew,
}: {
  db: Db;
  adapter: Pick<GameProtocolAdapter, "connect" | "getStatus" | "sendCommand">;
  key: string;
  emit: EmitTaskEvent;
  renew?: DirectRenewal;
}) {
  async function connectGame(current: Role, battlefield?: BattlefieldTarget) {
    const { id, userId } = current;
    const token = unseal(key, "role:" + userId + ":" + id, current.encrypted);
    try {
      await adapter.connect(id, token, battlefield);
    } catch {
      throw new GameFailure("游戏 WSS 连接建立失败");
    }
  }

  function connection(owner: string, id: string, reconnectAfter?: string) {
    emit(owner, {
      type: "role.connection.changed",
      ts: iso(),
      payload: {
        roleId: id,
        state: adapter.getStatus(id),
        ...(reconnectAfter ? { reconnectAfter } : {}),
      },
    });
  }
  // One command session per reservation, including all modules of a task.
  // After the first command no reconnect can replay work or stale readbacks.
  function commandSession(
    initial: Role,
    check: () => void,
    skipDailySnapshot = false,
  ) {
    let current = initial,
      first = true,
      blocked = false;
    const send: Send = async (command, payload) => {
      check();
      if (blocked) throw commandFailure("游戏角色凭证已过期");
      const mayRefresh = first && renewableReads.has(command);
      first = false;
      const issue = () => adapter.sendCommand(current.id, { command, payload });
      let result = await issue();
      check();
      if (!result.ok && result.errorMessage === "游戏角色凭证已过期") {
        // A caller may intentionally catch a failed optional read. Never
        // let it continue on a disconnected or unverified replacement socket.
        blocked = true;
        const fresh =
          renew && mayRefresh && result.command === command
            ? await renew(current, check)
            : undefined;
        check();
        if (fresh) {
          current = fresh.role;
          connection(current.userId, current.id);
          result =
            command === "role_getroleinfo"
              ? { command, ok: true, data: fresh.profile }
              : await issue();
          check();
          blocked = !result.ok || result.command !== command;
        }
      }
      if (result.command !== command) throw commandFailure();
      if (!result.ok) throw commandFailure(result.errorMessage);
      if (command === "role_getroleinfo")
        saveRoleProfile(db, current, result.data, { skipDailySnapshot });
      return result.data;
    };
    return { send, current: () => current };
  }

  return { connectGame, connection, commandSession };
}
export type GameConnection = ReturnType<typeof createGameConnection>;
