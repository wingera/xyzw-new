import { z } from "zod";
import { secureTransport, type HttpTransport } from "../infrastructure/transport.js";

export const gameTableVersion = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const host = "xxz-xyzw-res.hortorgames.com";
const maxBytes = {
  config: 16 * 1024 * 1024,
  config_ap: 8 * 1024 * 1024,
  level: 8 * 1024 * 1024,
  language: 8 * 1024 * 1024,
};
type TableName = keyof typeof maxBytes;
const nameSchema = z.enum(["config", "config_ap", "level", "language"]);
const index = z.int().min(0).max(63);
const hash = z.string().regex(/^[0-9a-f]{5}$/);
const uuid = z.string().regex(/^[\da-f]{2}[A-Za-z0-9+/]{20}$/);
const manifest = z.object({
  name: z.literal("config"),
  importBase: z.literal("import"),
  types: z.array(z.string().max(40)).min(1).max(8),
  paths: z.record(
    z.string().regex(/^(?:0|[1-9]\d?)$/),
    z.tuple([z.string().regex(/^[a-z_]{1,48}$/), index]),
  ),
  uuids: z.array(uuid).min(1).max(64),
  versions: z.object({
    import: z
      .array(z.union([index, hash]))
      .min(2)
      .max(128),
  }),
  encrypted: z.literal(false),
  isZip: z.literal(false),
  packs: z.strictObject({}),
  redirect: z.tuple([]),
  deps: z.tuple([]),
});
const zero = z.literal(0);
const content = z.record(z.string(), z.unknown());
const envelope = z.tuple([
  z.literal(1),
  zero,
  zero,
  z.tuple([
    z.tuple([
      z.literal("cc.JsonAsset"),
      z.tuple([z.literal("_name"), z.literal("json")]),
      z.literal(1),
    ]),
  ]),
  z.tuple([z.tuple([zero, zero, z.literal(1), z.literal(3)])]),
  z.tuple([z.tuple([zero, nameSchema, content])]),
  zero,
  zero,
  z.tuple([]),
  z.tuple([]),
  z.tuple([]),
]);

// Cocos packs the last 15 bytes of a UUID into 20 base64 characters. The
// fetched descriptor never supplies a URL, host, path segment or query.
function importPath(raw: unknown, name: TableName) {
  const info = manifest.parse(raw);
  const ids = Object.entries(info.paths).filter(([, v]) => v[0] === name);
  const row = ids[0];
  if (ids.length !== 1 || !row || info.types[row[1][1]] !== "cc.JsonAsset")
    throw Error("Unknown game table");
  const selected = index.parse(Number(row[0]));
  const encoded = uuid.parse(info.uuids[selected]);
  const hex =
    encoded.slice(0, 2) +
    Buffer.from(encoded.slice(2), "base64").toString("hex");
  const file = hex.replace(
    /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
    "$1-$2-$3-$4-$5",
  );
  const map = new Map<number, string>(),
    importVersions = info.versions.import;
  for (let i = 0; i < importVersions.length; i += 2) {
    const n = index.parse(importVersions[i]);
    if (map.has(n) || !info.uuids[n])
      throw Error("Ambiguous game table version");
    map.set(n, hash.parse(importVersions[i + 1]));
  }
  const version = hash.parse(map.get(selected));
  return (
    "/remote/config/import/" +
    hex.slice(0, 2) +
    "/" +
    file +
    "." +
    version +
    ".json"
  );
}

function verified(
  doc: Record<string, unknown>,
  version: string,
  requireCommit: boolean,
) {
  if (
    (requireCommit || Object.hasOwn(doc, "COMMIT_ID")) &&
    doc.COMMIT_ID !== version
  )
    throw Error("Game table version mismatch");
  return doc;
}

export async function readGameTable(
  version: string,
  name: TableName,
  transport: HttpTransport = secureTransport,
) {
  gameTableVersion.parse(version);
  nameSchema.parse(name);
  const deadline = performance.now() + 15000;
  async function read(path: string, limit: number, optional = false) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw Error("Game table unavailable");
    const response = await transport({
      url: new URL("https://" + host + path),
      allowHosts: [host],
      redirects: 0,
      timeoutMs: Math.min(10000, remaining),
      maxBytes: limit,
    });
    if (optional && response.status === 404) return null;
    if (
      response.status !== 200 ||
      !response.body.length ||
      response.body.length > limit
    )
      throw Error("Game table unavailable");
    return JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(response.body),
    ) as unknown;
  }
  const direct = await read(
    `/data/${version}/${name}.json`,
    maxBytes[name],
    true,
  );
  if (direct !== null) return verified(content.parse(direct), version, false);
  const source = await read(`/remote/config/config.${version}.json`, 64 * 1024);
  const path = importPath(source, name);
  const [, actual, document] = envelope.parse(
    await read(path, maxBytes[name]),
  )[5][0];
  if (actual !== name) throw Error("Wrong game table");
  return verified(document, version, name === "config");
}
