import { test } from "node:test";
import assert from "node:assert/strict";
import { commands } from "@xyzw/protocol";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import type { Send } from "../modules/game/actions.js";
import { mergeBox } from "./mergeBox.js";
import { weirdTower } from "./dungeon.js";

function setup() {
  const values = RoleSettingValuesSchema.parse({
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerKey": true,
    "dungeon.weirdTowerMergeReward": true,
    "dungeon.weirdTowerAutoMerge": true,
  });
  const grid = (gridItemId: number, isLock = false, gridConfId = 0) => ({
    gridItemId,
    isLock,
    gridConfId,
  });
  const board = {
    freeEnergy: 1,
    costTotalCnt: 1,
    taskMap: { 1: 0, 2: 1, 3: 2 },
    taskClaimMap: { 2: 1, 3: 0 },
    gridMap: {
      1: {
        1: grid(8, true),
        2: grid(8, false, 1),
        3: grid(8),
        4: grid(8),
        5: grid(9),
      },
    },
  };
  const state = { left: 2, stale: false, stopAfterFirst: false };
  const calls: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    calls.push(command);
    switch (command) {
      case "mergebox_getinfo":
        return { mergeBox: board };
      case "evotower_getinfo":
        return { evoTower: { lotteryLeftCnt: state.left } };
      case "mergebox_claimfreeenergy":
        board.freeEnergy = 0;
        break;
      case "mergebox_openbox":
        assert.deepEqual(
          payload?.pos,
          board.costTotalCnt === 1
            ? { gridX: 4, gridY: 5 }
            : { gridX: 7, gridY: 3 },
        );
        board.costTotalCnt++;
        if (!state.stale) state.left--;
        if (state.stopAfterFirst) values["dungeon.weirdTowerEnable"] = false;
        break;
      case "mergebox_mergeitem":
        assert.deepEqual(payload?.sourcePos, { gridX: 1, gridY: 3 });
        assert.deepEqual(payload?.targetPos, { gridX: 1, gridY: 4 });
        board.gridMap[1][3] = grid(0);
        board.gridMap[1][4] = grid(10);
        break;
      case "mergebox_claimmergeprogress":
        assert.equal(payload?.taskId, 3);
        board.taskClaimMap[3] = 1;
        break;
      default:
        throw new Error("Unexpected command");
    }
    return {};
  };
  return {
    values,
    board,
    state,
    calls,
    run: () => mergeBox(send, () => values),
  };
}
test("tower follows Monster single-loop priority: free key, rewards, merges, then box opening", async () => {
  const f = setup();
  await f.run();
  await f.run();
  assert.deepEqual(
    f.calls.filter((cmd) => !cmd.endsWith("_getinfo")),
    [
      "mergebox_claimfreeenergy",
      "mergebox_claimmergeprogress",
      "mergebox_mergeitem",
      "mergebox_openbox",
      "mergebox_openbox",
    ],
  );
  assert.equal(f.board.gridMap[1][1].gridItemId, 8);
  assert.equal(f.board.gridMap[1][2].gridItemId, 8);
});
test("tower honours individual switches and mid-run cancellation", async () => {
  const f = setup();
  f.values["dungeon.weirdTowerEnable"] = false;
  await f.run();
  assert.equal(f.calls.length, 0);
  f.values["dungeon.weirdTowerEnable"] = true;
  f.values["dungeon.weirdTowerAutoMerge"] = false;
  f.values["dungeon.weirdTowerKey"] = false;
  await f.run();
  assert.deepEqual(f.calls, [
    "mergebox_getinfo",
    "mergebox_claimmergeprogress",
    "mergebox_getinfo",
  ]);
  const stopped = setup();
  stopped.state.stopAfterFirst = true;
  await stopped.run();
  assert.equal(stopped.state.left, 1);
  assert.equal(stopped.board.taskClaimMap[3], 1);
  assert.equal(
    stopped.calls.filter((cmd) => cmd === "mergebox_openbox").length,
    1,
  );
});
test("tower uses official automerge, cost progress rewards and dynamic box selection in Monster order", async () => {
  const values = RoleSettingValuesSchema.parse({
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerKey": true,
    "dungeon.weirdTowerMergeReward": true,
    "dungeon.weirdTowerAutoMerge": true,
  });
  const board: {
    freeEnergy: number;
    costTotalCnt: number;
    costClaimCnt: number;
    taskMap: Record<string, number>;
    taskClaimMap: Record<string, number>;
    gridMap: Record<
      number,
      Record<
        number,
        {
          gridType: number;
          gridItemId: number;
          gridConfId: number;
          openCnt: number;
          isLock: boolean;
        }
      >
    >;
  } = {
    freeEnergy: 0,
    costTotalCnt: 10,
    costClaimCnt: 5,
    taskMap: { "251212207": 1 },
    taskClaimMap: {},
    gridMap: {
      2: {
        1: {
          gridType: 2,
          gridItemId: 6,
          gridConfId: 0,
          openCnt: 0,
          isLock: false,
        },
        2: {
          gridType: 2,
          gridItemId: 6,
          gridConfId: 0,
          openCnt: 0,
          isLock: false,
        },
      },
      5: {
        4: {
          gridType: 1,
          gridItemId: 0,
          gridConfId: 3,
          openCnt: 18,
          isLock: false,
        },
      },
    },
  };
  let left = 1;
  const writes: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (!command.endsWith("_getinfo")) writes.push(command);
    switch (command) {
      case "mergebox_getinfo":
        return { mergeBox: board };
      case "evotower_getinfo":
        return { evoTower: { lotteryLeftCnt: left } };
      case "mergebox_claimcostprogress":
        board.costClaimCnt = 10;
        break;
      case "mergebox_automergeitem":
        board.gridMap[2]![1]!.gridItemId = 0;
        board.gridMap[2]![2]!.gridItemId = 7;
        break;
      case "mergebox_openbox":
        assert.deepEqual(payload?.pos, { gridX: 5, gridY: 4 });
        board.costTotalCnt++;
        board.gridMap[5]![4]!.openCnt++;
        left--;
        break;
      default:
        throw new Error("Unexpected command: " + command);
    }
    return {};
  };
  await mergeBox(send, () => values);
  assert.deepEqual(writes, [
    "mergebox_claimcostprogress",
    "mergebox_automergeitem",
    "mergebox_openbox",
  ]);
});
test("unchanged tower inventory stops further use and invalid positions fail validation", async () => {
  const f = setup();
  f.state.stale = true;
  await assert.rejects(f.run(), /Box opening not confirmed/);
  assert.equal(f.calls.filter((cmd) => cmd === "mergebox_openbox").length, 1);
  const pos = { gridX: 1, gridY: 1 };
  assert.equal(
    commands.mergebox_mergeitem.payload.safeParse({
      actType: 1,
      sourcePos: pos,
      targetPos: pos,
    }).success,
    false,
  );
  assert.equal(
    commands.mergebox_openbox.payload.safeParse({
      actType: 1,
      pos: { gridX: 32, gridY: 1 },
    }).success,
    false,
  );
});

