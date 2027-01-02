import { z } from "zod";
import { TeamIdSchema } from "@xyzw/contracts";
import type { Send } from "../../core/gameCommand.js";

const team = z.object({
  presetTeamInfo: z.object({ useTeamId: TeamIdSchema }),
});
export class FormationUnconfirmed extends Error {}
export async function formation<T>(
  send: Send,
  target: string | number,
  work: () => Promise<T>,
  beforeSwitch?: () => void,
  restoreAfter = true,
) {
  const read = async () =>
    team.parse(await send("presetteam_getinfo")).presetTeamInfo.useTeamId;
  const previous = await read(),
    requested = TeamIdSchema.parse(Number(target));
  if (previous === requested) return work();
  async function change(teamId: number) {
    try {
      await send("presetteam_saveteam", { teamId });
      if ((await read()) !== teamId) throw new FormationUnconfirmed();
    } catch (error) {
      if (!beforeSwitch) throw error;
      throw new FormationUnconfirmed();
    }
  }
  beforeSwitch?.();
  let confirmed = false;
  try {
    // The server may already have switched when its first reply is lost.
    await change(requested);
    confirmed = true;
    return await work();
  } finally {
    if (restoreAfter || !confirmed) await change(previous);
  }
}
