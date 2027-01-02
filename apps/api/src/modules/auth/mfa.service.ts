import { TOTP, Secret } from "otpauth";
import { and, eq } from "drizzle-orm";
import {
  RecoveryCodeSchema,
  TotpCodeSchema,
  type MfaMethod,
} from "@xyzw/contracts";
import type { Env } from "../../config/env.js";
import type { Db } from "../../db/client.js";
import {
  mfaSecrets,
  recoveryCodes,
  users,
  type User,
} from "../../db/schema/auth.js";
import { iso } from "../../plugins/auth.js";
import { conflict, invalid } from "../../plugins/errorHandler.js";
import { digest, seal, unseal } from "../../infrastructure/crypto.js";

export function createMfa(db: Db, env: Env) {
  const key = env.TOKEN_ENCRYPTION_KEY;
  const recoveryHash = (id: string, code: string) =>
    digest(env.JWT_REFRESH_SECRET, "recovery:" + id + ":" + code.toUpperCase());
  const issuer = "XYZW";
  function setup(user: User, family: string) {
    if (user.mfaEnabled) throw conflict();
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({ issuer, label: user.username, secret });
    const values = {
      encrypted: seal(key, "mfa:" + user.id, secret.base32),
      pendingFamily: family,
      pendingUntil: iso(Date.now() + 600000),
      lastStep: -1,
    };
    db.insert(mfaSecrets)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: mfaSecrets.userId, set: values })
      .run();
    return {
      issuer,
      accountName: user.username,
      secret: secret.base32,
      otpauthUrl: totp.toString(),
    };
  }
  function consume(
    user: User,
    method: MfaMethod,
    code: string,
    pendingFamily?: string,
  ) {
    if (method === "recovery_code") {
      if (!user.mfaEnabled || !RecoveryCodeSchema.safeParse(code).success)
        return false;
      return (
        db
          .delete(recoveryCodes)
          .where(
            and(
              eq(recoveryCodes.userId, user.id),
              eq(recoveryCodes.digest, recoveryHash(user.id, code)),
            ),
          )
          .run().changes === 1
      );
    }
    if (!TotpCodeSchema.safeParse(code).success) return false;
    const row = db
      .select()
      .from(mfaSecrets)
      .where(eq(mfaSecrets.userId, user.id))
      .get();
    if (!row) return false;
    if (pendingFamily) {
      if (
        user.mfaEnabled ||
        row.pendingFamily !== pendingFamily ||
        !row.pendingUntil ||
        row.pendingUntil <= iso()
      )
        return false;
    } else if (!user.mfaEnabled || row.pendingFamily) return false;
    const totp = new TOTP({
      secret: unseal(key, "mfa:" + user.id, row.encrypted),
    });
    const timestamp = Date.now();
    const delta = totp.validate({ token: code, timestamp, window: 1 });
    if (delta === null) return false;
    const step = Math.floor(timestamp / 30000) + delta;
    if (step <= row.lastStep) return false;
    db.update(mfaSecrets)
      .set({ lastStep: step, pendingFamily: null, pendingUntil: null })
      .where(eq(mfaSecrets.userId, user.id))
      .run();
    return true;
  }
  function enable(user: User, family: string, code: string) {
    if (user.mfaEnabled) throw conflict();
    if (!consume(user, "totp", code, family)) throw invalid();
    const codes = Array.from({ length: 10 }, () => {
      const value = new Secret({ size: 5 }).base32;
      return value.slice(0, 4) + "-" + value.slice(4);
    });
    db.insert(recoveryCodes)
      .values(
        codes.map((code) => ({
          userId: user.id,
          digest: recoveryHash(user.id, code),
        })),
      )
      .run();
    db.update(users)
      .set({ mfaEnabled: true })
      .where(eq(users.id, user.id))
      .run();
    return { enabled: true as const, recoveryCodes: codes };
  }
  function disable(user: User, method: MfaMethod, code: string) {
    if (!consume(user, method, code)) throw invalid();
    db.delete(mfaSecrets).where(eq(mfaSecrets.userId, user.id)).run();
    db.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id)).run();
    db.update(users)
      .set({ mfaEnabled: false })
      .where(eq(users.id, user.id))
      .run();
  }
  return { setup, enable, disable, consume };
}
