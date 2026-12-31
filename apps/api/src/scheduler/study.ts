import {
  dataVersion,
  ruleView,
  table,
  id,
  type Definitions,
} from "./automation/definitions.js";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { questionKey } from "../config/gameData.js";
import type { Send } from "../modules/game/actions.js";
import { shanghaiDay } from "../modules/game/reports.js";

const studyId = z.union([z.int().positive(), z.string().min(1).max(64)]);
const roundQuestions = z
  .array(
    z.object({
      id,
      state: z.enum(["init", "right", "wrong"]),
    }),
  )
  .min(1)
  .max(10)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);
const round = z.object({
  id: studyId,
  question: roundQuestions.optional(),
});
const answerReceipt = z.object({
  success: z.literal(true).optional(),
  role: z.object({ study: round.partial().optional() }).optional(),
});
const progress = z.object({
  id: z.union([studyId, z.literal(0)]).nullish(),
  beginTime: z.int().nonnegative(),
  maxCorrectNum: z.int().min(0).max(10),
});
const start = z.object({
  role: z.object({ study: round }),
  questionList: z
    .array(
      z.object({
        id: z.int().positive(),
        question: z.string().min(1).max(512),
      }),
    )
    .min(1)
    .max(10)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
});

const question = z.object({
  id,
  questionType: z.literal(1),
  question: z.string().trim().min(1).max(512),
  chinese: z.string().trim().max(512).optional(),
  optionA: z.literal(""),
  optionB: z.literal(""),
  correctOption: z.literal([1, 2]),
});
const reward = z.object({ id, actId: id, correctNum: id, periodType: id });

// Reviewed differences between the dated game table and the local bank.
// These are tied to a single question ID. An alias still needs a full local
// match and the same answer as that ID in the current game table.
const legacyWording = new Map<number, [string, string]>([
  [251, ["名字", "名宇"]],
  [277, ["对应阵营的咸将", "对应阵营的减将"]],
  [280, ["红色咸将", "红色武将"]],
  [284, ["红色咸将", "红色武将"]],
  [291, ["拔矢啖睛", "拔矢啖晴"]],
  [324, ["俱乐部boss", "俱乐部×oss"]],
  [357, ["同阵营的咸将", "同阵营的武将"]],
  [358, ["达标奖励", "达标奖动"]],
  [392, ["奖励", "奖动"]],
  [397, ["金币与挂机奖励", "金币「招募令」与挂机奖励"]],
]);

export const quizTable = ruleView(["StudyRewardConf", "StudyConf"], (rules) => {
  const rewards = table(rules.StudyRewardConf, reward, 256).filter(
    (row) => row.actId === 1,
  );
  if (
    rewards.length !== 10 ||
    rewards.some(
      (row, i) =>
        row.id !== i + 1 || row.correctNum !== i + 1 || row.periodType !== 2,
    )
  )
    throw Error("Unknown quiz thresholds");
  const questions = table(rules.StudyConf, question, 10000);
  const byId = new Map<number, { readonly texts: readonly string[]; readonly answer: 1 | 2 }>();
  const byText = new Map<string, number>();
  const aliases = new Map<string, number>();
  for (const row of questions) {
    const main = questionKey(row.question);
    const texts = new Set([main]);
    if (row.chinese) texts.add(questionKey(row.chinese));
    for (const text of texts) {
      if (!text || byText.has(text)) throw Error("Ambiguous quiz text");
      byText.set(text, row.id);
    }
    byId.set(row.id, Object.freeze({
      texts: Object.freeze([...texts]), answer: row.correctOption,
    }));
    const wording = legacyWording.get(row.id);
    if (wording && main.includes(wording[0])) {
      const alias = main.replaceAll(...wording);
      aliases.set(alias, aliases.has(alias) ? 0 : row.id);
    }
  }
  const ids = [...byId.keys()];
  // Keep the maps private. A question lookup cannot modify the answer or
  // accepted wording seen by another role using the same snapshot.
  return Object.freeze({
    lookup: (id: number) => byId.get(id),
    known: (text: string) => byText.has(text),
    alias: (text: string) => aliases.get(text),
    min: Math.min(...ids),
    max: Math.max(...ids),
  });
});

