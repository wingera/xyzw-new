import { and, eq } from "drizzle-orm";
import { iso } from "../core/time.js";
import type { Db } from "./client.js";
import { users, type User } from "./schema/auth.js";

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
