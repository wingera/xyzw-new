import type { DirectRole } from "./direct.js";

export function previewContext(owner: string, token: string, roleId: string) {
  return "preview:" + owner + ":" + token + ":" + roleId;
}
export function previewItem(role: DirectRole) {
  return {
    id: role.id,
    name: role.name,
    server: role.server,
    serverId: role.serverId,
    power: role.power,
    slot: Math.floor(role.serverId / 1_000_000),
  };
}
