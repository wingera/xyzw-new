import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { parseArenaRecords } from "@xyzw/protocol";
import type { Db } from "../../../db/client.js";
import { arenaRecords, arenaWorkspaces } from "../../../db/schema/arena.js";
import { iso } from "../../../core/time.js";
import { ApiError } from "../../../core/errors.js";
import { safeAvatarUrl } from "../../../core/avatar.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";

const retentionDays = 30;
const maxRecords = 500;
const cutoff = (now: number) => iso(now - retentionDays * 86400000);
const byRole = (roleId: string) => eq(arenaRecords.roleId, roleId);
const workspace = (db: Db, roleId: string) =>
  db
    .select()
    .from(arenaWorkspaces)
    .where(eq(arenaWorkspaces.roleId, roleId))
    .get();

export function publicAvatar(value: unknown) {
  return c.ArenaAvatarUrlSchema.safeParse(safeAvatarUrl(value)).data ?? null;
}

export function readPreferences(db: Db, roleId: string) {
  const row = workspace(db, roleId);
  return c.ArenaPreferencesSchema.parse({
    ...(row?.preferences ?? c.defaultArenaPreferences()),
    roleId,
    updatedAt: row?.preferencesUpdatedAt ?? null,
  });
}

export function savePreferences(
  db: Db,
  roleId: string,
  input: c.UpdateArenaPreferencesRequest,
) {
  const { expectedUpdatedAt, ...preferences } = input;
  return db.transaction(
    () => {
      const current = readPreferences(db, roleId);
      if (current.updatedAt !== expectedUpdatedAt)
        throw new ApiError(409, "CONFLICT", "竞技场偏好已更新，请重新核对", [
          current,
        ]);
      const preferencesUpdatedAt = iso(
        Math.max(
          Date.now(),
          current.updatedAt ? Date.parse(current.updatedAt) + 1 : 0,
        ),
      );
      const changes = { preferences, preferencesUpdatedAt };
      db.insert(arenaWorkspaces)
        .values({ roleId, ...changes })
        .onConflictDoUpdate({ target: arenaWorkspaces.roleId, set: changes })
        .run();
      return readPreferences(db, roleId);
    },
    { behavior: "immediate" },
  );
}

export function pruneArenaHistory(db: Db, now = Date.now()) {
  db.delete(arenaRecords)
    .where(lt(arenaRecords.foughtAt, cutoff(now)))
    .run();
}

export function readArenaRecords(db: Db, roleId: string, now = Date.now()) {
  const rows = db
    .select()
    .from(arenaRecords)
    .where(
      and(
        byRole(roleId),
        gte(arenaRecords.foughtAt, cutoff(now)),
        lte(arenaRecords.foughtAt, iso(now)),
      ),
    )
    .orderBy(desc(arenaRecords.foughtAt), desc(arenaRecords.id))
    .limit(maxRecords)
    .all();
  return c.ArenaRecordsResponseSchema.parse({
    roleId,
    updatedAt: workspace(db, roleId)?.recordsUpdatedAt ?? null,
    retentionDays,
    items: rows.map((row) => {
      if (
        row.roleId !== row.item.roleId ||
        row.id !== row.item.id ||
        row.foughtAt !== row.item.foughtAt
      )
        throw new Error("Inconsistent arena record");
      return row.item;
    }),
  });
}

function merge(
  previous: c.ArenaRecordItem | undefined,
  fresh: c.ArenaRecordItem,
) {
  if (!previous) return fresh;
  if (
    previous.foughtAt !== fresh.foughtAt ||
    (previous.opponentRoleId &&
      fresh.opponentRoleId &&
      previous.opponentRoleId !== fresh.opponentRoleId)
  )
    throw new Error("Conflicting arena record identity");
  return {
    ...fresh,
    direction:
      fresh.direction === "unknown" ? previous.direction : fresh.direction,
    opponentRoleId: fresh.opponentRoleId ?? previous.opponentRoleId,
    opponentName: fresh.opponentName ?? previous.opponentName,
    opponentAvatarUrl: fresh.opponentAvatarUrl ?? previous.opponentAvatarUrl,
    detectedLineupType: fresh.detectedLineupType ?? previous.detectedLineupType,
    isWin: fresh.isWin ?? previous.isWin,
    scoreDelta: fresh.scoreDelta ?? previous.scoreDelta,
  };
}

export function syncArenaRecords(
  db: Db,
  roleId: string,
  selfId: string | null,
  data: unknown,
  now = Date.now(),
) {
  const incoming = parseArenaRecords(data, selfId)
    .filter((row) => row.foughtAt >= cutoff(now) && row.foughtAt <= iso(now))
    .map(({ oppositeHead, ...fields }) =>
      c.ArenaRecordItemSchema.parse({
        ...fields,
        roleId,
        opponentAvatarUrl: publicAvatar(oppositeHead),
      }),
    );
  return db.transaction(
    () => {
      pruneArenaHistory(db, now);
      const current = readArenaRecords(db, roleId, now);
      const known = new Map(current.items.map((item) => [item.id, item]));
      const combined = new Map(known);
      for (const item of incoming)
        combined.set(item.id, merge(combined.get(item.id), item));
      const retained = [...combined.values()]
        .sort(
          (a, b) =>
            b.foughtAt.localeCompare(a.foughtAt) ||
            (a.id === b.id ? 0 : a.id < b.id ? 1 : -1),
        )
        .slice(0, maxRecords);
      const keep = new Set(retained.map((item) => item.id));
      const remove = current.items
        .filter((item) => !keep.has(item.id))
        .map((item) => item.id);
      const recordsUpdatedAt = iso(now);
      db.insert(arenaWorkspaces)
        .values({ roleId, recordsUpdatedAt })
        .onConflictDoUpdate({
          target: arenaWorkspaces.roleId,
          set: { recordsUpdatedAt },
        })
        .run();
      if (remove.length)
        db.delete(arenaRecords)
          .where(and(byRole(roleId), inArray(arenaRecords.id, remove)))
          .run();
      let syncedCount = 0;
      for (const item of retained) {
        if (isDeepStrictEqual(known.get(item.id), item)) continue;
        const value = { item, foughtAt: item.foughtAt };
        db.insert(arenaRecords)
          .values({ roleId, id: item.id, ...value })
          .onConflictDoUpdate({
            target: [arenaRecords.roleId, arenaRecords.id],
            set: value,
          })
          .run();
        syncedCount++;
      }
      return c.ArenaRecordsSyncResponseSchema.parse({
        ...readArenaRecords(db, roleId, now),
        syncedCount,
      });
    },
    { behavior: "immediate" },
  );
}

export function arenaScoreToday(
  items: readonly c.ArenaRecordItem[],
  now = Date.now(),
) {
  const day = shanghaiDay(now);
  let total: number | null = null;
  for (const item of items) {
    if (
      item.scoreDelta !== null &&
      shanghaiDay(Date.parse(item.foughtAt)) === day
    )
      total = (total ?? 0) + item.scoreDelta;
  }
  return total;
}
