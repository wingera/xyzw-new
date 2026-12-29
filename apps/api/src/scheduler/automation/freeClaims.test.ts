import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { dailyActions } from "../../db/schema/game.js";
import type { Send } from "../../modules/game/actions.js";
import { automationFixture } from "../../test/automation.js";
import { daily } from "../daily.js";
import { GameFailure } from "../gameFailure.js";
import { automationDefinitions } from "./definitions.js";

function setup(
  t: TestContext,
  key: "daily.collectAnyJar" | "other.claimCodex",
) {
  const f = automationFixture(t, "2026-12-29T08:00:00+08:00");
  const settings = RoleSettingValuesSchema.parse({
    [key]: true,
    "club.sign": true,
  });
  const role = { ...f.actor, book: { bookPoint: 1897, bookLastReward: 38 } };
  const helpers = { "0": { bottleType: 0, obtainCnt: 0 } };
  const calls: string[] = [],
    logs: string[] = [];
  const stages = Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [
      i + 1,
      {
        id: i + 1,
        start: i === 0 ? 0 : i === 1 ? 20 : (i - 1) * 50,
        stage: i === 0 ? 20 : i * 50,
      },
    ]),
  );
  const definitions = automationDefinitions(async ({ url }) => ({
    status: 200,
    headers: {},
    body: Buffer.from(
      JSON.stringify(
        url.pathname.endsWith("/config_ap.json")
          ? { BookStageConf: stages }
          : { COMMIT_ID: "fixture" },
      ),
    ),
  }));
  const send: Send = async (command) => {
    calls.push(command);
    if (command === "role_getroleinfo") return { role: structuredClone(role) };
    if (command === "system_getdatabundlever")
      return { dataBundleVer: "fixture" };
    if (command === "bottlehelper_getinfo")
      return {
        role: { bottleHelpers: { bottleHelper: structuredClone(helpers) } },
      };
    if (command === "bottlehelper_claim") {
      if (!helpers[0].obtainCnt)
        throw new GameFailure("游戏服务拒绝请求（错误码 2000150）", true);
      helpers[0].obtainCnt = 0;
      role.dailyTask.complete[14] = 1;
    } else if (command === "book_claimpointreward") {
      if (role.book.bookPoint < 1900)
        throw new GameFailure("游戏服务拒绝请求（错误码 600020）", true);
      role.book.bookLastReward++;
    } else assert.equal(command, "legion_signin");
    return {};
  };
  const run = (issue: Send = send) =>
    daily(
      f.db,
      f.role.id,
      () => settings,
      issue,
      (text) => logs.push(text),
      undefined,
      definitions,
      undefined,
      async () => {},
    );
  return {
    run,
    send,
    calls,
    logs,
    settings,
    helpers,
    role,
    stages,
    reserved: () =>
      f.db
        .select()
        .from(dailyActions)
        .all()
        .some((row) => row.key === key),
  };
}

test("empty jar inventory cannot abort the next daily task or reserve today's claim", async (t) => {
  const f = setup(t, "daily.collectAnyJar");
  await f.run();
  assert.ok(f.calls.includes("bottlehelper_getinfo"));
  assert.ok(!f.calls.includes("bottlehelper_claim"));
  assert.ok(f.calls.includes("legion_signin"));
  assert.equal(f.reserved(), false);
  f.helpers[0].obtainCnt = 1;
  await f.run();
  await f.run();
  assert.equal(f.calls.filter((c) => c === "bottlehelper_claim").length, 1);
  assert.ok(f.reserved());
});

test("codex uses the next configured threshold, not just an enabled switch", async (t) => {
  const f = setup(t, "other.claimCodex");
  await f.run();
  assert.ok(!f.calls.includes("book_claimpointreward"));
  assert.ok(f.calls.includes("legion_signin"));
  assert.equal(f.reserved(), false);
  f.role.book.bookPoint = 1900;
  await f.run();
  await f.run();
  assert.equal(f.calls.filter((c) => c === "book_claimpointreward").length, 1);
  assert.ok(f.reserved());
});

