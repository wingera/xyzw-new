import {
  existsSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  GameAssetIdSchema,
  type GameAssetBundle,
  type GameAssetImage,
  type GameAssetIndex,
  type GameAssetJob,
  type GameAssetRemoteSyncRequest,
  type GameAssetUpstream,
} from "@xyzw/contracts";
import { H5_SHARED_ASSET_DEFAULTS } from "@xyzw/shared";
import {
  buildSyncManifest,
  extractCocosImageCandidates,
} from "./cocosConfig.js";
import {
  AssetFailure,
  check,
  digest,
  directory,
  freeBytes,
  maxBatch,
  maxImage,
  maxManifest,
  parseJson,
  syncParent,
} from "./files.js";
import { prepareUpstreamImage } from "./images.js";
import {
  transcodeImageToKtx2,
  type Ktx2Runner,
  type Ktx2ToolName,
} from "./ktx2Transcode.js";
import { approvedSources, type Approval } from "./manifest.js";

export const UPSTREAM_MANIFEST_URL =
  "https://xxz-xyzw.hortorgames.com/login/manifest?platform=hortor&version=0.1.0-androidh5";
export const UPSTREAM_REMOTE_BASE =
  "https://xxz-xyzw-res.hortorgames.com/remote/";
const UPSTREAM_TIMEOUT_MS = 20_000;
const DOWNLOAD_CONCURRENCY = 8;
const FETCH_RETRY_DELAYS_MS = [300, 900] as const;

async function fetchWithRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: Omit<RequestInit, "signal">,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= FETCH_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (
        (res.status === 429 || res.status >= 500) &&
        attempt < FETCH_RETRY_DELAYS_MS.length
      ) {
        await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAYS_MS[attempt]));
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      if (attempt < FETCH_RETRY_DELAYS_MS.length) {
        await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAYS_MS[attempt]));
      }
    }
  }
  throw lastError instanceof AssetFailure
    ? lastError
    : new AssetFailure("storage");
}

export interface RemoteManifestResult {
  codeVersion: string;
  bundleVers: Record<string, string>;
}

// The CDN also sends gzip without Content-Length. Cap the decoded stream,
// including chunked responses, before buffering a complete object.
export async function readRemoteBytes(res: Response, limit: number) {
  check(res.body, "storage");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const length = res.headers.get("content-length");
    check(length === null || Number(length) <= limit, "capacity");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      check(total <= limit, "capacity");
      chunks.push(value);
    }
    check(total > 0, "integrity");
    if (length !== null && !res.headers.has("content-encoding"))
      check(total === Number(length), "integrity");
    return Buffer.concat(chunks, total);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const upstreamVersions = z
  .object({
    launcher: z.string(),
    game: z.string(),
    codeVersion: GameAssetIdSchema,
  })
  .catchall(z.unknown());
const unpack = (value: unknown) =>
  typeof value === "string" ? parseJson(Buffer.from(value)) : value;

/**
 * Fetches the fixed official H5 manifest (no credentials, no redirects).
 */
