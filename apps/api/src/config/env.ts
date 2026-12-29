import { existsSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const bundledH5Manifest = fileURLToPath(
  new URL("../../../../deploy/h5-scripts/manifest.json", import.meta.url),
);
const bundledStudyAnswers = fileURLToPath(
  new URL("../../../../deploy/study-answers.json", import.meta.url),
);

function resolveBundledPath(
  input: string | undefined,
  source: NodeJS.ProcessEnv,
  bundled: string,
) {
  if (
    input === undefined &&
    source.NODE_ENV !== "test" &&
    existsSync(bundled)
  )
    return bundled;
  return input === "" ? undefined : input;
}

const secret = z
  .string()
  .trim()
  .min(32)
  .max(512)
  .refine((s) => !/^(change[-_]?me|replace|your[-_])/i.test(s));
const origin = z.string().refine((s) => {
  if (!URL.canParse(s)) return false;
  const u = new URL(s);
  return (
    ["http:", "https:"].includes(u.protocol) &&
    u.origin === s &&
    !s.includes("*")
  );
});
const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    HOST: z.union([z.hostname(), z.ipv4(), z.ipv6()]).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    TASK_CRON_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    LOG_LEVEL: z
      .enum(["silent", "fatal", "error", "warn", "info", "debug", "trace"])
      .default("info"),
    DB_PATH: z
      .string()
      .trim()
      .min(1)
      .regex(/^[^\0]+$/)
      .default("./data/xyzw.sqlite"),
    CORS_ORIGINS: z
      .string()
      .transform((s) => s.split(",").map((v) => v.trim()))
      .pipe(z.array(origin).min(1)),
    JWT_ACCESS_SECRET: secret,
    JWT_REFRESH_SECRET: secret,
    CSRF_SECRET: secret,
    TOKEN_ENCRYPTION_KEY: z
      .string()
      .regex(/^(?:[a-fA-F0-9]{64}|[a-zA-Z0-9+/]{43}=)$/),
    SMTP_URL: z.url({ protocol: /^smtps$/ }).optional(),
    SMTP_FROM: z.email().optional(),
    STUDY_ANSWERS_PATH: z.string().trim().min(1).optional(),
    GAME_ASSETS_ROOT: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .refine(
        (path) =>
          !path.includes("\0") && isAbsolute(path) && resolve(path) !== sep,
      )
      .optional(),
    GAME_ASSETS_REMOTE_SYNC: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    GAME_ASSETS_H5_FILE_CACHE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    H5_FEATURE_MANIFEST: z.string().trim().min(1).optional(),
    IMPORT_ALLOWED_HOSTS: z
      .string()
      .transform((s) => s.split(",").map((h) => h.trim().toLowerCase()))
      .pipe(z.array(z.hostname()))
      .optional(),
    WECHAT_DIRECT_SCAN: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    GAME_DIRECT_RENEWAL: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    AUTHORIZED_GAME_ORIGIN: origin
      .refine((s) => s.startsWith("https://") && !new URL(s).port)
      .optional(),
    AUTHORIZED_GAME_KEY: secret.optional(),
    GAME_WS_ENDPOINT: z.url({ protocol: /^wss$/ }).optional(),
    GAME_WS_ALLOWED_HOSTS: z
      .string()
      .transform((s) => s.split(",").map((v) => v.trim()))
      .pipe(z.array(z.hostname()))
      .optional(),
  })
  .superRefine((e, ctx) => {
    const keys = [
      e.JWT_ACCESS_SECRET,
      e.JWT_REFRESH_SECRET,
      e.CSRF_SECRET,
      e.TOKEN_ENCRYPTION_KEY,
    ];
    if (
      e.GAME_WS_ENDPOINT &&
      URL.canParse(e.GAME_WS_ENDPOINT) &&
      !e.GAME_WS_ALLOWED_HOSTS?.includes(new URL(e.GAME_WS_ENDPOINT).hostname)
    )
      ctx.addIssue({
        code: "custom",
        path: ["GAME_WS_ALLOWED_HOSTS"],
        message: "missing host",
      });
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: "custom", path: ["secrets"], message: "duplicate" });
    if (
      !!e.AUTHORIZED_GAME_ORIGIN !== !!e.AUTHORIZED_GAME_KEY ||
      (e.AUTHORIZED_GAME_KEY && keys.includes(e.AUTHORIZED_GAME_KEY))
    )
      ctx.addIssue({
        code: "custom",
        path: ["AUTHORIZED_GAME_ORIGIN"],
        message: "invalid",
      });
    if (!!e.SMTP_URL !== !!e.SMTP_FROM)
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_URL", "SMTP_FROM"],
        message: "missing",
      });
    if (e.NODE_ENV === "production") {
      if (e.CORS_ORIGINS.some((s) => !s.startsWith("https://")))
        ctx.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: "https",
        });
      if (e.DB_PATH === ":memory:")
        ctx.addIssue({
          code: "custom",
          path: ["DB_PATH"],
          message: "persistent",
        });
    }
  });

export type Env = z.output<typeof envSchema>;

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse({
    ...source,
    H5_FEATURE_MANIFEST: resolveBundledPath(
      source.H5_FEATURE_MANIFEST,
      source,
      bundledH5Manifest,
    ),
    STUDY_ANSWERS_PATH: resolveBundledPath(
      source.STUDY_ANSWERS_PATH,
      source,
      bundledStudyAnswers,
    ),
    TASK_CRON_ENABLED:
      source.TASK_CRON_ENABLED ??
      (source.NODE_ENV === "production" ? "false" : "true"),
  });
  if (!result.success)
    throw new Error(
      "配置无效 " + result.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  return result.data;
}