test("weirdTower claims daily tasks before and after climbing and retries once after 500ms settle delay", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:05:00+08:00") });
  const values = RoleSettingValuesSchema.parse({
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerBox": true,
    "dungeon.weirdTowerClimb": true,
    "dungeon.weirdTowerFormation": "1",
  });
  const evoTower: {
    towerId: number;
    energy: number;
    rewardTowerId: number;
    taskMap: Record<string, Record<string, number>>;
    taskClaimMap: Record<string, Record<string, number>>;
  } = {
    towerId: 9,
    energy: 1,
    rewardTowerId: 0,
    taskMap: { "261224": { "1": 3, "2": 5 } },
    taskClaimMap: { "261224": { "1": 0, "2": 0 } },
  };
  let delayedReads = 0;
  const writes: string[] = [];
  const waits: number[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (!command.endsWith("_getinfo")) writes.push(command);
    switch (command) {
      case "evotower_getinfo":
        if (delayedReads === 1) {
          delayedReads = 2;
        } else if (delayedReads === 2) {
          delayedReads = 3;
          evoTower.energy = 0;
          evoTower.towerId = 10;
          evoTower.taskMap["261224"]!["2"] = 6;
        }
        return { evoTower: structuredClone(evoTower) };
      case "evotower_claimtask":
        evoTower.taskClaimMap["261224"]![String(payload?.taskId)] = 1;
        break;
      case "evotower_claimreward":
        evoTower.rewardTowerId = Math.floor(evoTower.towerId / 10);
        break;
      case "evotower_readyfight":
        return { battleData: { id: 101 } };
      case "evotower_fight":
        delayedReads = 1;
        break;
      default:
        throw new Error("Unexpected command: " + command);
    }
    return {};
  };
  await weirdTower(
    send,
    () => values,
    async (_s, _slot, work) => work(),
    async (_key, work) => {
      await work(() => {});
    },
    {
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );
  assert.deepEqual(waits, [500]);
  assert.deepEqual(writes, [
    "evotower_claimtask",
    "evotower_readyfight",
    "evotower_fight",
    "evotower_claimreward",
    "evotower_claimtask",
  ]);
});
