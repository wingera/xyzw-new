import { createClient, type GameProtocolOptions } from "./transport/client.js";
export type { GameProtocolOptions };
export { battlefieldHost } from "./transport/client.js";
export { decodeFrame, decodeLoginFrame } from "./transport/frame.js";
export * from "./commands/reports.js";
export * from "./commands/battles.js";
export { parseArenaRecords } from "./commands/arena/records.js";
export {
  parseArenaArea,
  parseArenaCandidates,
  parseArenaRanking,
  parseArenaStatistics,
  parseArenaTeam,
} from "./commands/arena/players.js";
export { parseFishingCounters } from "./commands/fishing.js";
export { parseCurrentLineups } from "./commands/lineups.js";
export { parseLineupQuenches } from "./commands/lineupQuench.js";
export * from "./commands/campRecords.js";
export * from "./commands/warGroups.js";
export * from "./commands/contacts.js";
export * from "./commands/operationState.js";
export * from "./commands/operationEvents.js";
export {
  roleOperationCommands,
  isRoleOperation,
  type RoleOperationCommand,
  type RoleOperationRequest,
} from "./commands/roleOperations.js";
export { parseBattlefield } from "./commands/battlefield.js";
export {
  parseCampParticipant,
  parseCampPreview,
  parseCampRoster,
  parseCampTeam,
  parsePeachTeam,
} from "./commands/camp.js";
export { bon, DataReader, DataWriter } from "./bon/codec.js";
export { compressLz4, decompressLz4 } from "./bon/lz4.js";
export {
  H5_BIN_MAX_BYTES,
  pack,
  prepareH5Bin,
  unpack,
} from "./bon/envelope.js";
export { commands, summarize, type CommandName } from "./commands/registry.js";
export function createGameProtocolAdapter(options: GameProtocolOptions = {}) {
  return createClient(options);
}
export {
  parsePushStage,
  parsePushSlots,
  parseLineupSlots,
} from "./commands/push.js";
export * from "./commands/rankings.js";
export { parseSelfPet, resolveOpponentPet } from "./commands/sparring/pet.js";
export { extractHeroSkinId } from "./commands/heroAppearance.js";
export { parseReceipt, parseConsumptionCooldown } from "./commands/receipts.js";
export {
  automationReadNames,
  type AutomationReadName,
} from "./commands/automation.js";
