import {
  GameOperationOptionsSchema,
  type GameOperationOptionsRequest,
} from "@xyzw/contracts";
import {
  operationHeroOptions,
  operationPearlOptions,
  operationLegion,
  researchOf,
  parseRewardPool,
} from "@xyzw/protocol";
import type { Db } from "../../../db/client.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { conflict } from "../../../core/errors.js";
import type { Send } from "../../../core/gameCommand.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import { operationBinding, operationProfile } from "./planner.js";
import { operationVersion, rows, type OperationRulesLoader } from "./rules.js";
import { research } from "./research.js";

export async function operationOptions(
  db: Db,
  role: Role,
  { section }: GameOperationOptionsRequest,
  send: Send,
  load: OperationRulesLoader,
) {
  const day = shanghaiDay();
  const { actor, binding } = await operationProfile(db, role, send);
  const gameRoleId = actor.roleId;
  const finish = (selection: object) => {
    if (
      day !== shanghaiDay() ||
      operationBinding(db, role, gameRoleId) !== binding
    )
      throw conflict();
    return GameOperationOptionsSchema.parse({
      roleId: role.id,
      gameRoleId,
      checkedAt: iso(),
      section,
      ...selection,
    });
  };
  switch (section) {
    case "heroes":
      return finish({ items: operationHeroOptions(actor) });
    case "pearls":
      return finish(operationPearlOptions(actor));
    case "camp": {
      const legionId = operationLegion(actor);
      const { phase, boxId, rewards } = parseRewardPool(
        await send("club_getinfo"),
        gameRoleId,
        legionId,
      );
      return finish({ phase, boxId, items: rewards });
    }
    case "research": {
      const kind = "research.upgrade";
      const config = await load(kind, await operationVersion(kind, send));
      const current = researchOf(actor);
      const items = rows(config.ResearchConf, research, "ID", 84).map(
        (row) => ({
          researchId: row.ID,
          type: row.work,
          level: current[row.ID] ?? 0,
          maxLevel: row.researchMaxLevel,
        }),
      );
      return finish({ items });
    }
  }
}
