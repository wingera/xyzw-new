import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { commands } from "@xyzw/protocol";
import { quizTable, resolveQuiz, weeklyQuiz } from "./study.js";
import { mapById } from "../test/automation.js";
import type { Send } from "../modules/game/actions.js";

function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const rows = [
    {
      id: 201,
      question: "Example",
      questionType: 1,
      optionA: "",
      optionB: "",
      correctOption: 2,
    },
    {
      id: 202,
      question: "Second",
      questionType: 1,
      optionA: "",
      optionB: "",
      correctOption: 1,
    },
  ];
  const current = {
    COMMIT_ID: "approved",
    StudyConf: mapById(rows),
    StudyRewardConf: mapById(
      Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        actId: 1,
        correctNum: i + 1,
        periodType: 2,
      })),
    ),
  };
  const questions = rows.map(({ id, question }) => ({ id, question }));
  const state = {
    active: true,
    count: 0,
    reservations: 0,
    ver: "approved",
    available: true,
  };
  const calls: string[] = [],
    warnings: string[] = [];
  const send: Send = async (command, payload) => {
    calls.push(command);
    commands[command].payload.parse(payload ?? {});
    if (command === "role_getroleinfo")
      return {
        role: {
          study: {
            beginTime: Math.floor(Date.now() / 1000),
            maxCorrectNum: state.count,
          },
        },
      };
    if (command === "system_getdatabundlever")
      return { dataBundleVer: state.ver };
    if (command === "study_startgame")
      return { role: { study: { id: 7 } }, questionList: questions };
    if (command === "study_answer") {
      assert.deepEqual(payload?.option, [state.count === 0 ? 2 : 1]);
      state.count++;
      return {};
    }
    if (command === "study_claimreward") return {};
    assert.fail(command);
  };
  const run = (local = new Map<string, number>(), useTable = true) =>
    weeklyQuiz(
      send,
      local,
      () => state.active,
      () => ++state.reservations === 1,
      (msg) => warnings.push(msg),
      useTable
        ? async () => {
            if (!state.available) throw Error("no table");
            return current;
          }
        : undefined,
    );
  return { run, current, questions, state, calls, warnings };
}
test("optional versioned weekly quiz verifies every ID and text before the first answer", async (t) => {
  const f = setup(t);
  await f.run(new Map(), false);
  assert.equal(f.calls.length, 0);
  await f.run();
  assert.equal(f.state.count, 2);
  assert.deepEqual(f.calls.slice(-5), [
    "study_answer",
    "study_answer",
    "role_getroleinfo",
    "study_claimreward",
    "study_claimreward",
  ]);
});
for (const bad of [
  "conflict",
  "text",
  "id",
  "release",
  "missing",
  "reward",
  "duplicate",
] as const)
  test("an ambiguous quiz is never answered: " + bad, async (t) => {
    const f = setup(t);
    if (bad === "text") f.questions[1]!.question = "Changed";
    if (bad === "id") f.questions[1]!.id = 203;
    if (bad === "release") f.state.ver = "other";
    if (bad === "missing") f.state.available = false;
    if (bad === "reward") f.current.StudyRewardConf[3]!.correctNum = 4;
    if (bad === "duplicate") f.current.StudyConf[202]!.question = "e x ample";
    await f.run(new Map(bad === "conflict" ? [["second", 2]] : []));
    assert.equal(f.state.count, 0);
    assert.ok(!f.calls.includes("study_claimreward"));
    assert.ok(f.warnings.length);
    if (["release", "missing", "reward", "duplicate"].includes(bad)) {
      assert.equal(f.state.reservations, 0);
      assert.ok(!f.calls.includes("study_startgame"));
    }
  });

test("a question outside the game's published ID range can use an unambiguous full local text", async (t) => {
  const f = setup(t);
  f.questions[1] = { id: 502, question: "Local only。" };
  await f.run(new Map([["localonly", 1]]));
  assert.equal(f.state.count, 2);
  assert.ok(f.warnings.some((msg) => msg.includes("本地题库")));
});

test("the game's Chinese text field matches the same verified question and answer", async (t) => {
  const f = setup(t);
  Object.assign(f.current.StudyConf[201]!, { chinese: "另一种完整表述" });
  f.questions[0]!.question = "另一种完整表述";
  await f.run(new Map([["另一种完整表述", 2]]));
  assert.equal(f.state.count, 2);
});

