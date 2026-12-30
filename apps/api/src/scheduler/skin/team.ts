import { z } from "zod";
import { commands, parseLineupSlots, parsePushSlots } from "@xyzw/protocol";
import type { Send } from "../../modules/game/actions.js";
import { id, numericId, uint } from "../automation/definitions.js";

const profile = z.object({ role: z.object({
  roleId: numericId.transform(Number).pipe(id),
  lordWeaponId: uint.optional(),
}) });
const metadata = z.object({
  presetTeamInfo: z.object({
    roleId: numericId.optional(),
    presetTeamInfo: z.record(z.string(), z.unknown()),
  }),
});
const slotInfo = z.object({
  weapon: z.object({ weaponId: z.int().min(-1) }).nullish(),
  teamInfo: z.record(z.string().regex(/^[0-5]$/), z.unknown()),
});
const readback = z.object({
  teamInfo: z.object({
    roleId: numericId,
    weaponId: uint,
    team: z.record(z.string().regex(/^[0-4]$/), z.object({
      id, index: z.int().min(0).max(4),
    })),
  }),
});

export async function prepareSkinTeam(send: Send, slot: number) {
  const raw = await send("presetteam_getinfo");
  const selected = parsePushSlots(raw).slots[slot - 1];
  if (!selected?.heroCount) return;
  const preset = metadata.parse(raw).presetTeamInfo;
  const source = slotInfo.parse(preset.presetTeamInfo[slot]);
  // A sparse 1..4 alone doesn't establish which end of the roster is empty.
  const zero = Object.hasOwn(source.teamInfo, "0");
  const five = Object.hasOwn(source.teamInfo, "5");
  if (zero === five) return;
  const { role } = profile.parse(await send("role_getroleinfo"));
  if (preset.roleId !== undefined && preset.roleId !== String(role.roleId)) return;
  // Like camp, an older inactive preset without explicit unlock flags must
  // be bound to this profile. Explicit locked slots are never used.
  const heroes = selected.status === "unknown" && preset.roleId
    ? parseLineupSlots(raw).items.find((s) => s.teamId === slot)?.heroes
    : selected.heroes;
  if (!heroes?.length) return;
  const weapon = source.weapon?.weaponId;
  const lordWeaponId = weapon !== undefined && weapon >= 0 ? weapon : role.lordWeaponId;
  if (lordWeaponId === undefined) return;
  const payload = commands.team_setteam.payload.parse({
    teamType: 6, cCMonsterId: 0, petUId: "", lordWeaponId,
    battleTeam: Object.fromEntries(
      heroes.map(({ position, heroId }) => [position - (five ? 1 : 0), heroId]),
    ),
  });
  const query = { targetId: role.roleId, teamType: 6, cCMonsterId: 0 };
  const read = async () => {
    const { teamInfo } = readback.parse(await send("role_gettargetteam", query));
    if (teamInfo.roleId !== String(role.roleId)) throw new Error("Wrong tower team owner");
    return teamInfo;
  };
  await read();
  return async () => {
    // SyncTeamResp may contain a large roleTeam snapshot. Check its owner
    // when present, then independently verify the actual mode-6 lineup.
    const reply = z.object({
      success: z.literal(true).optional(),
      roleTeam: z.object({ roleId: numericId }).optional(),
    }).parse(await send("team_setteam", payload));
    if (reply.roleTeam && reply.roleTeam.roleId !== String(role.roleId))
      throw new Error("Wrong tower team acknowledgement");
    const after = await read();
    if (after.weaponId !== lordWeaponId ||
        Object.keys(after.team).length !== heroes.length ||
        Object.entries(payload.battleTeam).some(([pos, heroId]) =>
          after.team[pos]?.id !== heroId || after.team[pos]?.index !== Number(pos)))
      throw new Error("Tower team not confirmed");
  };
}
