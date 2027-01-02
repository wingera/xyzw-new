import { randomUUID } from "node:crypto";
import { verify } from "@node-rs/argon2";
import { and, eq, or } from "drizzle-orm";
import { referrals } from "../../db/schema/account.js";
import type {
  LoginRequest,
  MfaVerifyLoginRequest,
  RegisterRequest,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import type { Env } from "../../config/env.js";
import { challenges, users, type User } from "../../db/schema/auth.js";
import { iso } from "../../core/time.js";
import { invalid, conflict, ApiError } from "../../core/errors.js";
import { digest, hashPassword, randomToken } from "../../infrastructure/crypto.js";
import { createMfa } from "./mfa.service.js";
import { consume, readAccessPolicy } from "../admin/accessCodes.js";
import { currentPlan } from "../../db/userPlan.js";

export function authService<WriteSession>(
  db: Db,
  env: Env,
  issue: (userId: string) => WriteSession,
) {
  const mfa = createMfa(db, env);
  const dummyHash = hashPassword(randomToken());
  const challengeHash = (raw: string) =>
    digest(env.JWT_ACCESS_SECRET, "challenge:" + raw);
  function transaction<T>(work: () => T) {
    return db.transaction(work, { behavior: "immediate" });
  }
  async function authenticate<T>(
    identifier: string,
    password: string,
    work: (user: User) => T,
  ) {
    const key = identifier.toLowerCase();
    const row = db
      .select()
      .from(users)
      .where(or(eq(users.usernameKey, key), eq(users.email, key)))
      .get();
    const ok = await verify(row?.passwordHash ?? (await dummyHash), password);
    if (!ok || !row) throw invalid();
    return transaction(() => {
      const current = db.select().from(users).where(eq(users.id, row.id)).get();
      if (
        !current ||
        current.status !== "active" ||
        current.passwordHash !== row.passwordHash
      )
        throw invalid();
      return work(current);
    });
  }
  function signedIn(user: User) {
    db.update(users)
      .set({ lastLoginAt: iso() })
      .where(eq(users.id, user.id))
      .run();
    return { user: currentPlan(db, user), write: issue(user.id) };
  }
  async function register(input: RegisterRequest) {
    const passwordHash = await hashPassword(input.password);
    return transaction(() => {
      const policy = readAccessPolicy(db);
      if (
        policy.inviteCodeRequired &&
        (!input.inviteCode || input.inviteCode.length < 4)
      ) {
        throw new ApiError(400, "VALIDATION_ERROR", "请输入有效的邀请码");
      }
      const user = db
        .insert(users)
        .values({
          id: randomUUID(),
          username: input.username,
          usernameKey: input.username.toLowerCase(),
          email: input.email.toLowerCase(),
          passwordHash,
          createdAt: iso(),
        })
        .onConflictDoNothing()
        .returning()
        .get();
      if (!user) throw conflict();
      if (input.referralCode) {
        const source = db
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.usernameKey, input.referralCode.toLowerCase()),
              eq(users.status, "active"),
            ),
          )
          .get();
        if (!source || source.id === user.id) throw conflict();
        db.insert(referrals)
          .values({
            userId: user.id,
            referrer: source.id,
            registeredAt: user.createdAt,
          })
          .run();
      }
      if (policy.inviteCodeRequired && input.inviteCode) {
        consume(db, env.JWT_REFRESH_SECRET, "invite", input.inviteCode, user.id);
      }
      return signedIn(user);
    });
  }
  function login(body: LoginRequest) {
    return authenticate(body.identifier, body.password, (user) => {
      if (!user.mfaEnabled) return signedIn(user);
      if (body.totpCode) {
        if (!mfa.consume(user, "totp", body.totpCode)) throw invalid();
        return signedIn(user);
      }
      const token = randomToken();
      const expiresAt = iso(Date.now() + 300000);
      db.insert(challenges)
        .values({ userId: user.id, digest: challengeHash(token), expiresAt })
        .run();
      return {
        user,
        challenge: {
          status: "mfa_required" as const,
          mfaChallengeToken: token,
          methods: ["totp" as const, "recovery_code" as const],
          expiresAt,
        },
      };
    });
  }
  function verifyLogin(body: MfaVerifyLoginRequest) {
    const result = transaction(() => {
      const match = eq(
        challenges.digest,
        challengeHash(body.mfaChallengeToken),
      );
      const row = db.select().from(challenges).where(match).get();
      if (!row || row.expiresAt <= iso() || row.attempts >= 5) return;
      const user = db
        .select()
        .from(users)
        .where(eq(users.id, row.userId))
        .get();
      if (
        !user ||
        user.status !== "active" ||
        !mfa.consume(user, body.method, body.code)
      ) {
        db.update(challenges)
          .set({ attempts: row.attempts + 1 })
          .where(match)
          .run();
        return;
      }
      db.delete(challenges).where(match).run();
      return signedIn(user);
    });
    if (!result) throw invalid();
    return result;
  }
  return { transaction, authenticate, register, login, verifyLogin, mfa };
}
