import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { automationDefinitions, ruleView, table } from "../../config/gameRules.js";
import { quizTable, resolveQuiz } from "../study.js";
import { skinEvent } from "../skin/event.js";

function load(answer: 1 | 2) {
  return automationDefinitions(async ({ url }) => ({
    status: 200, headers: {},
    body: Buffer.from(JSON.stringify({
      COMMIT_ID: url.pathname.split("/")[2],
      StudyRewardConf: Object.fromEntries(Array.from({ length: 10 }, (_, i) =>
        [i + 1, { id: i + 1, correctNum: i + 1, actId: 1, periodType: 2 }])),
      StudyConf: { 1: {
        id: 1, questionType: 1, optionA: "", optionB: "", question: "sample", correctOption: answer,
      } },
      ConstantConf: { actMultiTowerDailyStartTime: 0, actMultiTowerDailyEndTime: 24 },
      ActFestivalConf: { 1234567: {
        id: 1234567, actType: 19, start: 1780000000, end: 1780003600, parameters: [60, 10, 1],
      } },
      ActMultiTowerScheduleConf: {
        1: { id: 1, actId: 1234567, actDay: [1, 1], openTowerType: [1] },
      },
      ActMultiTowerShowConf: {
        1: { id: 1, actId: 1234567, towerType: 1, maxRewardLevel: 8 },
      },
    })),
  }));
}

test("rule views share only one successfully loaded snapshot, independent of version spelling", async () => {
  const read = load(1);
  const first = await read("v1");
  const index = quizTable(first);
  assert.equal(quizTable(await read("v1")), index);
  const questions = [{ id: 1, question: "sample" }];
  const other = quizTable(await load(2)("v1"));
  assert.deepEqual(resolveQuiz(questions, new Map(), index).options, [1]);
  assert.deepEqual(resolveQuiz(questions, new Map(), other).options, [2]);
  assert.ok(resolveQuiz(questions, new Map([["sample", 2]]), index).error);
  assert.ok(Object.isFrozen(index.lookup(1)?.texts));
  assert.notEqual(quizTable(await read("v2")), index);
  assert.notEqual(quizTable(await read("v1")), index);
  const mutable = { ...first };
  assert.notEqual(quizTable(mutable), quizTable(mutable));
  mutable.StudyConf = {};
  assert.throws(() => quizTable(mutable));
});

test("cached schedules re-evaluate time windows and never share a caller's target array", async () => {
  const rules = await load(1)("v1");
  const start = 1_780_000_000_000;
  assert.equal(skinEvent(rules, start - 1), undefined);
  const event = skinEvent(rules, start)!;
  event.targets.push(5);
  assert.deepEqual(skinEvent(rules, start + 1)?.targets, [1]);
  assert.equal(skinEvent(rules, start + 3_601_000), undefined);
});

test("failed views are retried and mismatched row ids remain invalid", async () => {
  const rules = await load(1)("v1");
  let builds = 0;
  const view = ruleView(["StudyConf"], () => {
    if (++builds === 1) throw new Error("invalid");
    return { value: builds };
  });
  assert.throws(() => view(rules), /invalid/);
  assert.equal(view(rules).value, 2);
  assert.equal(view(rules).value, 2);
  const row = z.object({ id: z.int() });
  assert.throws(() => table({ 1: { id: 2 } }, row), z.ZodError);
  assert.throws(() => table({ 1: { id: 1 }, 2: { id: 2 } }, row, 1), z.ZodError);
});
