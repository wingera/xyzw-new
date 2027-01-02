import { z } from "zod";
import { RoleSummarySchema } from "@xyzw/contracts";

// Validate locally. Never resolve or fetch a URL supplied by the game.
const avatarInput = z
  .string()
  .max(1024)
  .regex(/^https:\/\/[^/@\\?#\s]+(?:[/?#]|$)/i)
  .refine(
    (value) =>
      !/[\p{Cc}\s\\]|%(?![\da-f]{2})|%(?:[01][\da-f]|7f)/iu.test(value),
  );
const privateDomain =
  /\.(?:localhost|local|internal|lan|home|corp|intranet|home\.arpa)$/;
const avatarUrl = RoleSummarySchema.shape.avatarUrl.unwrap().unwrap();

export function safeAvatarUrl(value: unknown) {
  if (typeof value !== "string") return null;
  const input = avatarInput.safeParse(value);
  if (!input.success) return null;
  const url = URL.parse(input.data);
  if (
    !url ||
    !z.regexes.domain.test(url.hostname) ||
    privateDomain.test(url.hostname)
  )
    return null;
  const result = avatarUrl.safeParse(url.href);
  return result.success ? result.data : null;
}

const profile = z.object({
  role: z
    .object({ headImg: z.unknown().optional() })
    .nullish()
    .catch(undefined),
  headImg: z.unknown().optional(),
});

export function readAvatarUrl(data: unknown) {
  const parsed = profile.safeParse(data);
  if (!parsed.success) return null;
  return (
    safeAvatarUrl(parsed.data.role?.headImg) ??
    safeAvatarUrl(parsed.data.headImg)
  );
}