test("quiz 284 accepts a known wording only with the complete local prompt and agreeing answer", (t) => {
  const f = setup(t);
  const question = "《咸鱼之王》中，蔡文姬是红色咸将";
  const legacy = question.replace("咸将", "武将");
  const entry = { ...f.current.StudyConf[201]!, id: 284, question };
  const official = quizTable({ ...f.current, StudyConf: mapById([entry]) });
  const lookup = (text: string, answer?: number, id = 284) =>
    resolveQuiz(
      [{ id, question: text }],
      new Map(answer === undefined ? [] : [[legacy, answer]]),
      official,
    );
  assert.deepEqual(lookup(legacy + "。", 2).options, [2]);
  assert.ok(lookup(legacy).error);
  assert.ok(lookup(legacy, 0).error);
  assert.ok(lookup(legacy, 1).error);
  assert.ok(lookup("蔡文姬是红色武将", 2).error);
  assert.ok(lookup(legacy, 2, 502).error);
  const collision = quizTable({
    ...f.current,
    StudyConf: mapById([entry, { ...entry, id: 285, question: legacy }]),
  });
  assert.ok(
    resolveQuiz(
      [{ id: 284, question: legacy }],
      new Map([[legacy, 2]]),
      collision,
    ).error,
  );
});

for (const scenario of [
  "different ID",
  "wrong text",
  "substring",
  "ambiguous local",
  "duplicate prompt",
  "conflicting alias",
]) {
  test("never guess a quiz answer for " + scenario, async (t) => {
    const f = setup(t);
    const local = new Map([
      ["second", 1],
      ["other", 1],
    ]);
    if (scenario === "different ID") f.questions[1]!.id = 501;
    if (scenario === "wrong text") f.questions[1]!.question = "Other";
    if (scenario === "substring")
      f.questions[1] = { id: 501, question: "Not second" };
    if (scenario === "ambiguous local") {
      f.questions[1] = { id: 501, question: "Other" };
      local.set("other", 0);
    }
    if (scenario === "duplicate prompt")
      f.questions[1] = { id: 501, question: "Example" };
    if (scenario === "conflicting alias") {
      Object.assign(f.current.StudyConf[202]!, { chinese: "同题中文" });
      local.set("同题中文", 2);
    }
    await f.run(local);
    assert.equal(f.state.count, 0);
    assert.ok(!f.calls.includes("study_claimreward"));
    assert.ok(f.warnings.some((w) => w.includes("停止")));
    assert.ok(f.warnings.every((w) => !w.includes("Not second")));
  });
}

test("uses the server's init order, checks each answer and reads back the same round", async (t) => {
  const f = setup(t);
  const log: string[] = [];
  const sent: number[] = [];
  const session = [
    { id: 202, state: "init" },
    { id: 201, state: "init" },
  ];
  const send: Send = async (command, payload) => {
    if (command === "study_startgame")
      return {
        role: { study: { id: 7, question: session } },
        questionList: f.questions,
      };
    if (command === "study_answer") {
      const id = Number((payload?.questionId as number[])[0]);
      sent.push(id);
      assert.deepEqual(payload?.option, [id === 201 ? 2 : 1]);
      session[sent.length - 1]!.state = "right";
      return { role: { study: { id: 7, question: session } } };
    }
    if (command === "system_getdatabundlever")
      return { dataBundleVer: "approved" };
    if (command === "role_getroleinfo")
      return {
        role: {
          study: {
            id: 7,
            beginTime: Date.now() / 1000,
            maxCorrectNum: sent.length,
          },
        },
      };
    if (command === "study_claimreward") return {};
    assert.fail(command);
  };
  await weeklyQuiz(
    send,
    new Map(),
    () => true,
    () => true,
    (s) => log.push(s),
    async () => f.current,
  );
  assert.deepEqual(sent, [202, 201]);
  assert.ok(log.some((s) => s.includes("2/10")));
});

test("a wrong or stale answer receipt halts before submitting the next question", async (t) => {
  const f = setup(t);
  const sent: string[] = [];
  const send: Send = async (command) => {
    sent.push(command);
    if (command === "role_getroleinfo")
      return {
        role: { study: { beginTime: Date.now() / 1000, maxCorrectNum: 0 } },
      };
    if (command === "study_startgame")
      return { role: { study: { id: 7 } }, questionList: f.questions };
    if (command === "study_answer")
      return {
        role: {
          study: {
            id: 7,
            question: [
              { id: 201, state: "wrong" },
              { id: 202, state: "init" },
            ],
          },
        },
      };
    assert.fail(command);
  };
  await assert.rejects(
    weeklyQuiz(
      send,
      new Map([
        ["example", 2],
        ["second", 1],
      ]),
      () => true,
      () => true,
      () => {},
    ),
    /answer not confirmed/,
  );
  assert.equal(sent.filter((c) => c === "study_answer").length, 1);
  assert.ok(!sent.includes("study_claimreward"));
});
