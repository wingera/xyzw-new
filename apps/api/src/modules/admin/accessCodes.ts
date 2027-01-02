import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type {
  AccessPolicy,
  CodeBatchType,
  GenerateAccessCodesRequest,
  AccessCodeItem,
  UpdateAccessPolicyRequest,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { codes, systemAccessSettings } from "../../db/schema/workbench.js";
import { referrals } from "../../db/schema/account.js";
import { users, type User } from "../../db/schema/auth.js";
import { roles } from "../../db/schema/roles.js";
import { digest } from "../../infrastructure/crypto.js";
import { iso } from "../../plugins/auth.js";
import { conflict, missing } from "../../plugins/errorHandler.js";

const day = 86400000;
const hash = (key: string, code: string) =>
  digest(key, "access-code:" + code.toUpperCase());
export function publicCode(row: typeof codes.$inferSelect): AccessCodeItem {
  const { digest, planDays, ...visible } = row;
  return { ...visible, planDays: planDays ?? undefined };
}
export function generate(
  db: Db,
  key: string,
  input: GenerateAccessCodesRequest,
) {
  const createdAt = iso();
  const planDays = input.type === "activation" ? (input.planDays ?? 30) : null;
  const expiresAt = input.expiresInDays
    ? iso(Date.now() + input.expiresInDays * day)
    : null;
  return db.transaction(() =>
    Array.from({ length: input.count }, () => {
      const code =
        (input.type === "invite" ? "INV-" : "ACT-") +
        randomBytes(16).toString("hex").toUpperCase();
      const row = db
        .insert(codes)
        .values({
          id: randomUUID(),
          type: input.type,
          planDays,
          createdAt,
          expiresAt,
          code: code.slice(0, 4) + "****" + code.slice(-4),
          digest: hash(key, code),
        })
        .returning()
        .get();
      return { ...publicCode(row), code };
    }),
  );
}
// Called within the same write transaction as registration or subscription extension.
export function consume(
  db: Db,
  key: string,
  type: CodeBatchType,
  raw: string,
  userId: string,
) {
  const row = db
    .update(codes)
    .set({ status: "used", usedBy: userId })
    .where(
      and(
        eq(codes.digest, hash(key, raw)),
        eq(codes.type, type),
        eq(codes.status, "unused"),
        or(isNull(codes.expiresAt), gt(codes.expiresAt, iso())),
      ),
    )
    .returning()
    .get();
  if (!row) throw conflict();
  return row;
}
export function activate(db: Db, key: string, code: string, userId: string) {
  return db.transaction(
    () => {
      const user = db.select().from(users).where(eq(users.id, userId)).get();
      if (
        !user ||
        user.status !== "active" ||
        user.role === "admin" ||
        (user.role === "vip" && !user.vipUntil)
      )
        throw conflict();
      const row = consume(db, key, "activation", code, userId);
      db.update(referrals)
        .set({ convertedAt: iso() })
        .where(and(eq(referrals.userId, userId), isNull(referrals.convertedAt)))
        .run();
      const base = Math.max(
        Date.now(),
        user.vipUntil ? Date.parse(user.vipUntil) : 0,
      );
      const expiresAt = iso(base + (row.planDays ?? 30) * day);
      db.update(users)
        .set({ role: "vip", gameAccessEnabled: true, vipUntil: expiresAt })
        .where(eq(users.id, userId))
        .run();
      return { activated: true as const, expiresAt };
    },
    { behavior: "immediate" },
  );
}
export function readAccessPolicy(db: Db): AccessPolicy {
  const row = db
    .select()
    .from(systemAccessSettings)
    .where(eq(systemAccessSettings.id, "global"))
    .get();
  if (row) {
    return {
      inviteCodeRequired: row.inviteCodeRequired,
      activationRequired: row.activationRequired,
      updatedAt: row.updatedAt,
    };
  }
  const inserted = db
    .insert(systemAccessSettings)
    .values({
      id: "global",
      inviteCodeRequired: true,
      activationRequired: true,
      updatedAt: iso(),
    })
    .onConflictDoNothing()
    .returning()
    .get();
  if (inserted) {
    return {
      inviteCodeRequired: inserted.inviteCodeRequired,
      activationRequired: inserted.activationRequired,
      updatedAt: inserted.updatedAt,
    };
  }
  const fallback = db
    .select()
    .from(systemAccessSettings)
    .where(eq(systemAccessSettings.id, "global"))
    .get();
  return {
    inviteCodeRequired: fallback?.inviteCodeRequired ?? true,
    activationRequired: fallback?.activationRequired ?? true,
    updatedAt: fallback?.updatedAt ?? iso(),
  };
}

export function updateAccessPolicy(
  db: Db,
  patch: UpdateAccessPolicyRequest,
): AccessPolicy {
  return db.transaction(
    () => {
      const current = readAccessPolicy(db);
      const next = {
        inviteCodeRequired:
          patch.inviteCodeRequired ?? current.inviteCodeRequired,
        activationRequired:
          patch.activationRequired ?? current.activationRequired,
        updatedAt: iso(),
      };
      db.update(systemAccessSettings)
        .set(next)
        .where(eq(systemAccessSettings.id, "global"))
        .run();
      return next;
    },
    { behavior: "immediate" },
  );
}

export function activateRole(
  db: Db,
  key: string,
  code: string,
  userId: string,
  roleId: string,
) {
  return db.transaction(
    () => {
      const user = db.select().from(users).where(eq(users.id, userId)).get();
      if (!user || user.status !== "active") throw conflict();
      const role = db
        .select()
        .from(roles)
        .where(
          and(
            eq(roles.id, roleId),
            eq(roles.userId, userId),
            isNull(roles.deletedAt),
          ),
        )
        .get();
      if (!role) throw missing();
      const row = consume(db, key, "activation", code, userId);
      db.update(referrals)
        .set({ convertedAt: iso() })
        .where(and(eq(referrals.userId, userId), isNull(referrals.convertedAt)))
        .run();
      const base = Math.max(
        Date.now(),
        role.vipUntil ? Date.parse(role.vipUntil) : 0,
      );
      const expiresAt = iso(base + (row.planDays ?? 30) * day);
      db.update(roles).set({ vipUntil: expiresAt }).where(eq(roles.id, roleId)).run();
      return { roleId, activated: true as const, expiresAt };
    },
    { behavior: "immediate" },
  );
}

export function generateTemporaryPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%*-_";
  const pool = upper + lower + digits + symbols;
  const pick = (chars: string, byte: number) => chars[byte % chars.length]!;
  const bytes = randomBytes(20);
  const out = [
    pick(upper, bytes[0]!),
    pick(lower, bytes[1]!),
    pick(digits, bytes[2]!),
    pick(symbols, bytes[3]!),
  ];
  for (let i = 4; i < bytes.length; i += 1) {
    out.push(pick(pool, bytes[i]!));
  }
  const shuffle = randomBytes(out.length);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = shuffle[i]! % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out.join("");
}

export function currentPlan(db: Db, user: User): User {
  if (user.role !== "vip" || !user.vipUntil || user.vipUntil > iso())
    return user;
  return (
    db
      .update(users)
      .set({ role: "user", gameAccessEnabled: false, vipUntil: null })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.role, "vip"),
          eq(users.vipUntil, user.vipUntil),
        ),
      )
      .returning()
      .get() ??
    db.select().from(users).where(eq(users.id, user.id)).get() ??
    user
  );
}
