import Database from "better-sqlite3";
import { chmodSync, lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  GameAssetJobSchema,
  GameAssetReleaseSchema,
  type GameAssetJob,
  type GameAssetState,
} from "@xyzw/contracts";
import { check, directory, filePath } from "./files.js";

export type Release = {
  id: string;
  source: string;
  approval: string;
  indexHash: string;
  status: "candidate" | "published" | "revoked";
  summary: string;
  expires: number;
};
export type Control = Pick<
  GameAssetState,
  "revision" | "current" | "previous"
> & { enabled: number; variantsEnabled: number };
export type Reference = { name: string; bytes: number; origin: string };
type JobRow = { data: string };
const parseJob = (row: JobRow) =>
  GameAssetJobSchema.parse(JSON.parse(row.data));
const staleMs = 120_000;

// A separate catalog lets the CLI run without opening the workbench database
// or loading any account secrets. Only metadata and fixed SQL live here.
export class AssetCatalog {
  readonly db: Database.Database;
  private readonly readControl;
  private readonly readRelease;
  private readonly readGrants;
  constructor(readonly root: string) {
    directory(root, "objects", true, 0o750);
    for (const sub of ["releases", "staging", "state", "sources", "quarantine"])
      directory(root, sub, true, 0o700);
    const path = filePath(root, "state/catalog.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
      check(!stat || (stat.isFile() && stat.nlink === 1));
    }
    this.db = new Database(path, { timeout: 3000 });
    chmodSync(path, 0o600);
    try {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("foreign_keys = ON");
      this.db.pragma("synchronous = FULL");
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS control (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
        variantsEnabled INTEGER NOT NULL DEFAULT 0, current TEXT, previous TEXT
      );
      INSERT OR IGNORE INTO control(id,revision,enabled,variantsEnabled,current,previous) VALUES (1,0,0,0,NULL,NULL);
      CREATE TABLE IF NOT EXISTS releases (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, approval TEXT NOT NULL, indexHash TEXT NOT NULL,
        status TEXT NOT NULL, summary TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS refs (
        releaseId TEXT NOT NULL REFERENCES releases(id) ON DELETE CASCADE, name TEXT NOT NULL,
        bytes INTEGER NOT NULL, origin TEXT NOT NULL, PRIMARY KEY(releaseId,name)
      );
      CREATE INDEX IF NOT EXISTS refs_objects ON refs(name);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, data TEXT NOT NULL, active INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS single_writer ON jobs(active) WHERE active=1;
      CREATE TABLE IF NOT EXISTS changes (
        seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, target TEXT, requestId TEXT
      );
      CREATE TABLE IF NOT EXISTS file_cache (
        name TEXT PRIMARY KEY, metadata TEXT NOT NULL
      );
    `);
      const cols = this.db
        .prepare<[], { name: string }>("PRAGMA table_info(control)")
        .all();
      if (!cols.some((c) => c.name === "variantsEnabled")) {
        this.db.exec(
          "ALTER TABLE control ADD COLUMN variantsEnabled INTEGER NOT NULL DEFAULT 0",
        );
      }
      this.readControl = this.db.prepare<[], Control>("SELECT * FROM control WHERE id=1");
      this.readRelease = this.db.prepare<[string], Release>("SELECT * FROM releases WHERE id=?");
      this.readGrants = this.db.prepare<
        [string, number, number],
        Pick<Release, "expires" | "source" | "approval"> & { bytes: number }
      >(`SELECT refs.bytes, releases.expires, releases.source, releases.approval
         FROM refs JOIN releases ON releases.id=refs.releaseId JOIN control ON control.id=1
         WHERE refs.name=? AND releases.expires>? AND control.enabled=1
         AND (?=0 OR control.variantsEnabled=1) AND releases.status='published'
         ORDER BY releases.expires DESC`);
      this.recover();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  atomic<T>(fn: () => T) {
    return this.db.transaction(fn).immediate();
  }
  control() {
    return this.readControl.get()!;
  }
  update(
    control: Control,
    action: string,
    target: string | null,
    requestId?: string,
  ) {
    const result = this.db
      .prepare(
        "UPDATE control SET revision=revision+1, enabled=?, variantsEnabled=?, current=?, previous=? WHERE id=1 AND revision=?",
      )
      .run(
        control.enabled,
        control.variantsEnabled,
        control.current,
        control.previous,
        control.revision,
      );
    check(result.changes === 1, "conflict");
    this.audit(action, target, requestId);
  }
  audit(action: string, target: string | null, requestId?: string) {
    this.db
      .prepare(
        "INSERT INTO changes(at,action,target,requestId) VALUES(?,?,?,?)",
      )
      .run(Date.now(), action, target, requestId ?? null);
  }
  release(id: string) {
    return this.readRelease.get(id);
  }
  used(id: string) {
    // A release ID is immutable even after cleanup and on case-insensitive disks.
    return !!this.db
      .prepare(
        "SELECT 1 FROM changes WHERE action='candidate' AND target=? COLLATE NOCASE LIMIT 1",
      )
      .get(id);
  }
  releases() {
    return this.db
      .prepare<[], Release>("SELECT * FROM releases ORDER BY rowid DESC")
      .all();
  }
  summary(row: Release) {
    return GameAssetReleaseSchema.parse({
      ...JSON.parse(row.summary),
      status: row.status,
    });
  }
  references(id: string) {
    return this.db
      .prepare<
        [string],
        Reference
      >("SELECT name,bytes,origin FROM refs WHERE releaseId=?")
      .all(id);
  }
  insert(row: Release, refs: Reference[]) {
    this.db
      .prepare(
        "INSERT INTO releases VALUES(@id,@source,@approval,@indexHash,@status,@summary,@expires)",
      )
      .run(row);
    const add = this.db.prepare("INSERT INTO refs VALUES(?,?,?,?)");
    for (const ref of refs) add.run(row.id, ref.name, ref.bytes, ref.origin);
  }
  grants(name: string) {
    return this.readGrants.all(name, Date.now(), Number(name.endsWith(".ktx2")));
  }
  setStatus(id: string, status: Release["status"]) {
    this.db.prepare("UPDATE releases SET status=? WHERE id=?").run(status, id);
  }
  drop(id: string) {
    this.db.prepare("DELETE FROM releases WHERE id=?").run(id);
  }
  active() {
    const row = this.db
      .prepare<[], JobRow>("SELECT data FROM jobs WHERE active=1")
      .get();
    return row && parseJob(row);
  }
  job(id: string) {
    const row = this.db
      .prepare<[string], JobRow>("SELECT data FROM jobs WHERE id=?")
      .get(id);
    return row && parseJob(row);
  }
  recentJobs() {
    return this.db
      .prepare<[], JobRow>("SELECT data FROM jobs ORDER BY rowid DESC LIMIT 20")
      .all()
      .map(parseJob);
  }
  private save(job: GameAssetJob) {
    job.updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO jobs VALUES (?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET data=excluded.data,active=excluded.active,updated=excluded.updated`,
      )
      .run(
        job.jobId,
        JSON.stringify(job),
        Number(["running", "cancelling"].includes(job.state)),
        Date.now(),
      );
    return job;
  }
  recover() {
    const stale = this.atomic(() => {
      const active = this.active();
      if (active && Date.now() - Date.parse(active.updatedAt) > staleMs) {
        this.save({ ...active, state: "failed", reason: "interrupted" });
        return active.jobId;
      }
    });
    if (stale)
      rmSync(join(this.root, "staging", stale), {
        recursive: true,
        force: true,
      });
  }
  begin(
    operation: GameAssetJob["operation"],
    target: string,
    requestId?: string,
  ) {
    this.recover();
    return this.atomic(() => {
      check(!this.active(), "conflict");
      const job = this.save({
        jobId: randomUUID(),
        operation,
        target,
        state: "running",
        reason: null,
        completed: 0,
        total: 0,
        updatedAt: new Date().toISOString(),
      });
      this.audit(operation, target, requestId);
      return job;
    });
  }
  checkpoint(job: GameAssetJob, force = false) {
    const current = this.active();
    check(
      current?.jobId === job.jobId && current.state === "running",
      "interrupted",
    );
    if (
      force ||
      job.completed === job.total ||
      job.completed % 32 === 0 ||
      Date.now() - Date.parse(job.updatedAt) > 1000
    ) {
      this.atomic(() => {
        check(this.job(job.jobId)?.state === "running", "interrupted");
        this.save(job);
      });
    }
  }
  cancel(id: string, requestId?: string) {
    return this.atomic(() => {
      const job = this.active();
      check(job?.jobId === id, "conflict");
      this.audit("cancel", job.target, requestId);
      return this.save({ ...job, state: "cancelling" });
    });
  }
  finish(job: GameAssetJob, reason: GameAssetJob["reason"]) {
    return this.atomic(() => {
      const active = this.active();
      if (active?.jobId !== job.jobId) return this.job(job.jobId)!;
      const cancelled = active.state === "cancelling";
      return this.save({
        ...job,
        state: cancelled ? "cancelled" : reason ? "failed" : "completed",
        reason: cancelled ? null : reason,
      });
    });
  }
}
