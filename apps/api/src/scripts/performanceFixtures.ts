// Offline fixtures only. No deployment paths, account data or network I/O.
import { randomUUID } from "node:crypto";
import { GameAssetIndexSchema, ResourceKeySchema, RoleSettingValuesSchema } from "@xyzw/contracts";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema/auth.js";
import { samples } from "../db/schema/game.js";
import { roles } from "../db/schema/roles.js";
import { settings } from "../db/schema/persistence.js";
import { configs } from "../db/schema/workbench.js";
import { digest as accessDigest } from "../infrastructure/crypto.js";
import { AssetCatalog } from "../modules/game-assets/catalog.js";
import { digest, storageRoot } from "../modules/game-assets/files.js";
import { GameFileCache } from "../modules/game-assets/fileCache.js";
import { iso } from "../plugins/auth.js";
import { automationDefinitions } from "../scheduler/automation/definitions.js";
import { key } from "../test/client.js";
import { put, sampleTarget } from "../test/gameAssets.js";

export function seedAccount(db: Db, secret: string, count: number, runs: number) {
  const owner = randomUUID(), access = key(), now = iso();
  const ids = Array.from({ length: count }, () => randomUUID());
  const values = RoleSettingValuesSchema.parse({});
  const amounts = z.record(ResourceKeySchema, z.int()).parse(
    Object.fromEntries(ResourceKeySchema.options.map((key, i) => [key, 1000 + i])),
  );
  db.transaction(() => {
    db.insert(users).values({
      id: owner, username: "Bench" + count, usernameKey: "bench" + count,
      email: count + "@example.org", passwordHash: "unused", createdAt: now,
    }).run();
    db.insert(sessions).values({
      id: randomUUID(), userId: owner, family: randomUUID(),
      accessHash: accessDigest(secret, "access:" + access), refreshHash: key(),
      accessUntil: iso(Date.now() + 600_000), expiresAt: iso(Date.now() + 600_000),
    }).run();
    ids.forEach((id, i) => {
      db.insert(roles).values({
        id, userId: owner, name: "Bench" + i, server: "S1", encrypted: "unused",
        gameRoleId: String(100000 + i), createdAt: now, sortOrder: i,
      }).run();
      db.insert(settings).values({ roleId: id, values, updatedAt: now }).run();
      db.insert(samples).values({
        roleId: id, day: now.slice(0, 10), sampledAt: now, sampleId: randomUUID(),
        latest: amounts, baseline: amounts,
      }).run();
      db.insert(configs).values({
        roleId: id, enabled: false, enabledModules: ["daily-tasks"],
        cronExpression: "0 8 * * *", updatedAt: now,
      }).run();
    });
    const insert = db.$client.prepare(`INSERT INTO task_runs
      (id,user_id,role_id,role_name,trigger,status,started_at,finished_at,summary)
      VALUES (?,?,?,?,'schedule','succeeded',?,?,'done')`);
    for (let i = 0; i < runs; i++) {
      const at = iso(1_780_000_000_000 + i * 60_000);
      insert.run(randomUUID(), owner, ids[i % count], "Bench" + (i % count), at, at);
    }
  });
  return { roleId: ids[0]!, cookies: { xyzw_access: access } };
}

export function seedAssets(dir: string) {
  const root = storageRoot(dir);
  const releaseId = "bench", expires = Date.now() + 86_400_000;
  const expiresAt = iso(expires);
  const bundles = Array.from({ length: 1349 }, (_, bundle) => ({
    name: "images" + bundle, version: "v1",
    files: Array.from({ length: bundle < 1043 ? 9 : 8 }, (_, pos) => {
      const i = pos * 1349 + bundle;
      return {
        path: "assets/images/" + i + "/example.png",
        format: "png", sha256: digest("img" + i), bytes: 16_384,
        variants: i < 7863 ? [{
          format: "ktx2", encoding: "etc1s", sha256: digest("var" + i), bytes: 8192,
        }] : undefined,
      };
    }),
  }));
  const encoded = JSON.stringify(GameAssetIndexSchema.parse({
    ...sampleTarget, schemaVersion: 1, releaseId, bundles,
  }));
  const approval = digest("fixture");
  put(root, "state/approvals.json", JSON.stringify([{
    sourceId: releaseId, manifestSha256: approval, reviewer: "offline",
    scope: "public", expiresAt,
  }]));
  put(root, "releases/bench.json", encoded);
  const catalog = new AssetCatalog(root);
  catalog.insert({
    id: releaseId, source: releaseId, approval, indexHash: digest(encoded),
    expires, status: "published",
    summary: JSON.stringify({
      ...sampleTarget, releaseId, baseReleaseId: null, createdAt: iso(), expiresAt,
      bundles: bundles.length, images: 11835, bytes: 11835 * 16384,
      variantImages: 7863, variantBytes: 7863 * 8192,
      offline: { groups: 0, variants: 0, chains: 0 },
    }),
  }, []);
  catalog.update({
    ...catalog.control(), enabled: 1, variantsEnabled: 1, current: releaseId,
  }, "publish", releaseId);
  const bytes = Buffer.alloc(16 * 1024 * 1024, 55);
  const file = { version: "bench", hash: "abcde", sha256: digest(bytes),
    bytes: bytes.length, updatedAt: iso() };
  put(root, "state/file-cache/game." + file.sha256 + ".jsc", bytes);
  catalog.db.prepare("INSERT INTO file_cache VALUES ('game',?)").run(JSON.stringify(file));
  return {
    root, file, catalog, cache: new GameFileCache(catalog, false, undefined, true),
    url: "/api/v1/game-assets/index?" + new URLSearchParams(sampleTarget) + "&revalidate=1",
  };
}

export async function seedRules() {
  const rows = (count: number, row: (id: number) => unknown) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, row(i + 1)]));
  const body = Buffer.from(JSON.stringify({
    COMMIT_ID: "fixture",
    StudyRewardConf: rows(10, (id) => ({ id, correctNum: id, actId: 1, periodType: 2 })),
    StudyConf: rows(500, (id) => ({
      id, questionType: 1, question: "Question " + id, optionA: "", optionB: "", correctOption: 1,
    })),
    ActFestivalConf: {
      ...rows(999, (id) => ({ id, actType: 1, start: 1, end: 2, parameters: [] })),
      1234567: { id: 1234567, actType: 19, start: 1780000000, end: 1780003600, parameters: [60, 10, 1] },
    },
    ConstantConf: { actMultiTowerDailyStartTime: 0, actMultiTowerDailyEndTime: 24 },
    ActMultiTowerScheduleConf: {
      1: { id: 1, actId: 1234567, actDay: [1, 1], openTowerType: [1] },
    },
    ActMultiTowerShowConf: {
      1: { id: 1, actId: 1234567, towerType: 1, maxRewardLevel: 8 },
    },
  }));
  const definitions = automationDefinitions(async () => ({ status: 200, headers: {}, body }));
  return definitions("fixture");
}