test("a remaining 2000150 is isolated without guessing its meaning or repeating the claim", async (t) => {
  const f = setup(t, "daily.collectAnyJar");
  f.helpers[0].obtainCnt = 2;
  let written = 0;
  const issue: Send = async (cmd) => {
    if (cmd !== "bottlehelper_claim") return f.send(cmd);
    written++;
    throw new GameFailure("游戏服务拒绝请求（错误码 2000150）", true);
  };
  assert.match((await f.run(issue)) ?? "", /部分失败.*2000150/);
  assert.ok(f.calls.includes("legion_signin"));
  assert.ok(f.reserved());
  await f.run(issue);
  assert.equal(written, 1);
});

test("a rejected jar claim is skipped only after a fresh empty readback", async (t) => {
  const f = setup(t, "daily.collectAnyJar");
  f.helpers[0].obtainCnt = 2;
  const result = await f.run(async (cmd) => {
    if (cmd === "bottlehelper_claim") f.helpers[0].obtainCnt = 0;
    return f.send(cmd);
  });
  assert.equal(result, undefined);
  assert.ok(f.logs.some((line) => /2000150.*无可领/.test(line)));
  assert.ok(f.calls.includes("legion_signin"));
  assert.ok(f.reserved());
});

test("unknown or invalid jar fields and a newly enabled save mode cannot authorize a claim", async (t) => {
  const f = setup(t, "daily.collectAnyJar");
  for (const raw of [
    {},
    {
      role: {
        bottleHelpers: { bottleHelper: { 0: { bottleType: 1, obtainCnt: 3 } } },
      },
    },
  ]) {
    await f.run(async (cmd) =>
      cmd === "bottlehelper_getinfo" ? raw : f.send(cmd),
    );
  }
  f.helpers[0].obtainCnt = 1;
  await f.run(async (cmd) => {
    if (cmd === "bottlehelper_getinfo") f.settings["daily.jarSaveMode"] = true;
    return f.send(cmd);
  });
  assert.ok(!f.calls.includes("bottlehelper_claim"));
  assert.equal(f.reserved(), false);
});

test("invalid codex stage configuration never consumes an attempt", async (t) => {
  const f = setup(t, "other.claimCodex");
  f.role.book.bookPoint = 2000;
  f.stages[39]!.start = 0;
  await f.run();
  assert.equal(f.reserved(), false);
  assert.ok(!f.calls.includes("book_claimpointreward"));
  assert.ok(f.logs.some((line) => line.includes("图鉴奖励配置")));
});

test("only an explicit 600020 on the codex claim is isolated", async (t) => {
  const f = setup(t, "other.claimCodex");
  f.role.book.bookPoint = 1900;
  const issue: Send = async (cmd) => {
    if (cmd === "book_claimpointreward")
      throw new GameFailure(
        "游戏服务拒绝请求（不满足图鉴升级条件，错误码 600020）",
        true,
      );
    return f.send(cmd);
  };
  await f.run(issue);
  assert.ok(f.reserved());
  assert.ok(f.calls.includes("legion_signin"));
  assert.ok(f.logs.some((line) => line.includes("600020")));
});

test("unconfirmed codex results cannot count as rewards or cause a repeat", async (t) => {
  const f = setup(t, "other.claimCodex");
  f.role.book.bookPoint = 1900;
  await assert.rejects(
    f.run(async (cmd) => (cmd === "book_claimpointreward" ? {} : f.send(cmd))),
    /not confirmed/,
  );
  assert.ok(f.reserved());
  await f.run();
  assert.ok(!f.calls.includes("book_claimpointreward"));
});

test("a rejected helper query and an ambiguous codex timeout still fail closed", async (t) => {
  const f = setup(t, "daily.collectAnyJar");
  await assert.rejects(
    f.run(async (cmd) => {
      if (cmd === "bottlehelper_getinfo")
        throw new GameFailure("游戏服务拒绝请求（错误码 2000150）", true);
      return f.send(cmd);
    }),
    /2000150/,
  );
  assert.equal(f.reserved(), false);
  f.settings["daily.collectAnyJar"] = false;
  f.settings["other.claimCodex"] = true;
  f.role.book.bookPoint = 1900;
  await assert.rejects(
    f.run(async (cmd) => {
      if (cmd === "book_claimpointreward") throw new GameFailure("指令超时");
      return f.send(cmd);
    }),
    /指令超时/,
  );
  assert.ok(!f.calls.includes("legion_signin"));
});
