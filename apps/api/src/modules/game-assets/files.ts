import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  GameAssetObjectParamsSchema,
  type GameAssetJob,
} from "@xyzw/contracts";

type Failure = NonNullable<GameAssetJob["reason"]>;
export class AssetFailure extends Error {
  constructor(readonly reason: Failure) {
    super(reason);
  }
}
export function check(
  condition: unknown,
  reason: Failure = "invalid",
): asserts condition {
  if (!condition) throw new AssetFailure(reason);
}
export function digest(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
export const maxImage = 16 * 1024 * 1024;
export const maxBatch = 2 * 1024 * 1024 * 1024;
export const maxManifest = 8 * 1024 * 1024;
export const defaultReserve = 256 * 1024 * 1024;
export function freeBytes(root: string) {
  const stat = statfsSync(root);
  return stat.bavail * stat.bsize;
}

// Treat the configured parent as the trust boundary. Reject links at the
// store itself and at every component below it, including the final filename.
export function storageRoot(input: string, create = false, mode = 0o710) {
  check(isAbsolute(input) && resolve(input) !== sep && !input.includes("\0"));
  if (create) mkdirSync(input, { recursive: true, mode });
  check(lstatSync(input).isDirectory());
  return realpathSync(input);
}
export function directory(
  root: string,
  sub: string,
  create = false,
  mode = 0o700,
) {
  let path = root;
  for (const segment of sub.split("/")) {
    check(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment));
    path = join(path, segment);
    if (create && !lstatSync(path, { throwIfNoEntry: false }))
      mkdirSync(path, { recursive: true, mode });
    check(lstatSync(path).isDirectory());
  }
  check(realpathSync(path) === path);
  return path;
}
export function filePath(root: string, name: string) {
  const parts = name.split("/");
  const file = parts.pop();
  check(file && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file));
  const parent = parts.length ? directory(root, parts.join("/")) : root;
  const target = join(parent, file);
  check(relative(root, target) === name && realpathSync(parent) === parent);
  return target;
}
export function fingerprint(root: string, path: string, size?: number) {
  const stat = lstatSync(filePath(root, path), { bigint: true });
  check(
    stat.isFile() &&
      stat.nlink === 1n &&
      (size === undefined || stat.size === BigInt(size)),
    "integrity",
  );
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}
export function readFile(root: string, name: string, limit: number) {
  const path = filePath(root, name);
  const info = lstatSync(path);
  check(
    info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit,
  );
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() &&
        stat.ino === info.ino &&
        stat.dev === info.dev &&
        stat.size === info.size &&
        stat.nlink === 1,
    );
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      check(n > 0);
      offset += n;
    }
    check(fstatSync(fd).size === bytes.length);
    return bytes;
  } finally {
    closeSync(fd);
  }
}
export function writeNew(path: string, bytes: Buffer | string, mode = 0o440) {
  const fd = openSync(path, "wx", mode);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function syncParent(path: string) {
  const fd = openSync(dirname(path), "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// JSON.parse alone silently selects the last duplicate key. Reject ambiguous
// versions, paths and escaped duplicate IDs before accepting a signed digest.
export function parseJson(bytes: Buffer): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const keys: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{" || ch === "[") {
      check(keys.length < 24);
      keys.push(new Set());
    } else if (ch === "}" || ch === "]") {
      keys.pop();
    } else if (ch === '"') {
      const start = i;
      let escaped = false;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") {
          escaped = true;
          i++;
        }
      }
      check(i < text.length);
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === ":") {
        // Plain keys need no second JSON parser. Escaped spellings must still
        // collide with the corresponding plain key in the same object.
        const key: string = escaped
          ? JSON.parse(text.slice(start, i + 1))
          : text.slice(start + 1, i);
        const scope = keys.at(-1);
        check(
          scope &&
            !scope.has(key) &&
            !["__proto__", "constructor", "prototype"].includes(key),
        );
        scope.add(key);
      }
    }
  }
  return JSON.parse(text);
}
export function readJson(root: string, name: string, limit = maxManifest) {
  return parseJson(readFile(root, name, limit));
}

export function scanUnreferencedObjects(root: string, keep: Set<string>) {
  const objects: string[] = [];
  let bytes = 0;
  const dir = directory(root, "objects");
  for (const prefix of readdirSync(dir)) {
    if (!/^[0-9a-f]{2}$/.test(prefix)) continue;
    for (const file of readdirSync(directory(dir, prefix))) {
      if (
        keep.has(file) ||
        !GameAssetObjectParamsSchema.safeParse({ prefix, file }).success
      )
        continue;
      const stat = lstatSync(filePath(dir, prefix + "/" + file));
      if (!stat.isFile() || stat.nlink !== 1) continue;
      bytes += stat.size;
      objects.push(file);
    }
  }
  return { objects: objects.sort(), bytes };
}
