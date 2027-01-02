import { test } from "node:test";
import assert from "node:assert/strict";
import { readGameTable } from "./gameTables.js";
import type { HttpTransport } from "../infrastructure/transport.js";
import { automationDefinitions } from "../scheduler/automation/definitions.js";
import { dailyDefinitions } from "../modules/task-control/dailyDefinitions.js";
import { claimAchievements } from "../scheduler/achievements.js";

function sample(name = "config") {
  const hex = "7cb951ccbb1a42f987a6b9c3d009506f";
  const table: Record<string, unknown> =
    name === "config"
      ? {
          COMMIT_ID: "v1",
          DailyTaskConf: {
            "1": { id: 1, completeCondition: 4, completeValue: 2 },
          },
        }
      : {
          AchievementTaskList: {
            "1": { id: 1, AchievementId: 1, completeValue: 2 },
          },
        };
  const index = {
    name: "config",
    importBase: "import",
    paths: { "0": [name, 0] },
    types: ["cc.JsonAsset"],
    uuids: [
      hex.slice(0, 2) + Buffer.from(hex.slice(2), "hex").toString("base64"),
    ],
    versions: { import: [0, "abcde"] },
    packs: {},
    deps: [],
    redirect: [],
    encrypted: false,
    isZip: false,
  };
  const payload = [
    1,
    0,
    0,
    [["cc.JsonAsset", ["_name", "json"], 1]],
    [[0, 0, 1, 3]],
    [[0, name, table]],
    0,
    0,
    [],
    [],
    [],
  ];
  const calls: string[] = [];
  const transport: HttpTransport = async (input) => {
    const path = input.url.pathname;
    calls.push(path);
    assert.equal(input.url.origin, "https://xxz-xyzw-res.hortorgames.com");
    assert.deepEqual(input.allowHosts, [input.url.hostname]);
    assert.equal(input.redirects, 0);
    assert.ok(input.timeoutMs > 0 && input.timeoutMs <= 10000);
    assert.equal(input.body, undefined);
    assert.equal(input.headers, undefined);
    if (path === `/data/v1/${name}.json`)
      return { status: 404, headers: {}, body: Buffer.alloc(0) };
    if (path === "/remote/config/config.v1.json") {
      assert.equal(input.maxBytes, 65536);
      return {
        status: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(index)),
      };
    }
    assert.equal(
      path,
      "/remote/config/import/7c/7cb951cc-bb1a-42f9-87a6-b9c3d009506f.abcde.json",
    );
    return {
      status: 200,
      headers: {},
      body: Buffer.from(JSON.stringify(payload)),
    };
  };
  return { index, payload, calls, table, transport };
}
test("legacy JSON and a verified Cocos JsonAsset both feed daily tasks and the shared rule cache", async () => {
  const old = sample();
  const direct = await readGameTable("v1", "config", async () => ({
    status: 200,
    headers: {},
    body: Buffer.from(JSON.stringify(old.table)),
  }));
  const decoded = await readGameTable("v1", "config", old.transport);
  assert.deepEqual(direct, decoded);
  assert.equal(old.calls.length, 3);
  const result = await dailyDefinitions(old.transport)(async () => ({
    dataBundleVer: "v1",
  }));
  assert.deepEqual(result?.rows.get(4), {
    id: 1,
    completeCondition: 4,
    completeValue: 2,
  });
  const get = automationDefinitions(old.transport);
  await Promise.all([get("v1"), get("v1"), get("v1")]);
  assert.equal(old.calls.length, 9);
});
test("achievements can read the secondary table and always check observed progress", async () => {
  const f = sample("config_ap");
  let claim = 0;
  const state = () => ({
    role: { achievement: { 1: { completeValue: 2, lastClaimId: claim } } },
  });
  await claimAchievements(
    async (cmd) => {
      if (cmd === "system_getdatabundlever") return { dataBundleVer: "v1" };
      if (cmd === "role_getroleinfo") return state();
      assert.equal(cmd, "task_claimachievement");
      claim++;
      return {};
    },
    state(),
    () => true,
    () => true,
    () => {},
    f.transport,
  );
  assert.equal(claim, 1);
  assert.equal(f.calls.length, 3);
});
test("bundle fallback fails closed on malformed paths, duplicate targets, identity mismatches and other asset types", async () => {
  for (const corrupt of [
    (f: ReturnType<typeof sample>) => {
      f.index.importBase = "../";
    },
    (f: ReturnType<typeof sample>) => {
      f.index.types[0] = "cc.BufferAsset";
    },
    (f: ReturnType<typeof sample>) => {
      f.index.uuids[0] = "../other/file";
    },
    (f: ReturnType<typeof sample>) => {
      f.index.versions.import.push(0, "00000");
    },
    (f: ReturnType<typeof sample>) => {
      Object.assign(f.index.paths, { 1: ["config", 0] });
    },
    (f: ReturnType<typeof sample>) => {
      f.index.versions.import[1] = "../..";
    },
    (f: ReturnType<typeof sample>) => {
      f.index.encrypted = true;
    },
    (f: ReturnType<typeof sample>) => {
      f.payload[5] = [[0, "language", f.table]];
    },
    (f: ReturnType<typeof sample>) => {
      f.table.COMMIT_ID = "v2";
    },
    (f: ReturnType<typeof sample>) => {
      delete f.table.COMMIT_ID;
    },
  ]) {
    const f = sample();
    corrupt(f);
    await assert.rejects(readGameTable("v1", "config", f.transport));
    assert.ok(f.calls.length <= 3);
  }
});
test("config paths cannot be supplied by callers and non-404 failures do not try other resources", async () => {
  let requests = 0;
  const reject: HttpTransport = async () => {
    requests++;
    return { status: 503, headers: {}, body: Buffer.alloc(0) };
  };
  for (const invalid of [
    "",
    "..",
    "host/path",
    "v1?x",
    "v%2f1",
    "a".repeat(97),
  ])
    await assert.rejects(readGameTable(invalid, "config", reject));
  assert.equal(requests, 0);
  await assert.rejects(readGameTable("v1", "config", reject));
  assert.equal(requests, 1);
  await assert.rejects(
    readGameTable("v1", "config", async () => ({
      status: 200,
      headers: {},
      body: Buffer.from('{"COMMIT_ID":"v2"}'),
    })),
  );
  await assert.rejects(
    readGameTable("v1", "config_ap", async () => ({
      status: 200,
      headers: {},
      body: Buffer.alloc(8 * 1024 * 1024 + 1),
    })),
  );
});
