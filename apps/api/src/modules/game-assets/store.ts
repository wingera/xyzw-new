import {
  lstatSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { ZodError } from "zod";
import {
  GameAssetIdSchema,
  GameAssetIndexSchema,
  GameAssetObjectParamsSchema,
  type GameAssetCleanup,
  type GameAssetImage,
  type GameAssetIndex,
  type GameAssetJob,
  type GameAssetRemoteSyncRequest,
  type GameAssetState,
  type GameAssetTarget,
  type GameAssetVariant,
} from "@xyzw/contracts";
import { AssetCatalog, type Reference, type Release } from "./catalog.js";
import {
  AssetFailure,
  check,
  defaultReserve,
  digest,
  directory,
  filePath,
  fingerprint,
  freeBytes,
  maxImage,
  maxManifest,
  parseJson,
  readFile,
  scanUnreferencedObjects,
  storageRoot,
  syncParent,
  writeNew,
} from "./files.js";
import {
  approvedManifest,
  publicIndex,
  approvedSources,
  buildIndex,
  diffBundles,
  hasAssetVariant,
  type Approval,
} from "./manifest.js";
import { checkOffline } from "./offline.js";
import { validateImage } from "./images.js";
import {
  validateKtx2Header,
  type Ktx2Runner,
  type Ktx2ToolName,
} from "./ktx2Transcode.js";
import {
  inspectUpstreamBundles,
  stageRemoteSyncSource,
} from "./remoteSync.js";
import { runVerifyOrRepair } from "./storeVerify.js";

const objectName = (
  file: Pick<GameAssetImage | GameAssetVariant, "sha256" | "format">,
) => file.sha256 + "." + file.format;
const objectPath = (name: string) => "objects/" + name.slice(0, 2) + "/" + name;
const indexPath = (id: string) => "releases/" + id + ".json";
const iso = (time: number) => new Date(time).toISOString();
const safeReason = (error: unknown): NonNullable<GameAssetJob["reason"]> => {
  if (error instanceof AssetFailure) return error.reason;
  if (error instanceof ZodError || error instanceof SyntaxError)
    return "invalid";
  if (
    error instanceof TypeError ||
    (error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError"))
  ) {
    return "storage";
  }
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "ENOSPC") return "capacity";
    if (error.code === "ENOENT" || error.code === "ELOOP") return "integrity";
    return "storage";
  }
  return "invalid";
};

export const emptyAssetState = (): GameAssetState => ({
  configured: false,
  enabled: false,
  variantsEnabled: false,
  remoteSyncEnabled: false,
  ktx2Encoder: null,
  revision: 0,
  current: null,
  previous: null,
  sources: [],
  releases: [],
  jobs: [],
  objects: 0,
  bytes: 0,
  freeBytes: 0,
  reserveBytes: 0,
  delivery: { allowed: 0, missed: 0, allowedBytes: 0 },
});

export class GameAssetStore {
  readonly root: string;
  readonly catalog: AssetCatalog;
  private readonly reserve: number;
  private readonly activeWindows: () => boolean;
  private readonly remoteSyncEnabled: boolean;
  private readonly remoteFetch?: typeof fetch;
  private readonly ktx2Runner?: Ktx2Runner;
  private ktx2Encoder: Ktx2ToolName | null;
  private readonly pending = new Map<string, Promise<GameAssetJob>>();
  private readonly syncPlans = new Map<
    string,
    { input: GameAssetRemoteSyncRequest; releaseId: string; reviewer: string }
  >();
  private readonly checked = new Map<string, string>();
  private permissions?: { stamp: string; sources: Map<string, Approval> };
  private selected?: {
    stamp: string;
    digest: string;
    variantsEnabled: boolean;
    index: GameAssetIndex;
  };
  private readonly delivery = { allowed: 0, missed: 0, allowedBytes: 0 };

