import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { hash } from "@node-rs/argon2";

export const randomToken = () => randomBytes(32).toString("base64url");
export const digest = (key: string, value: string) =>
  createHmac("sha256", key).update(value).digest("base64url");
export const equal = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const hashPassword = (password: string) =>
  hash(password, {
    algorithm: 2, // Argon2id. The package only exposes Algorithm as an ambient const enum.
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

function keyBytes(key: string) {
  return Buffer.from(key, key.length === 64 ? "hex" : "base64");
}

export function seal(key: string, context: string, value: string) {
  return sealBytes(key, context, Buffer.from(value)).toString("base64");
}

export function sealBytes(key: string, context: string, value: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function unseal(key: string, context: string, value: string) {
  return unsealBytes(key, context, Buffer.from(value, "base64")).toString(
    "utf8",
  );
}

export function unsealBytes(key: string, context: string, data: Buffer) {
  const cipher = createDecipheriv(
    "aes-256-gcm",
    keyBytes(key),
    data.subarray(0, 12),
  );
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
}
