import { eq, placeholder, sql } from "drizzle-orm";
import {
  RoleSettingsMetaSchema,
  RoleSettingsSchema,
  RoleSettingValuesSchema,
  type RoleSettingValues,
  type RoleSettingsMeta,
  type UpdateRoleSettingsRequest,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { settings } from "../../db/schema/persistence.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../plugins/auth.js";

type SettingsOwner = Pick<Role, "id" | "createdAt">;
const readers = new WeakMap<Db, ReturnType<typeof createReader>>();
function createReader(db: Db) {
  // Always read the live row, including uncommitted changes. Reuse only the
  // validation of identical JSON. Pause/cooldown and versions are never cached.
  const select = db
    .select({
      raw: sql<string>`${settings.values}`,
      groupLabel: settings.groupLabel,
      updatedAt: settings.updatedAt,
      pausedUntil: settings.pausedUntil,
      reconnectAfter: settings.reconnectAfter,
    })
    .from(settings)
    .where(eq(settings.roleId, placeholder("id")))
    .prepare();
  const validated = new Map<string, RoleSettingValues>();
  return (role: SettingsOwner) => {
    const row = select.get({ id: role.id });
    const raw = row?.raw ?? "{}";
    let values = validated.get(raw);
    if (!values) {
      const input: unknown = JSON.parse(raw);
      const known = stripUnknownStoredValues(input ?? {});
      values = RoleSettingValuesSchema.parse(known);
      // Don't retain unrecognized legacy data or large inputs. All known
      // fields are primitive, so callers get an independent shallow copy.
      if (raw.length <= 16384 && known === input) {
        if (validated.size >= 64) validated.delete(validated.keys().next().value!);
        validated.set(raw, values);
      }
    }
    const meta = RoleSettingsMetaSchema.parse(settingsMeta(role.createdAt, row));
    return { ...meta, values: { ...values } };
  };
}
export function readSettings(db: Db, role: SettingsOwner) {
  let read = readers.get(db);
  if (!read) {
    read = createReader(db);
    readers.set(db, read);
  }
  return read(role);
}
const KNOWN_SETTING_KEYS = new Set(Object.keys(RoleSettingValuesSchema.shape));

// Strip unrecognized legacy/stray keys from persisted DB rows while still
// validating every known key strictly. Write endpoints remain strictObject.
function stripUnknownStoredValues(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const source = raw as Record<string, unknown>;
  let hasUnknown = false;
  for (const key of Object.keys(source)) {
    if (!KNOWN_SETTING_KEYS.has(key)) {
      hasUnknown = true;
      break;
    }
  }
  if (!hasUnknown) return source;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (KNOWN_SETTING_KEYS.has(key)) cleaned[key] = value;
  }
  return cleaned;
}

export function settingsRecord(
  createdAt: string,
  row: typeof settings.$inferSelect | null | undefined,
) {
  return RoleSettingsSchema.parse({
    values: stripUnknownStoredValues(row?.values ?? {}),
    ...settingsMeta(createdAt, row),
  });
}
export function settingsMeta(
  createdAt: string,
  row: RoleSettingsMeta | null | undefined,
): RoleSettingsMeta {
  return {
    pausedUntil: row?.pausedUntil ?? null,
    reconnectAfter:
      row?.reconnectAfter && row.reconnectAfter > iso()
        ? row.reconnectAfter
        : null,
    groupLabel: row?.groupLabel ?? null,
    updatedAt: row?.updatedAt ?? createdAt,
  };
}
export function writeSettings(
  db: Db,
  role: Pick<Role, "id" | "createdAt">,
  patch: Omit<UpdateRoleSettingsRequest, "expectedUpdatedAt">,
) {
  const current = readSettings(db, role);
  const next = RoleSettingsSchema.parse({
    values: { ...current.values, ...patch.values },
    reconnectAfter: current.reconnectAfter,
    pausedUntil:
      patch.pausedUntil === undefined
        ? current.pausedUntil
        : patch.pausedUntil === null
          ? null
          : iso(Date.parse(patch.pausedUntil)),
    groupLabel:
      patch.groupLabel === undefined ? current.groupLabel : patch.groupLabel,
    updatedAt: iso(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)),
  });
  db.insert(settings)
    .values({ roleId: role.id, ...next })
    .onConflictDoUpdate({ target: settings.roleId, set: next })
    .run();
  return next;
}
export function recordLoginConflict(
  db: Db,
  role: Pick<Role, "id" | "createdAt">,
) {
  const current = readSettings(db, role);
  const now = Date.now();
  const reconnectAfter = iso(
    now + Number(current.values["login.kickReconnectDelay"]) * 60000,
  );
  const update = {
    reconnectAfter,
    updatedAt: iso(Math.max(now, Date.parse(current.updatedAt) + 1)),
  };
  db.insert(settings)
    .values({ roleId: role.id, ...current, ...update })
    .onConflictDoUpdate({ target: settings.roleId, set: update })
    .run();
  return reconnectAfter;
}
export function paused(
  record: ReturnType<typeof readSettings>,
  now = Date.now(),
) {
  if (record.pausedUntil && Date.parse(record.pausedUntil) > now) return true;
  if (record.reconnectAfter && Date.parse(record.reconnectAfter) > now)
    return true;
  const local = new Date(now + 8 * 3600000);
  const day = local.getUTCDay(),
    minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const v = record.values;
  return (
    (v["login.noKickArenaWindow"] && minute >= 1305 && minute < 1320) ||
    (minute >= 1185 &&
      ((day === 6 && v["login.noKickSaturdaySalt"] && minute < 1270) ||
        (day === 0 && v["login.noKickSundayPeach"] && minute < 1235) ||
        (day === 0 && v["login.noKickSundayMonthly"] && minute < 1295)))
  );
}
