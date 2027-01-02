import { z } from "zod";
import * as c from "@xyzw/contracts";
import type { Role } from "../../../db/schema/roles.js";
import type { DirectAccount } from "../../wechat/binDirect.js";

export const external = c.CreateRoleRequestSchema.omit({
  autoTaskEnabled: true,
}).strict();
export const grant = z.string().min(16).max(4096);
export const binding = z.strictObject({
  grant,
  id: c.AuthorizedRoleSchema.shape.id,
  origin: z.url(),
});

export type Entry = {
  id: string;
  input: c.CreateRoleRequest;
  avatarUrl?: string | null;
  power?: number | null;
  upload?: { filename: string; bytes: Buffer };
  bind?: { grant: string; origin: string };
  bin?: Buffer;
  renew?: Pick<Role, "id" | "encrypted">;
  direct?: DirectAccount;
};

export function fitName(label: string, suffix = "") {
  const tail = suffix.slice(-48).replace(/^[\uDC00-\uDFFF]/u, "");
  return (
    label
      .trim()
      .slice(0, 64 - tail.length)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .trimEnd() + tail
  );
}