export function resolveQuiz(
  questions: ReadonlyArray<{ id: number; question: string }>,
  answers: ReadonlyMap<string, number>,
  official?: ReturnType<typeof quizTable>,
) {
  const seen = new Set<string>();
  const options: (1 | 2)[] = [];
  let localCount = 0;
  for (const q of questions) {
    const text = questionKey(q.question);
    if (!text || seen.has(text)) return { error: "题干为空或重复" };
    seen.add(text);
    const entry = official?.lookup(q.id);
    if (official && entry) {
      if (!entry.texts.includes(text)) {
        if (
          official.known(text) ||
          official.alias(text) !== q.id ||
          answers.get(text) !== entry.answer
        )
          return { error: `题号和同版题干不一致（题号 ${q.id}）` };
        localCount++;
      }
      for (const variant of entry.texts) {
        const local = answers.get(variant);
        if (local !== undefined && local !== entry.answer)
          return { error: "本地与同版答案冲突" };
      }
      options.push(entry.answer);
      continue;
    }
    // StudyConf can cover a contiguous slice of the live question pool.
    // Never cover up an internal hole or reassign another official ID.
    if (
      official &&
      (official.known(text) ||
        official.alias(text) !== undefined ||
        (q.id >= official.min && q.id <= official.max))
    )
      return { error: "同版题号与题干无法对应" };
    const local = answers.get(text);
    if (local !== 1 && local !== 2)
      return { error: local === 0 ? "本地题库答案冲突" : "题库未收录完整题干" };
    localCount++;
    options.push(local);
  }
  return { options, localCount };
}

export async function weeklyQuiz(
  send: Send,
  answers: ReadonlyMap<string, number>,
  active: () => boolean,
  reserve: () => boolean,
  log: (text: string, level?: "warn") => void,
  gameTable?: Definitions,
) {
  if (!answers.size && !gameTable) {
    log("每周答题缺少题库，已跳过", "warn");
    return;
  }
  const day = shanghaiDay();
  const today = Date.parse(day);
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * 86400000;
  const read = async () =>
    z
      .object({ role: z.object({ study: progress }) })
      .parse(await send("role_getroleinfo")).role.study;
  const previous = await read();
  const thisWeek = (time: number) =>
    time <= Math.floor(Date.now() / 1000) &&
    Date.parse(shanghaiDay(time * 1000)) >= monday;
  if (previous.maxCorrectNum >= 10 && thisWeek(previous.beginTime)) return;
  const enabled = () => day === shanghaiDay() && active();
  let official: ReturnType<typeof quizTable> | undefined;
  if (gameTable) {
    const version = dataVersion.safeParse(
      await send("system_getdatabundlever"),
    ).data;
    if (version)
      try {
        const config = await gameTable(version.dataBundleVer);
        if (config.COMMIT_ID === version.dataBundleVer)
          official = quizTable(config);
      } catch {
        /* Unknown releases cannot be combined with local answers. */
      }
    if (!official) {
      log("当前版本的答题或奖励配置不可核实，已跳过", "warn");
      return;
    }
  }
  if (!enabled() || !reserve()) return;
  const { role, questionList } = start.parse(await send("study_startgame"));
  const ordered = role.study.question;
  let questions = questionList;
  if (ordered) {
    const byId = new Map(questionList.map((q) => [q.id, q]));
    if (
      ordered.length !== questionList.length ||
      ordered.some((q) => q.state !== "init" || !byId.has(q.id))
    ) {
      log("题目顺序或答题状态无法核对，已停止本次答题", "warn");
      return;
    }
    questions = ordered.map((q) => byId.get(q.id)!);
  }
  const matched = resolveQuiz(questions, answers, official);
  if (!matched.options) {
    log(matched.error + "，已停止本次答题，未提交答案", "warn");
    return;
  }
  const { options, localCount } = matched;
  log(
    `已核对 ${options.length} 题，同版题表 ${options.length - localCount} 题，本地题库 ${localCount} 题`,
  );
  for (const [index, q] of questions.entries()) {
    if (!enabled()) return;
    const receipt = answerReceipt.parse(
      await send("study_answer", {
        id: role.study.id,
        questionId: [q.id],
        option: [options[index]],
      }),
    ).role?.study;
    if (
      (receipt?.id !== undefined && receipt.id !== role.study.id) ||
      (receipt?.question &&
        (receipt.question.length !== questions.length ||
          receipt.question.some(
            (row, i) =>
              row.id !== questions[i]!.id ||
              row.state !== (i <= index ? "right" : "init"),
          )))
    ) {
      log("第 " + (index + 1) + " 题未核实答对，已停止后续提交", "warn");
      throw new Error("Study answer not confirmed");
    }
    if (index + 1 < questions.length) await delay(350);
  }
  const current = await read();
  if (
    !thisWeek(current.beginTime) ||
    (current.id !== undefined && current.id !== role.study.id) ||
    current.maxCorrectNum < questions.length
  )
    throw new Error("Study progress unconfirmed");
  log("每周答题回读确认，本周最高 " + current.maxCorrectNum + "/10");
  const prior = thisWeek(previous.beginTime) ? previous.maxCorrectNum : 0;
  for (
    let rewardId = prior + 1;
    rewardId <= Math.min(10, current.maxCorrectNum);
    rewardId++
  ) {
    if (!enabled()) return;
    await send("study_claimreward", { rewardId });
  }
}