export async function fetchUpstreamManifest(
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<RemoteManifestResult> {
  const init: RequestInit = {
    method: "POST",
    headers: {
      Accept: "application/json,text/plain,*/*",
      "Content-Type": "application/json;charset=UTF-8",
    },
    body: "",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  };
  const res = signal
    ? await fetchImpl(UPSTREAM_MANIFEST_URL, { ...init, signal })
    : await fetchWithRetry(fetchImpl, UPSTREAM_MANIFEST_URL, init);
  if (!res.ok) {
    await res.body?.cancel();
    throw new AssetFailure("storage");
  }
  const raw = z
    .object({ body: z.unknown() })
    .parse(parseJson(await readRemoteBytes(res, maxManifest)));
  const body = z.object({ bundleVers: z.unknown() }).parse(unpack(raw.body));
  const bv = upstreamVersions.parse(unpack(body.bundleVers));
  const bundleVers: Record<string, string> = {};
  for (const [k, v] of Object.entries(bv)) {
    if (
      typeof v === "string" &&
      k !== "codeVersion" &&
      k !== "COMMIT_ID" &&
      GameAssetIdSchema.safeParse(k).success &&
      GameAssetIdSchema.safeParse(v).success
    ) {
      bundleVers[k] = v;
    }
  }
  return { codeVersion: bv.codeVersion, bundleVers };
}

export async function inspectUpstreamBundles(
  currentIndex: GameAssetIndex | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<GameAssetUpstream> {
  const remote = await fetchUpstreamManifest(fetchImpl);
  const currentMap = new Map(
    currentIndex?.bundles.map((b) => [b.name, b.version]) ?? [],
  );
  const items: GameAssetUpstream["bundles"] = [];
  for (const [name, upstreamVersion] of Object.entries(remote.bundleVers)) {
    const currentVersion = currentMap.get(name) ?? null;
    const status =
      currentVersion === null
        ? "added"
        : currentVersion === upstreamVersion
          ? "unchanged"
          : "changed";
    items.push({ name, upstreamVersion, currentVersion, status });
  }
  const rank = { changed: 0, added: 1, unchanged: 2 } as const;
  items.sort((a, b) =>
    rank[a.status] !== rank[b.status]
      ? rank[a.status] - rank[b.status]
      : a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0,
  );
  const changedCount = items.filter((i) => i.status !== "unchanged").length;
  return {
    codeVersion: remote.codeVersion,
    manifestVersion: H5_SHARED_ASSET_DEFAULTS.manifestVersion,
    checkedAt: new Date().toISOString(),
    totalBundles: items.length,
    changedCount,
    bundles: items,
  };
}

async function fetchFixedRemoteBytes(
  fetchImpl: typeof fetch,
  relativePath: string,
  limitBytes: number,
): Promise<Buffer | null> {
  check(
    !relativePath.includes("..") &&
      !relativePath.includes("?") &&
      !relativePath.includes("#"),
    "invalid",
  );
  const res = await fetchWithRetry(
    fetchImpl,
    UPSTREAM_REMOTE_BASE + relativePath,
    {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    },
  );
  if (res.status === 404) return null;
  check(res.ok, "storage");
  const buf = Buffer.from(await res.arrayBuffer());
  check(buf.length > 0 && buf.length <= limitBytes, "capacity");
  return buf;
}

function detectFormat(path: string): GameAssetImage["format"] {
  if (path.endsWith(".png")) return "png";
  if (path.endsWith(".webp")) return "webp";
  return "jpeg";
}

function atomicallyRegisterApproval(root: string, entry: Approval) {
  let existing: Approval[] = [];
  try {
    existing = approvedSources(root);
  } catch {
    existing = [];
  }
  const filtered = existing.filter((row) => row.sourceId !== entry.sourceId);
  filtered.push(entry);
  check(filtered.length <= 256, "capacity");
  const stateDir = directory(root, "state", true, 0o700);
  const tmp = join(stateDir, `approvals.${Date.now()}.tmp`);
  const target = join(stateDir, "approvals.json");
  writeFileSync(tmp, JSON.stringify(filtered, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, target);
  syncParent(target);
}

/**
 * Stages a controlled remote sync from the fixed official upstream into
 * `sources/<sourceId>/` and records the administrator's explicit approval in
 * `state/approvals.json`. Never publishes or flips any online pointer.
 */
export async function stageRemoteSyncSource(params: {
  root: string;
  stage: string;
  sourceId: string;
  releaseId: string;
  input: GameAssetRemoteSyncRequest;
  reviewer: string;
  baseIndex?: GameAssetIndex;
  reserveBytes: number;
  ktx2Tool: Ktx2ToolName | null;
  ktx2Runner?: Ktx2Runner;
  fetchImpl?: typeof fetch;
  checkpoint: (force?: boolean) => void;
  job: GameAssetJob;
}): Promise<void> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const { input } = params;
  if (input.ktx2Encoding !== "none") {
    check(params.ktx2Tool, "conflict");
  }
  if (input.mode === "delta") {
    check(params.baseIndex, "conflict");
  }

  params.checkpoint(true);
  const remote = await fetchUpstreamManifest(fetchImpl);
  params.checkpoint(true);

  const stageSource = join(params.stage, "source-staging");
  mkdirSync(join(stageSource, "files"), { recursive: true, mode: 0o700 });
  if (input.ktx2Encoding !== "none") {
    mkdirSync(join(stageSource, "variants"), { recursive: true, mode: 0o700 });
  }

  const baseByName = new Map(
    params.baseIndex?.bundles.map((b) => [b.name, b]) ?? [],
  );
  const selected = [...new Set(input.bundles)].sort();
  params.job.total = selected.length;
  params.checkpoint(true);

  let totalBytes = 0;
  const nextBundles = new Map<string, GameAssetBundle>(baseByName);
  if (input.mode === "full") nextBundles.clear();

  for (const bundleName of selected) {
    params.checkpoint();
    const bundleVersion = remote.bundleVers[bundleName];
    if (!bundleVersion) {
      params.job.completed += 1;
      continue;
    }
    const existing = baseByName.get(bundleName);
    if (
      input.mode === "delta" &&
      existing &&
      existing.version === bundleVersion
    ) {
      nextBundles.set(bundleName, existing);
      params.job.completed += 1;
      continue;
    }

    const configBytes = await fetchFixedRemoteBytes(
      fetchImpl,
      `${bundleName}/config.${bundleVersion}.json`,
      8 * 1024 * 1024,
    );
    if (!configBytes) {
      params.job.completed += 1;
      continue;
    }
    const candidates = extractCocosImageCandidates(parseJson(configBytes));
    const files: GameAssetImage[] = [];

    let cursor = 0;
    await Promise.all(
      Array.from(
        { length: Math.min(DOWNLOAD_CONCURRENCY, Math.max(1, candidates.length)) },
        async () => {
          while (true) {
            const idx = cursor;
            cursor += 1;
            if (idx >= candidates.length) return;
            params.checkpoint();
            const cand = candidates[idx]!;
            for (const relPath of cand.candidatePaths) {
              let rawBytes: Buffer | null;
              try {
                rawBytes = await fetchFixedRemoteBytes(
                  fetchImpl,
                  `${bundleName}/${relPath}`,
                  maxImage,
                );
              } catch {
                // Skip individual transient/oversized image so remaining assets continue;
                // missing entries transparently fall back to origin CDN at runtime.
                continue;
              }
              if (!rawBytes) continue;
              const format = detectFormat(relPath);
              const prepared = await prepareUpstreamImage(
                relPath,
                format,
                rawBytes,
              );
              if (!prepared) break;
              const { entry, bytes, dims } = prepared;
              totalBytes += bytes.length;
              check(totalBytes <= maxBatch, "capacity");
              check(
                freeBytes(params.root) >= params.reserveBytes + totalBytes,
                "capacity",
              );

              const fileOut = join(stageSource, "files", bundleName, relPath);
              mkdirSync(dirname(fileOut), { recursive: true, mode: 0o700 });
              writeFileSync(fileOut, bytes, { mode: 0o600 });

              if (input.ktx2Encoding !== "none" && params.ktx2Tool) {
                const ktxOut = join(
                  stageSource,
                  "variants",
                  bundleName,
                  `${relPath}.ktx2`,
                );
                mkdirSync(dirname(ktxOut), { recursive: true, mode: 0o700 });
                const tr = await transcodeImageToKtx2({
                  tool: params.ktx2Tool,
                  inputPath: fileOut,
                  outputPath: ktxOut,
                  expectedWidth: dims.width,
                  expectedHeight: dims.height,
                  originalBytes: bytes.length,
                  encoding: input.ktx2Encoding,
                  runner: params.ktx2Runner,
                });
                if (tr.accepted && tr.sha256 && tr.bytes) {
                  totalBytes += tr.bytes;
                  check(totalBytes <= maxBatch, "capacity");
                  entry.variants = [
                    {
                      format: "ktx2",
                      encoding: tr.encoding,
                      sha256: tr.sha256,
                      bytes: tr.bytes,
                    },
                  ];
                }
              }
              files.push(entry);
              break;
            }
          }
        },
      ),
    );

    nextBundles.set(bundleName, {
      name: bundleName,
      version: bundleVersion,
      files,
    });
    params.job.completed += 1;
    params.checkpoint();
  }

  const finalBundles = [...nextBundles.values()];
  check(finalBundles.length > 0, "invalid");
  const manifest = buildSyncManifest({
    mode: input.mode,
    releaseId: params.releaseId,
    platform: H5_SHARED_ASSET_DEFAULTS.platform,
    build: H5_SHARED_ASSET_DEFAULTS.build,
    manifestVersion: H5_SHARED_ASSET_DEFAULTS.manifestVersion,
    bundles: finalBundles,
    base: params.baseIndex,
  });
  const encodedManifest = JSON.stringify(manifest, null, 2) + "\n";
  writeFileSync(join(stageSource, "manifest.json"), encodedManifest, {
    mode: 0o600,
  });

  params.checkpoint(true);
  const sourcesDir = directory(params.root, "sources", true, 0o700);
  const finalSourceDir = join(sourcesDir, params.sourceId);
  check(!existsSync(finalSourceDir), "conflict");
  renameSync(stageSource, finalSourceDir);
  syncParent(finalSourceDir);

  const safeReviewer = GameAssetIdSchema.safeParse(params.reviewer).success
    ? params.reviewer
    : "admin-web";
  atomicallyRegisterApproval(params.root, {
    sourceId: params.sourceId,
    manifestSha256: digest(encodedManifest),
    scope: "public",
    reviewer: safeReviewer,
    expiresAt: "2099-12-31T23:59:59.000Z",
  });
}
