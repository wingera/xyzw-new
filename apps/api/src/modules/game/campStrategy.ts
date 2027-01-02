import { eq } from "drizzle-orm";
import {
  CampStrategyRecordSchema,
  defaultCampStrategy,
  type UpdateCampStrategy,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { campStrategies } from "../../db/schema/game.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";
import { ApiError } from "../../core/errors.js";

type OwnerRole = Pick<Role, "id" | "createdAt">;
export function readCampStrategy(db: Db, role: OwnerRole) {
  const row = db
    .select()
    .from(campStrategies)
    .where(eq(campStrategies.roleId, role.id))
    .get();
  return CampStrategyRecordSchema.parse(
    row ?? {
      roleId: role.id,
      strategy: defaultCampStrategy(),
      updatedAt: role.createdAt,
    },
  );
}
export function saveCampStrategy(
  db: Db,
  role: OwnerRole,
  body: UpdateCampStrategy,
) {
  return db.transaction(
    () => {
      const current = readCampStrategy(db, role);
      if (current.updatedAt !== body.expectedUpdatedAt)
        throw new ApiError(409, "CONFLICT", "营地策略已更新，请重新核对", [
          current,
        ]);
      const next = {
        roleId: role.id,
        strategy: body.strategy,
        updatedAt: iso(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)),
      };
      db.insert(campStrategies)
        .values(next)
        .onConflictDoUpdate({
          target: campStrategies.roleId,
          set: { strategy: next.strategy, updatedAt: next.updatedAt },
        })
        .run();
      return next;
    },
    { behavior: "immediate" },
  );
}
