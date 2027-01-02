import test from "node:test";
import assert from "node:assert/strict";
import { commands } from "@xyzw/protocol";
import type { Send } from "../modules/game/actions.js";
import type { HttpTransport } from "../infrastructure/transport.js";
import { claimAchievements } from "./achievements.js";

test("achievements use the versioned table and verify every stage before continuing", async () => {
  let last = 0,
    claims = 0,
    confirm = true,
    attempts = 0;
  const read = () => ({
    role: {
      achievement: {
        1: { lastClaimId: last, completeValue: 2 },
        14: { lastClaimId: 0, completeValue: 2000 },
      },
    },
  });
  const send: Send = async (cmd, payload) => {
    commands[cmd].payload.parse(payload ?? {});
    if (cmd === "role_getroleinfo") return read();
    if (cmd === "system_getdatabundlever") return { dataBundleVer: "v_23" };
    assert.equal(cmd, "task_claimachievement");
    assert.equal(payload?.achievementId, 1);
    claims++;
    if (confirm) last++;
    return {};
  };
  const fetch: HttpTransport = async (input) => {
    assert.equal(input.url.pathname, "/data/v_23/config_ap.json");
    return {
      status: 200,
      headers: {},
      body: Buffer.from(
        JSON.stringify({
          AchievementTaskList: [1, 2, 3, 4].map((id) => ({
            id,
            AchievementId: id === 4 ? 14 : 1,
            completeValue: id === 4 ? 1000 : id,
          })),
        }),
      ),
    };
  };
  const run = () =>
    claimAchievements(
      send,
      read(),
      () => true,
      () => {
        attempts++;
        return true;
      },
      () => {},
      fetch,
    );
  await run();
  assert.equal(claims, 2);
  assert.equal(attempts, 1);
  await run();
  assert.equal(claims, 2);
  last = 0;
  confirm = false;
  await assert.rejects(run(), /not confirmed/);
  assert.equal(claims, 3);
  await claimAchievements(
    send,
    read(),
    () => true,
    () => true,
    () => {},
    async () => ({ status: 200, body: Buffer.from("{}"), headers: {} }),
  );
  assert.equal(claims, 3);
});
