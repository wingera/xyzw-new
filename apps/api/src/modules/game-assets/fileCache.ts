import { randomUUID } from "node:crypto";
import { readdirSync, renameSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import {
  GAME_FILE_CACHE_BUNDLES,
  GAME_FILE_CACHE_MAX_BYTES,
  GameFileCacheEntrySchema,
  GameFileCacheHashSchema,
  GameFileCacheNameSchema,
  type GameFileCacheEntry,
  type GameFileCacheName,
  type GameFileCacheRefresh,
  type GameFileCacheState,
  type H5CachedFile,
  type H5CachedFileQuery,
} from "@xyzw/contracts";
import type { AssetCatalog } from "./catalog.js";
import {
  AssetFailure,
  check,
  defaultReserve,
  digest,
  directory,
  filePath,
  fingerprint,
  freeBytes,
  readFile,
  syncParent,
} from "./files.js";
import {
  fetchUpstreamManifest,
  readRemoteBytes,
  UPSTREAM_REMOTE_BASE,
  type RemoteManifestResult,
} from "./remoteSync.js";

const names = GameFileCacheNameSchema.options;
const folder = "state/file-cache";
const objectName = (name: GameFileCacheName, sha: string) =>
  `${name}.${sha}.jsc`;
const remoteHash = (
  manifest: RemoteManifestResult | undefined,
  name: GameFileCacheName,
) =>
  GameFileCacheHashSchema.safeParse(
    manifest?.bundleVers[GAME_FILE_CACHE_BUNDLES[name]],
  ).data ?? null;

type StagedFile = {
  name: GameFileCacheName;
  entry: GameFileCacheEntry;
  temp: string;
};

// The short hash is a CDN path component, never a content digest. Only the
// catalog's private SHA-256 references determine which files may be downloaded.
export class GameFileCache {
  private busy = false;
  private readonly verified = new Map<GameFileCacheName, string>();
  // Only the three named, opaque launcher files. Collectively retain at most
  // one maximum-size file, independent of the number of windows or sessions.
  private readonly bodies = new Map<GameFileCacheName, Buffer>();
  private readonly readMetadata;
  private readonly delivery = { delivered: 0, revalidated: 0, missed: 0 };

  constructor(
    private readonly catalog: AssetCatalog,
    private readonly online: boolean,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly h5Enabled = false,
  ) {
    this.readMetadata = catalog.db.prepare<[string], { metadata: string }>(
      "SELECT metadata FROM file_cache WHERE name=?",
    );
  }

  private metadata(name: GameFileCacheName) {
    return this.readMetadata.get(name)?.metadata;
  }

  private entry(name: GameFileCacheName) {
    const data = this.metadata(name);
    return data === undefined
      ? null
      : GameFileCacheEntrySchema.parse(JSON.parse(data));
  }

  private read(name: GameFileCacheName, entry: GameFileCacheEntry) {
    const path = folder + "/" + objectName(name, entry.sha256);
    const bytes = readFile(this.catalog.root, path, GAME_FILE_CACHE_MAX_BYTES);
    check(
      bytes.length === entry.bytes && digest(bytes) === entry.sha256,
      "integrity",
    );
    return bytes;
  }

  private verify(name: GameFileCacheName, file: GameFileCacheEntry, needBody = false) {
    const path = folder + "/" + objectName(name, file.sha256);
    const signature = () => file.sha256 + "/" + fingerprint(this.catalog.root, path, file.bytes);
    const stamp = signature();
    if (this.verified.get(name) === stamp) {
      const bytes = this.bodies.get(name);
      if (!needBody || bytes) return bytes;
    }
    this.bodies.delete(name);
    this.verified.delete(name);
    const bytes = this.read(name, file);
    check(signature() === stamp, "integrity");
    this.verified.set(name, stamp);
    if (this.h5Enabled) {
      let size = bytes.length;
      for (const body of this.bodies.values()) size += body.length;
      for (const [key, body] of this.bodies) {
        if (size <= GAME_FILE_CACHE_MAX_BYTES) break;
        this.bodies.delete(key);
        size -= body.length;
      }
      this.bodies.set(name, bytes);
    }
    return bytes;
  }

  // Only advertise verified local files. A broken/absent cache must never
  // prevent delivery of the one-shot H5 context or make it contact the CDN.
  runtimeIndex(): H5CachedFile[] | undefined {
    if (!this.h5Enabled) return;
    const files: H5CachedFile[] = [];
    for (const name of names) {
      try {
        const file = this.entry(name);
        if (!file) continue;
        this.verify(name, file);
        const { version, hash, sha256, bytes } = file;
        files.push({ name, version, hash, sha256, bytes });
      } catch {
        /* The launcher can still use the official source. */
      }
    }
    return files.length ? files : undefined;
  }

  runtimeFile(
    name: GameFileCacheName,
    expected: H5CachedFileQuery,
    ifNoneMatch?: string,
  ) {
    if (!this.h5Enabled) return;
    try {
      const file = this.entry(name);
      check(
        file &&
          file.version === expected.version &&
          file.hash === expected.hash &&
          file.sha256 === expected.sha256,
        "integrity",
      );
      const etag = '"' + file.sha256 + '"';
      if (ifNoneMatch === etag) {
        this.verify(name, file);
        this.delivery.revalidated++;
        return { etag, bytes: null };
      }
      // The route passes this read-only buffer straight to Fastify. Admin
      // downloads still read and verify their own independent copy.
      const bytes = this.verify(name, file, true);
      check(bytes, "integrity");
      this.delivery.delivered++;
      return { etag, bytes };
    } catch {
      this.delivery.missed++;
      return;
    }
  }

  private state(manifest?: RemoteManifestResult): GameFileCacheState {
    return {
      gameVersion: manifest?.codeVersion ?? null,
      runtime: { enabled: this.h5Enabled, ...this.delivery },
      files: names.map((name) => {
        const upstreamHash = remoteHash(manifest, name);
        try {
          const cached = this.entry(name);
          if (cached) this.verify(name, cached);
          return { name, upstreamHash, cached, damaged: false };
        } catch {
          return { name, upstreamHash, cached: null, damaged: true };
        }
      }),
    };
  }

  async inspect() {
    const manifest = this.online
      ? await fetchUpstreamManifest(
          this.fetchImpl,
          AbortSignal.timeout(5_000),
        ).catch(() => undefined)
      : undefined;
    return this.state(manifest);
  }

  download(name: GameFileCacheName, expected: string) {
    try {
      const entry = this.entry(name);
      if (!entry) return;
      check(entry.sha256 === expected, "conflict");
      return {
        bytes: this.read(name, entry),
        filename: `${name}.${entry.hash}.jsc`,
      };
    } catch (error) {
      if (error instanceof AssetFailure && error.reason === "conflict")
        throw error;
      throw new AssetFailure("integrity");
    }
  }

  private async fetchFile(
    name: GameFileCacheName,
    hash: string,
    signal: AbortSignal,
  ) {
    const url =
      UPSTREAM_REMOTE_BASE +
      GAME_FILE_CACHE_BUNDLES[name] +
      "/index." +
      hash +
      ".jsc";
    const response = await this.fetchImpl(url, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/octet-stream"
    ) {
      await response.body?.cancel();
      throw new AssetFailure("storage");
    }
    return readRemoteBytes(response, GAME_FILE_CACHE_MAX_BYTES);
  }

  async refresh(target: GameFileCacheRefresh["target"], requestId: string) {
    check(this.online, "unapproved");
    check(!this.busy, "conflict");
    this.busy = true;
    const staged: StagedFile[] = [];
    try {
      const selected = target === "all" ? names : [target];
      const before = selected.map((name) => this.metadata(name));
      const manifest = await fetchUpstreamManifest(
        this.fetchImpl,
        AbortSignal.timeout(8_000),
      );
      const plan = selected.map((name) => {
        const hash = remoteHash(manifest, name);
        check(hash);
        return { name, hash };
      });
      const dir = directory(this.catalog.root, folder, true);
      const signal = AbortSignal.timeout(45_000);
      for (const { name, hash } of plan) {
        const bytes = await this.fetchFile(name, hash, signal);
        check(freeBytes(dir) >= defaultReserve + bytes.length, "capacity");
        const entry = {
          version: manifest.codeVersion,
          hash,
          sha256: digest(bytes),
          bytes: bytes.length,
          updatedAt: new Date().toISOString(),
        };
        const temp = filePath(dir, "pending-" + randomUUID());
        staged.push({ name, entry, temp });
        await writeFile(temp, bytes, { flag: "wx", mode: 0o400, flush: true });
      }

      // Stage outside the catalog lock. A second process cannot replace a
      // newer selection with a download begun against an older snapshot.
      this.catalog.atomic(() => {
        check(
          selected.every((name, i) => this.metadata(name) === before[i]),
          "conflict",
        );
        const save = this.catalog.db.prepare(
          "INSERT INTO file_cache(name,metadata) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET metadata=excluded.metadata",
        );
        for (const { name, entry, temp } of staged) {
          const path = filePath(
            directory(this.catalog.root, folder),
            objectName(name, entry.sha256),
          );
          renameSync(temp, path);
          save.run(name, JSON.stringify(entry));
        }
        syncParent(staged[0]!.temp);
        this.catalog.audit("file-cache.refresh", target, requestId);
      });
      this.prune();
      return this.state(manifest);
    } finally {
      for (const file of staged) {
        try {
          rmSync(file.temp, { force: true });
        } catch {
          /* private staging only */
        }
      }
      this.busy = false;
    }
  }

  private prune() {
    // Never unlink an old object until the new references have committed.
    try {
      this.catalog.atomic(() => {
        const dir = directory(this.catalog.root, folder);
        const keep = new Set(
          names.map((name) => {
            const entry = this.entry(name);
            return entry && objectName(name, entry.sha256);
          }),
        );
        for (const file of readdirSync(dir)) {
          if (
            /^(game|main|TEST_REMOTE_MODULE)\.[a-f0-9]{64}\.jsc$/.test(file) &&
            !keep.has(file)
          )
            rmSync(filePath(dir, file), { force: true });
        }
      });
    } catch {
      /* Retry unused files on the next successful refresh. */
    }
  }
}
