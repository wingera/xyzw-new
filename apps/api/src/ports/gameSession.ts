import type { H5Identity } from "@xyzw/contracts";
import type { EnterBattlefield } from "@xyzw/shared";
import type { Send } from "../core/gameCommand.js";
import type { Role } from "../db/schema/roles.js";

export type GameSessionOptions = {
  onReserved?: () => void;
  skipDailySnapshot?: boolean;
  onCancel?: (reconnectAfter?: string) => void;
};

// Both HTTP operations and background resource batches use the scheduler's
// single reservation. Consumers only see the capabilities they need.
export interface GameSessions {
  role(owner: string, id: string): Role;
  withGame<T>(
    current: Role,
    work: (send: Send, enter: EnterBattlefield, connectedRole: () => Role) => Promise<T>,
    signal: AbortSignal,
    options?: GameSessionOptions,
  ): Promise<T>;
}

export type VerifiedH5Identity = Required<
  Pick<H5Identity, "gameRoleId" | "serverId">
>;