  constructor(
    root: string,
    options: {
      reserve?: number;
      activeWindows?: () => boolean;
      remoteSyncEnabled?: boolean;
      ktx2Encoder?: Ktx2ToolName | null;
      remoteFetch?: typeof fetch;
      ktx2Runner?: Ktx2Runner;
    } = {},
  ) {
    this.root = storageRoot(root, true);
    this.catalog = new AssetCatalog(this.root);
    this.reserve = options.reserve ?? defaultReserve;
    this.activeWindows = options.activeWindows ?? (() => false);
    this.remoteSyncEnabled = options.remoteSyncEnabled ?? false;
    this.ktx2Encoder = options.ktx2Encoder ?? null;
    this.remoteFetch = options.remoteFetch;
    this.ktx2Runner = options.ktx2Runner;
  }
  setKtx2Encoder(tool: Ktx2ToolName | null) {
    this.ktx2Encoder = tool;
  }
  async close() {
    for (const id of this.pending.keys())
      if (this.catalog.job(id)?.state === "running") this.catalog.cancel(id);
    await Promise.allSettled(this.pending.values());
    this.catalog.db.close();
  }
  state(): GameAssetState {
    const control = this.catalog.control();
    const totals = this.catalog.db
      .prepare<
        [],
        { objects: number; bytes: number }
      >("SELECT COUNT(*) AS objects, COALESCE(SUM(bytes),0) AS bytes FROM (SELECT name,MAX(bytes) AS bytes FROM refs GROUP BY name)")
      .get()!;
    let sources: string[] = [];
    try {
      sources = approvedSources(this.root).map((s) => s.sourceId);
    } catch {
      /* No usable approvals. */
    }
    return {
      ...emptyAssetState(),
      ...totals,
      configured: true,
      enabled: !!control.enabled,
      variantsEnabled: !!control.variantsEnabled,
      remoteSyncEnabled: this.remoteSyncEnabled,
      ktx2Encoder: this.ktx2Encoder,
      current: control.current,
      previous: control.previous,
      revision: control.revision,
      freeBytes: freeBytes(this.root),
      reserveBytes: this.reserve,
      releases: this.catalog.releases().map((row) => this.catalog.summary(row)),
      sources,
      jobs: this.catalog.recentJobs(),
      delivery: { ...this.delivery },
    };
  }
  private approved(row: Pick<Release, "source" | "approval" | "expires">) {
    try {
      const stamp = fingerprint(this.root, "state/approvals.json");
      if (stamp !== this.permissions?.stamp) {
        const sources = new Map(
          approvedSources(this.root).map((s) => [s.sourceId, s]),
        );
        this.permissions = { stamp, sources };
      }
      const approval = this.permissions.sources.get(row.source);
      return (
        approval?.manifestSha256 === row.approval &&
        Date.parse(approval.expiresAt) >= row.expires &&
        row.expires > Date.now()
      );
    } catch {
      return false;
    }
  }
  private validRelease(id: string) {
    const row = this.catalog.release(GameAssetIdSchema.parse(id));
    check(row && row.status !== "revoked" && this.approved(row), "unapproved");
    return row;
  }
  private index(row: Release) {
    const bytes = readFile(this.root, indexPath(row.id), maxManifest);
    check(digest(bytes) === row.indexHash, "integrity");
    const index = GameAssetIndexSchema.parse(parseJson(bytes));
    check(index.releaseId === row.id, "integrity");
    return index;
  }
  select(target: GameAssetTarget) {
    return this.publishedIndex(target)?.index;
  }
  publishedIndex(target: GameAssetTarget) {
    const control = this.catalog.control();
    if (!control.enabled || !control.current) return;
    try {
      const row = this.validRelease(control.current);
      if (row.status !== "published") return;
      const summary = this.catalog.summary(row);
      if (
        summary.platform !== target.platform ||
        summary.build !== target.build ||
        summary.manifestVersion !== target.manifestVersion
      )
        return;
      const stamp = fingerprint(this.root, indexPath(row.id));
      const variantsEnabled = !!control.variantsEnabled;
      if (
        this.selected?.stamp !== stamp ||
        this.selected.digest !== row.indexHash ||
        this.selected.variantsEnabled !== variantsEnabled
      ) {
        const rawIndex = this.index(row);
        const index: GameAssetIndex = variantsEnabled
          ? rawIndex
          : {
              ...rawIndex,
              bundles: rawIndex.bundles.map((b) => ({
                ...b,
                files: b.files.map(({ variants: _variants, ...rest }) => rest),
              })),
            };
        this.selected = {
          stamp,
          digest: row.indexHash,
          variantsEnabled,
          index,
        };
      }
      return publicIndex(this.selected.index, row.indexHash, variantsEnabled);
    } catch {
      /* A broken index never falls back to another version. */
    }
  }
  diff(id: string) {
    const { current } = this.catalog.control();
    return {
      current,
      releaseId: id,
      bundles: diffBundles(
        current ? this.index(this.validRelease(current)) : undefined,
        this.index(this.validRelease(id)),
      ),
    };
  }
  private intact(name: string, bytes: number, force = false) {
    try {
      const path = objectPath(name);
      const signature = fingerprint(this.root, path, bytes);
      if (!force && this.checked.get(name) === signature) return true;
      if (digest(readFile(this.root, path, maxImage)) !== name.slice(0, 64))
        return false;
      if (this.checked.size >= 20000) this.checked.clear();
      this.checked.set(name, signature);
      return true;
    } catch {
      return false;
    }
  }
  allowObject(prefix: string, file: string) {
    const entry = GameAssetObjectParamsSchema.safeParse({ prefix, file })
      .success
      ? this.catalog.grants(file).find((row) => this.approved(row))
      : undefined;
    if (entry && this.intact(file, entry.bytes) && this.approved(entry)) {
      this.delivery.allowed++;
      this.delivery.allowedBytes += entry.bytes;
      return {
        maxAge: Math.max(
          0,
          Math.min(86400, Math.floor((entry.expires - Date.now()) / 1000)),
        ),
      };
    }
    this.delivery.missed++;
  }

