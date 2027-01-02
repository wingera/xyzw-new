import type {
  AutomationPreview,
  AutomationPreviewRequest,
  CampPreview,
  CampStrategy,
  CampStrategyPreview,
  DailyExtras,
  DailyExtrasPreview,
  PushTorch,
  TorchPreview,
} from "@xyzw/contracts";
import type { Send } from "../core/gameCommand.js";
import type { Role } from "../db/schema/roles.js";

export interface AutomationPreviews {
  automation(role: Role, send: Send, input: AutomationPreviewRequest): Promise<AutomationPreview>;
  extras(role: Role, send: Send, input: DailyExtras): Promise<DailyExtrasPreview>;
  torch(role: Role, send: Send, id: PushTorch["itemId"]): Promise<TorchPreview>;
}

export type ReadTeam = (id: number) => Promise<unknown>;

export interface CampPreviews {
  camp(roleId: string, reserveCount: number, readInfo: () => Promise<unknown>): Promise<CampPreview>;
  strategy(
    roleId: string,
    strategy: CampStrategy,
    read: <T>(work: (info: unknown, team: ReadTeam) => Promise<T>) => Promise<T>,
  ): Promise<CampStrategyPreview>;
}