  start(
    operation: GameAssetJob["operation"],
    target: string,
    requestId?: string,
  ) {
    GameAssetIdSchema.parse(target);
    if (operation === "import") {
      const approved = approvedSources(this.root).some(
        (s) => s.sourceId === target,
      );
      check(approved, "unapproved");
    } else this.validRelease(target);
    const job = this.catalog.begin(operation, target, requestId);
    const task = this.run({ ...job }).finally(() =>
      this.pending.delete(job.jobId),
    );
    this.pending.set(job.jobId, task);
    // An HTTP caller may only poll the persisted job. Avoid an unhandled
    // rejection even if the catalog itself becomes unwritable.
    void task.catch(() => {});
    return job;
  }
  async wait(id: string) {
    const result = (await this.pending.get(id)) ?? this.catalog.job(id);
    check(result, "conflict");
    return result;
  }
  async inspectUpstream() {
    check(this.remoteSyncEnabled, "conflict");
    const { current } = this.catalog.control();
    let base: GameAssetIndex | undefined;
    if (current) {
      try {
        base = this.index(this.validRelease(current));
      } catch {
        base = undefined;
      }
    }
    return inspectUpstreamBundles(base, this.remoteFetch);
  }
  startRemoteSync(
    input: GameAssetRemoteSyncRequest,
    reviewer: string,
    requestId?: string,
  ) {
    check(this.remoteSyncEnabled, "conflict");
    if (input.ktx2Encoding !== "none") check(this.ktx2Encoder, "conflict");
    const { current } = this.catalog.control();
    if (input.mode === "delta") check(current && this.validRelease(current), "conflict");
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const suffix = Math.random().toString(16).slice(2, 6);
    const sourceId = `web-sync-${stamp}-${suffix}`;
    const releaseId = input.releaseId ?? `rel-${stamp}-${suffix}`;
    check(!this.catalog.used(releaseId), "conflict");
    const job = this.catalog.begin("sync", sourceId, requestId);
    this.syncPlans.set(job.jobId, { input, releaseId, reviewer });
    const task = this.run({ ...job }).finally(() => {
      this.syncPlans.delete(job.jobId);
      this.pending.delete(job.jobId);
    });
    this.pending.set(job.jobId, task);
    void task.catch(() => {});
    return job;
  }
  private async run(job: GameAssetJob) {
    await yieldTurn();
    const stage = join(this.root, "staging", job.jobId);
    try {
      this.catalog.checkpoint(job, true);
      directory(this.root, "staging/" + job.jobId, true, 0o700);
      if (job.operation === "sync") {
        const plan = this.syncPlans.get(job.jobId);
        check(plan, "invalid");
        const { current } = this.catalog.control();
        const baseIndex =
          plan.input.mode === "delta" && current
            ? this.index(this.validRelease(current))
            : undefined;
        await stageRemoteSyncSource({
          root: this.root,
          stage,
          sourceId: job.target,
          releaseId: plan.releaseId,
          input: plan.input,
          reviewer: plan.reviewer,
          baseIndex,
          reserveBytes: this.reserve,
          ktx2Tool: this.ktx2Encoder,
          ktx2Runner: this.ktx2Runner,
          fetchImpl: this.remoteFetch,
          checkpoint: (force) => this.catalog.checkpoint(job, force),
          job,
        });
        job.completed = 0;
        return await this.generate(job, stage);
      }
      if (job.operation === "import") return await this.generate(job, stage);
      return await this.verify(job, stage);
    } catch (error) {
      return this.catalog.finish(job, safeReason(error));
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  private async generate(job: GameAssetJob, stage: string) {
    const { record, manifest } = approvedManifest(this.root, job.target);
    const { releaseId } = manifest;
    const control = this.catalog.control();
    check(!this.catalog.used(releaseId), "conflict");
    const baseId = manifest.mode === "delta" ? manifest.baseReleaseId : null;
    if (baseId) check(baseId === control.current, "conflict");
    const base = baseId ? this.index(this.validRelease(baseId)) : undefined;
    const index = buildIndex(manifest, base);
    const encoded = JSON.stringify(index);
    const refs = new Map<string, Reference>();
    const inherited = new Map(
      baseId
        ? this.catalog.references(baseId).map((ref) => [ref.name, ref])
        : [],
    );
    const originals = new Map(
      base?.bundles.map((b) => [
        b.name,
        new Map(b.files.map((f) => [f.path, f])),
      ]),
    );
    const priorRef = (bundle: string, file: GameAssetImage) => {
      const original = originals.get(bundle)?.get(file.path);
      const same =
        original &&
        objectName(original) === objectName(file) &&
        original.bytes === file.bytes;
      return same ? inherited.get(objectName(file)) : undefined;
    };
    const sourcePath = (bundle: string, file: GameAssetImage) =>
      "sources/" + job.target + "/files/" + bundle + "/" + file.path;
    const offline = manifest.offline
      ? await checkOffline(
          this.root,
          job.target,
          index,
          manifest.offline,
          () => this.catalog.checkpoint(job),
          (bundle, file) =>
            priorRef(bundle, file)
              ? objectPath(objectName(file))
              : sourcePath(bundle, file),
        )
      : { groups: 0, variants: 0, chains: 0 };
    const files = index.bundles.flatMap((b) =>
      b.files.map((file) => ({ bundle: b.name, file })),
    );
    const variantFiles = files.flatMap(({ file }) => file.variants ?? []);
    const totalBytes =
      files.reduce((n, { file }) => n + file.bytes, 0) +
      variantFiles.reduce((n, v) => n + v.bytes, 0);
    const variantBytes = variantFiles.reduce((n, v) => n + v.bytes, 0);
    check(
      freeBytes(this.root) >=
        this.reserve + totalBytes + Buffer.byteLength(encoded),
      "capacity",
    );
    check(this.catalog.releases().length < 128, "capacity");
    job.total = files.length;
    this.catalog.checkpoint(job, true);
    for (const { bundle, file } of files) {
      await yieldTurn();
      this.catalog.checkpoint(job);
      const name = objectName(file);
      const prior = priorRef(bundle, file);
      const origin = prior?.origin ?? sourcePath(bundle, file);
      let dims: { width: number; height: number } | undefined;
      if (prior) {
        check(this.intact(name, file.bytes), "integrity");
      } else {
        const bytes = readFile(this.root, origin, file.bytes);
        check(
          bytes.length === file.bytes && digest(bytes) === file.sha256,
          "integrity",
        );
        if (!refs.has(name)) {
          dims = await validateImage(file, bytes);
          if (!this.intact(name, file.bytes))
            writeNew(join(stage, name), bytes);
        }
      }
      const known = refs.get(name);
      check(!known || known.bytes === file.bytes, "integrity");
      refs.set(name, { name, bytes: file.bytes, origin });

      for (const variant of file.variants ?? []) {
        const vName = objectName(variant);
        const vOrigin =
          "sources/" +
          job.target +
          "/variants/" +
          bundle +
          "/" +
          file.path +
          "." +
          variant.format;
        // A content hash alone does not bind a variant to this image.
        const priorV = prior && hasAssetVariant(originals.get(bundle)?.get(file.path), variant)
          ? inherited.get(vName) : undefined;
        if (priorV && priorV.bytes === variant.bytes) {
          check(this.intact(vName, variant.bytes), "integrity");
          const knownV = refs.get(vName);
          check(!knownV || knownV.bytes === variant.bytes, "integrity");
          refs.set(vName, {
            name: vName,
            bytes: variant.bytes,
            origin: priorV.origin,
          });
        } else {
          if (!dims) {
            const origBytes = readFile(
              this.root,
              prior ? objectPath(name) : origin,
              file.bytes,
            );
            dims = await validateImage(file, origBytes);
          }
          const vBytes = readFile(this.root, vOrigin, variant.bytes);
          check(
            vBytes.length === variant.bytes &&
              digest(vBytes) === variant.sha256 &&
              validateKtx2Header(vBytes, dims.width, dims.height),
            "integrity",
          );
          if (!refs.has(vName) && !this.intact(vName, variant.bytes)) {
            writeNew(join(stage, vName), vBytes, 0o440);
          }
          const knownV = refs.get(vName);
          check(!knownV || knownV.bytes === variant.bytes, "integrity");
          refs.set(vName, { name: vName, bytes: variant.bytes, origin: vOrigin });
        }
      }
      job.completed++;
    }
    this.catalog.checkpoint(job, true);
    writeNew(join(stage, "index.json"), encoded, 0o400);
    const row: Release = {
      id: releaseId,
      source: job.target,
      approval: record.manifestSha256,
      indexHash: digest(encoded),
      status: "candidate",
      expires: Date.parse(record.expiresAt),
      summary: JSON.stringify({
        releaseId,
        baseReleaseId: baseId,
        createdAt: iso(Date.now()),
        expiresAt: record.expiresAt,
        platform: index.platform,
        build: index.build,
        manifestVersion: index.manifestVersion,
        bundles: index.bundles.length,
        images: files.length,
        bytes: totalBytes,
        variantImages: variantFiles.length,
        variantBytes,
        offline,
      }),
    };
    const created: string[] = [];
    try {
      return this.catalog.atomic(() => {
        this.catalog.checkpoint(job);
        check(
          this.catalog.control().revision === control.revision &&
            !this.catalog.used(releaseId),
          "conflict",
        );
        check(
          approvedSources(this.root).some(
            (s) =>
              s.sourceId === row.source &&
              s.manifestSha256 === row.approval &&
              s.expiresAt === record.expiresAt,
          ),
          "unapproved",
        );
        if (baseId) this.validRelease(baseId);
        check(freeBytes(this.root) >= this.reserve, "capacity");
        for (const ref of refs.values()) {
          const path = objectPath(ref.name);
          directory(this.root, "objects/" + ref.name.slice(0, 2), true, 0o750);
          const destination = filePath(this.root, path);
          if (!lstatSync(destination, { throwIfNoEntry: false })) {
            renameSync(join(stage, ref.name), destination);
            created.push(destination);
            syncParent(destination);
          }
          check(this.intact(ref.name, ref.bytes), "integrity");
        }
        const destination = filePath(this.root, indexPath(releaseId));
        // A crash may have left an unreferenced index on disk. Only a
        // byte-identical retry may adopt it.
        if (!lstatSync(destination, { throwIfNoEntry: false })) {
          renameSync(join(stage, "index.json"), destination);
          created.push(destination);
          syncParent(destination);
        }
        check(
          digest(readFile(this.root, indexPath(releaseId), maxManifest)) ===
            row.indexHash,
          "integrity",
        );
        this.catalog.insert(row, [...refs.values()]);
        this.catalog.update(control, "candidate", releaseId);
        return this.catalog.finish(job, null);
      });
    } catch (error) {
      for (const path of created) rmSync(path, { force: true });
      throw error;
    }
  }
  private async verify(job: GameAssetJob, stage: string) {
    return runVerifyOrRepair({
      root: this.root,
      catalog: this.catalog,
      reserve: this.reserve,
      job,
      stage,
      validRelease: (id) => this.validRelease(id),
      readIndex: (row) => this.index(row),
      intact: (name, bytes, force) => this.intact(name, bytes, force),
      onRepairedObject: (name) => this.checked.delete(name),
      onRestoredIndex: () => {
        this.selected = undefined;
      },
    });
  }

  private checkReady(id: string) {
    const row = this.validRelease(id);
    const index = this.index(row);
    const refs = new Map(
      this.catalog.references(id).map((ref) => [ref.name, ref.bytes]),
    );
    const seen = new Set<string>();
    for (const bundle of index.bundles)
      for (const file of bundle.files) {
        const name = objectName(file);
        check(refs.get(name) === file.bytes, "integrity");
        seen.add(name);
        for (const variant of file.variants ?? []) {
          const vName = objectName(variant);
          check(refs.get(vName) === variant.bytes, "integrity");
          seen.add(vName);
        }
      }
    check(seen.size === refs.size, "integrity");
    for (const [name, bytes] of refs)
      check(this.intact(name, bytes), "integrity");
    check(this.approved(row), "unapproved");
    return row;
  }
  change(
    revision: number,
    action:
      | { op: "publish" | "revoke"; releaseId: string }
      | { op: "rollback" }
      | { op: "mapping"; enabled?: boolean; variantsEnabled?: boolean },
    requestId?: string,
  ) {
    this.catalog.atomic(() => {
      const control = this.catalog.control();
      check(control.revision === revision, "conflict");
      let target: string | null;
      switch (action.op) {
        case "mapping": {
          const nextEnabled =
            action.enabled !== undefined ? action.enabled : !!control.enabled;
          const nextVariants =
            action.variantsEnabled !== undefined
              ? action.variantsEnabled
              : nextEnabled
                ? !!control.variantsEnabled
                : false;
          if (nextVariants) check(nextEnabled, "conflict");
          if (nextEnabled) {
            check(
              control.current &&
                this.checkReady(control.current).status === "published",
              "conflict",
            );
          }
          control.enabled = Number(nextEnabled);
          control.variantsEnabled = Number(nextVariants);
          this.selected = undefined;
          target = `${nextEnabled ? "on" : "off"}:ktx2=${nextVariants ? "on" : "off"}`;
          break;
        }
        case "publish": {
          target = GameAssetIdSchema.parse(action.releaseId);
          const row = this.checkReady(target);
          check(row.status === "candidate", "conflict");
          const { baseReleaseId } = this.catalog.summary(row);
          if (baseReleaseId) {
            check(baseReleaseId === control.current, "conflict");
            this.validRelease(baseReleaseId);
          }
          check(this.approved(row), "unapproved");
          this.catalog.setStatus(target, "published");
          const last = control.current && this.catalog.release(control.current);
          if (last && this.approved(last)) control.previous = control.current;
          control.current = target;
          break;
        }
        case "rollback": {
          target = control.previous;
          check(
            target && this.checkReady(target).status === "published",
            "conflict",
          );
          control.previous = control.current;
          control.current = target;
          break;
        }
        case "revoke":
          target = GameAssetIdSchema.parse(action.releaseId);
          check(
            this.catalog.release(target) &&
              this.catalog.release(target)?.status !== "revoked",
            "conflict",
          );
          this.catalog.setStatus(target, "revoked");
          if (control.previous === target) control.previous = null;
          if (control.current === target) control.current = null;
          break;
      }
      this.catalog.update(control, action.op, target, requestId);
    });
    return this.state();
  }
  preview(): GameAssetCleanup {
    const { revision, current, previous } = this.catalog.control();
    const activeWindows = this.activeWindows();
    const releases: string[] = [];
    const keep = new Set<string>();
    for (const row of this.catalog.releases()) {
      if (
        row.id !== current &&
        row.id !== previous &&
        (row.status === "revoked" ||
          row.expires <= Date.now() ||
          (row.status === "published" && !activeWindows))
      ) {
        releases.push(row.id);
      } else {
        for (const ref of this.catalog.references(row.id)) keep.add(ref.name);
      }
    }
    const { objects, bytes } = scanUnreferencedObjects(this.root, keep);
    const plan = {
      releases: releases.sort(),
      objects,
      bytes,
      activeWindows,
    };
    return { ...plan, planId: digest(JSON.stringify({ revision, ...plan })) };
  }
  cleanup(planId: string, requestId?: string) {
    return this.catalog.atomic(() => {
      check(!this.catalog.active(), "conflict");
      const plan = this.preview();
      check(plan.planId === planId, "conflict");
      for (const id of plan.releases) this.catalog.drop(id);
      this.catalog.update(
        this.catalog.control(),
        "cleanup",
        plan.planId,
        requestId,
      );
      // The plan can only remove unprotected versions. Do not touch sources,
      // H5 accounts, user settings, other jobs, or unrecognized filenames.
      for (const name of plan.objects) {
        unlinkSync(filePath(this.root, objectPath(name)));
        this.checked.delete(name);
      }
      for (const id of plan.releases)
        rmSync(filePath(this.root, indexPath(id)), { force: true });
      return plan;
    });
  }
}
