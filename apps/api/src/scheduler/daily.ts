import { automationDefinitions, type Definitions } from "./automation/definitions.js";
import { z } from "zod";
import { claimCodex, collectJar, JarDenied } from "./automation/freeClaims.js";
import { signIn, state } from "./dailyState.js";
import { attempted, reserveOnce } from "./automation/reservation.js";
import { AutomationKeySchema, type RoleSettingValues } from "@xyzw/contracts";
import { formation } from "../modules/game/formation.js";
import { fillMonthly, monthlyPeriod } from "../modules/game/monthly.js";
import { freeArenaRemaining, InvalidArenaArea, type PaceWait } from "../modules/game/battles.js";
import { ChestDenied, openDailyChests } from "./dailyChests.js";
import type { Db } from "../db/client.js";
import { gameDate, runScheduledResource, type Send } from "../modules/game/actions.js";
import { dream, jar } from "../modules/game/helpers.js";
import { shanghaiDay } from "../modules/game/reports.js";
import {
  buyDreamItems, dreamRequested, dreamOptions, openDreamSession,
  weirdTower, weirdTowerSteps, claimTowerPass, type TowerStep, type TowerStepRunner,
} from "./dungeon.js";
import { signup } from "./signup.js";
import { mergeBox } from "./mergeBox.js";
import { fallbackBuy, shopClub, shopKeys, type ReadOptions } from "./shops.js";
import {
  runDailyArena, runFishPointExchange, runFreeFishing, runFreeGacha, runLegacy,
  runMatch, runProgress, towerClub,
} from "./progress.js";
import { genieKeys, runGenie } from "./genie.js";
import { runSkin } from "./skin.js";
import { runStay, stayKeys } from "./stay.js";
import { GameFailure, unavailableReward } from "./gameFailure.js";
import { readAssets } from "../modules/game/resources.js";
import { recordDailyOutcome } from "../modules/task-control/dailyStatus.js";
import { claimAchievements } from "./achievements.js";
import { claimDailyTaskRewards, hasDailyProgressSwitch, isDailyProgressKey } from "./dailyRewards.js";
import { weeklyQuiz } from "./study.js";

const counter = z.int().nonnegative();
const purchaseConfig = z.object({
  purchaseCnt: counter,
  purchaseItemList: z
    .array(
      z.object({
        itemId: z.int().positive(),
        discount: z.int().min(1).max(10),
      }),
    )
    .max(100),
});
type Switch = {
  [K in keyof RoleSettingValues]: RoleSettingValues[K] extends boolean
    ? K
    : never;
}[keyof RoleSettingValues];
type Log = (message: string, level?: "warn") => void;

export async function daily(
  db: Db,
  id: string,
  settings: () => RoleSettingValues,
  send: Send,
  log: Log,
  answers: ReadonlyMap<string, number> = new Map(),
  definitions: Definitions = automationDefinitions(),
  options: ReadOptions = () => ({}),
  wait?: PaceWait,
) {
  const initial = await send("role_getroleinfo");
  const data = z.object({ role: state.optional() }).parse(initial ?? {}).role;
  const day = gameDate(),
    daily = data?.dailyTask;
  const current =
    daily && shanghaiDay(daily.dailyTime * 1000) === shanghaiDay()
      ? daily
      : undefined;
  const stats = data?.statistics,
    times = data?.statisticsTime;
  const available = (stamp: number | undefined) =>
    !!current && (stamp ?? 0) < current.dailyTime;
  const supported = new Set<string>([
    ...AutomationKeySchema.options,
    "daily.loginOnce",
    "dungeon.dailyBossFridayNoon",
    "daily.jarSaveMode",
    "daily.blackMarketFridayNoon",
    "daily.blackMarketFallbackBuy",
    ...shopKeys,
    ...genieKeys,
    "event.apexEnable",
    "event.apexAutoBet",
    "event.apexAutoCheer",
    "event.skinUseItems",
    "club.campAutoChallenge",
    "club.campClaimTasks",
    ...dreamOptions,
    ...Object.keys(weirdTowerSteps),
  ]);
  function remaining(condition: number, target: number) {
    if (!current) return 0;
    const value = current.complete[condition] ?? 0;
    return value === -1 ? 0 : Math.max(0, target - value);
  }
  function reserve(
    key: Switch | "event.reserveMatchGold.reward" | "dungeon.dreamSelectHero",
  ) {
    if (gameDate() !== day) throw new Error("Task day changed");
    // A failed reply cannot prove that the game did not apply the action.
    const claimed = reserveOnce(db, id, key, day);
    if (!claimed) log("当日已尝试，跳过 " + key);
    return claimed;
  }
  let partialFailure: string | undefined, dailyProgressed = false;
  const SKIPPED = Symbol("skipped");
  const ALREADY = Symbol("already");
  async function run(
    key: Switch,
    work: (v: RoleSettingValues) => Promise<unknown>,
    when = true,
    once = true,
  ) {
    supported.add(key);
    const v = settings();
    if (!v[key]) return;
    if (!when) {
      if (current)
        recordDailyOutcome(
          db,
          id,
          day.replaceAll("/", "-"),
          key,
          "skipped",
          "未满足执行条件或已达设定目标",
        );
      log("未满足执行条件或已达目标，跳过 " + key);
      return;
    }
    if (gameDate() !== day) throw new Error("Task day changed");
    if (once && !reserve(key)) return;
    try {
      const result = await work(v);
      if (result !== ALREADY && result !== SKIPPED && isDailyProgressKey(key))
        dailyProgressed = true;
      if (current && result !== ALREADY)
        recordDailyOutcome(
          db,
          id,
          day.replaceAll("/", "-"),
          key,
          result === SKIPPED ? "skipped" : "pending",
          result === SKIPPED
            ? "未满足执行条件或已达设定目标"
            : "等待官方进度确认",
        );
    } catch (error) {
      if (unavailableReward(key, error)) {
        log(key + " 已跳过 · " + error.message, "warn");
        return;
      }
      const isolated = error instanceof ChestDenied || error instanceof JarDenied ||
        (key === "daily.arena" && error instanceof InvalidArenaArea);
      if (current)
        recordDailyOutcome(
          db,
          id,
          day.replaceAll("/", "-"),
          key,
          "failed",
          isolated
            ? error.message
            : "本次执行失败，请刷新官方进度",
        );
      if (isolated) {
        log(key + " · " + error.message + "，继续其余任务", "warn");
        partialFailure = "本轮部分失败 · " + error.message;
        return;
      }
      log(key + " 执行中断，请核对本轮结果", "warn");
      throw error;
    }
  }
  const v = settings();
  for (const key of ["club.saltWarSignup", "club.peachSignup"] as const) {
    await run(
      key,
      () => signup(send, key, settings, () => reserve(key)),
      !!current,
      false,
    );
  }
  if (
    !current &&
    Object.keys(v).some(
      (k) => k.startsWith("daily.") && v[k as keyof RoleSettingValues] === true,
    )
  )
    log("缺少当日进度，跳过依赖进度的任务", "warn");
  const chestBox = {
    wood: [2001, "wooden-chest"],
    bronze: [2002, "bronze-chest"],
    gold: [2003, "golden-chest"],
    platinum: [2004, "platinum-chest"],
    diamond: [2005, "diamond-chest"],
  } as const;
  const chestCount = (() => {
    try {
      return (
        readAssets(initial)[chestBox[v["daily.openBoxType"]][1]] ?? undefined
      );
    } catch {
      return undefined;
    }
  })();
  const boxTarget = remaining(7, 3);
  const boxCount =
    chestCount === undefined ? boxTarget : Math.min(boxTarget, chestCount);
  await run(
    "daily.openBoxes3",
    async (s) => {
      if (attempted(db, id, "daily.openBoxes3", day)) {
        log("当日已尝试，跳过 daily.openBoxes3");
        return ALREADY;
      }
      const result = await openDailyChests(
        send,
        settings,
        s["daily.openBoxType"],
        chestBox[s["daily.openBoxType"]][0],
        boxCount,
        day,
        () => reserve("daily.openBoxes3"),
        options,
        log,
        wait,
      );
      return result === "skipped"
        ? SKIPPED
        : result === "attempted"
          ? ALREADY
          : undefined;
    },
    boxCount > 0,
    false,
  );
  await run(
    "daily.recruitEnable",
    async (s) => {
      let count = remaining(4, Number(s["daily.recruitTimes"]));
      if (count > 0 && stats && available(stats["recruit:one:free"])) {
        await send("hero_recruit", {
          recruitType: 3,
          recruitNumber: 1,
          byClub: false,
        });
        count--;
      }
      if (count)
        await runScheduledResource(
          (cmd, payload) => {
            const latest = settings();
            if (
              gameDate() !== day ||
              !latest["daily.recruitEnable"] ||
              latest["daily.recruitTimes"] !== s["daily.recruitTimes"]
            )
              throw new Error("Recruit plan changed");
            return send(cmd, payload);
          },
          { actionId: "recruit", count },
          wait,
        );
    },
    remaining(4, Number(v["daily.recruitTimes"])) > 0,
  );
  const arenaFree = freeArenaRemaining(initial);
  await run(
    "daily.arena",
    async (s) => {
      if (attempted(db, id, "daily.arena", day)) return ALREADY;
      const res = await runDailyArena(
        send,
        settings,
        s["daily.arenaFormation"],
        day,
        log,
        wait,
        () => reserve("daily.arena"),
        initial,
      );
      return res === "skipped" ? SKIPPED : res === "attempted" ? ALREADY : undefined;
    },
    !!current &&
      monthlyPeriod().arenaOpen &&
      (arenaFree !== null ? arenaFree > 0 : remaining(13, 1) > 0),
    false,
  );
  await run(
    "living.normalFish",
    async () => {
      if (attempted(db, id, "living.normalFish", day)) return ALREADY;
      const res = await runFreeFishing(
        send,
        settings,
        day,
        () => reserve("living.normalFish"),
        log,
        wait,
        initial,
      );
      return res === "skipped" ? SKIPPED : res === "attempted" ? ALREADY : undefined;
    },
    !!current && !v["living.normalFishMonthly"],
    false,
  );
  await run(
    "living.normalFishMonthly",
    async () => {
      const result = await fillMonthly(
        send,
        { actionId: "monthly.fill", fish: 320, arena: 0 },
        {
          enabled: () => settings()["living.normalFishMonthly"],
          reserve: () => reserve("living.normalFishMonthly"),
        },
        wait,
      );
      log(
        "月度钓鱼已确认 " +
          result.completed.fish +
          " 次，进度 " +
          result.progress.fish +
          "/320",
      );
      if (result.stoppedReason)
        log("月度钓鱼停止 " + result.stoppedReason, "warn");
    },
    !!current,
    false,
  );
  await run(
    "daily.shareOnce",
    () => send("system_mysharecallback", { type: 3, isSkipShareCard: true }),
    remaining(2, 1) > 0,
  );
  await run(
    "daily.friendGold",
    () => send("friend_batch", { friendId: 0 }),
    remaining(3, 3) > 0,
  );
  await run(
    "living.refillJarClock",
    () =>
      jar(
        send,
        true,
        () =>
          settings()["living.refillJarClock"] &&
          reserve("living.refillJarClock"),
      ),
    !!current,
    false,
  );
  await run(
    "daily.collectAnyJar",
    async () => {
      if (attempted(db, id, "daily.collectAnyJar", day)) return ALREADY;
      const done = await collectJar({ send, settings, day, log,
        reserve: () => reserve("daily.collectAnyJar") });
      return done ? undefined : SKIPPED;
    },
    remaining(14, 1) > 0 && !v["daily.jarSaveMode"], false,
  );
  const seconds = {
    "3h5m": 11100,
    "4h5m": 14700,
    "6h5m": 21900,
    "8h5m": 29100,
    "12h": 43200,
  }[v["daily.hangupDuration"]];
  const ready =
    data?.hangUp?.lastTime !== undefined &&
    Date.now() / 1000 - data.hangUp.lastTime >= seconds;
  await run(
    "daily.claimHangup",
    () => send("system_claimhangupreward"),
    ready && (!v["daily.claimHangup5"] || remaining(5, 5) === 0),
    false,
  );
  for (const key of ["daily.claimHangup5", "daily.goldTouch"] as const) {
    const hang = key === "daily.claimHangup5";
    await run(
      key,
      () =>
        runProgress(
          send,
          settings,
          key,
          current!.dailyTime,
          () => reserve(key),
          wait,
        ),
      remaining(hang ? 5 : 6, hang ? 5 : 3) > 0,
      false,
    );
  }
  for (const key of ["daily.claimGongfa", "daily.gongfaRaiseCap"] as const) {
    await run(
      key,
      async () => {
        try {
          await runLegacy(send, settings, key, () => reserve(key));
        } catch (error) {
          if (error instanceof GameFailure && error.rejected) {
            log("跳过 " + key + "：" + error.message, "warn");
            return SKIPPED;
          }
          throw error;
        }
      },
      !!current,
      false,
    );
  }
  if (current) await shopClub(send, settings, current.dailyTime, reserve);
  for (const key of stayKeys)
    await run(
      key,
      () =>
        runStay(send, settings, current!.dailyTime, key, () => reserve(key)),
      !!current,
      false,
    );
  const sign = signIn.safeParse(initial);
  if (v["daily.loginReward"] && !sign.success)
    log(
      "daily.loginReward 签到记录 signInReward 缺失或格式异常，已跳过",
      "warn",
    );
  await run(
    "daily.loginReward",
    () => send("system_signinreward"),
    !!current &&
      sign.success &&
      Object.values(sign.data.role.signInReward).some((stamp) => stamp < 0),
  );
  await run("daily.dailyDeal", () =>
    send("discount_claimreward", { discountId: 1 }),
  );
  await run(
    "daily.welfareCard",
    async () => {
      for (const cardId of [1, 4003]) {
        const card = data?.cardTime?.[cardId];
        if ((cardId === 1 || card) && available(card?.lastClaimTime))
          await send("card_claimreward", { cardId });
      }
    },
    !!current,
  );
  await run(
    "other.claimMail",
    () => send("mail_claimallattachment", { category: 0 }),
    true,
    false,
  );
  await run("treasure.claimWelfare", async () => {
    await send("collection_goodslist");
    await send("collection_claimfreereward");
  });
  await run("other.claimCodex", async () => {
    if (attempted(db, id, "other.claimCodex", day)) return ALREADY;
    await claimCodex({ send, settings, day, log,
      reserve: () => reserve("other.claimCodex") }, definitions);
  }, true, false);
  await run(
    "club.sign",
    () => send("legion_signin"),
    !times || available(times["legion:sign:in"]),
  );
  const bossCount = available(times?.["legion:boss"])
    ? 0
    : (stats?.["legion:boss"] ?? 0);
  await run(
    "club.bossEnable",
    (s) =>
      formation(send, s["club.bossFormation"], async () => {
        for (
          let n = bossCount;
          n < Number(s["club.bossTimes"]) && settings()["club.bossEnable"];
          n++
        )
          await send("fight_startlegionboss");
      }),
    !!stats && !!times && !!current && Number(v["club.bossTimes"]) > bossCount,
  );
  const now = new Date(Date.now() + 28800000),
    weekday = now.getUTCDay();
  await run(
    "daily.blackMarket",
    async () => {
      const plan = purchaseConfig.parse(await send("store_getpurchase"));
      const next = settings();
      if (
        !next["daily.blackMarket"] ||
        (next["daily.blackMarketFridayNoon"] &&
          weekday === 5 &&
          now.getUTCHours() < 12)
      )
        return SKIPPED;
      if (!plan.purchaseCnt || !plan.purchaseItemList.length) {
        if (!next["daily.blackMarketFallbackBuy"]) {
          log("游戏内黑市采购清单为空，跳过采购", "warn");
          return SKIPPED;
        }
        if (
          !(await fallbackBuy(
            send,
            settings,
            () => reserve("daily.blackMarket"),
            log,
            current!.dailyTime,
            options,
          ))
        )
          return SKIPPED;
      } else {
        if (!reserve("daily.blackMarket")) return ALREADY;
        await send("store_purchase");
      }
      const after = z
        .object({ role: state })
        .parse(await send("role_getroleinfo")).role.dailyTask;
      if (
        !after ||
        after.dailyTime !== current?.dailyTime ||
        !after.complete[12]
      )
        throw new Error("Black market purchase not confirmed");
    },
    remaining(12, 1) > 0 &&
      !(
        weekday === 5 &&
        v["daily.blackMarketFridayNoon"] &&
        now.getUTCHours() < 12
      ),
    false,
  );
  const bossId = [9904, 9905, 9901, 9902, 9903, 9904, 9905][weekday];
  await run(
    "dungeon.dailyBossTrial",
    (s) =>
      formation(send, s["club.bossFormation"], async () => {
        for (let n = 0; n < 3 && settings()["dungeon.dailyBossTrial"]; n++)
          await send("fight_startboss", { bossId });
      }),
    !!current &&
      !(
        weekday === 5 &&
        v["dungeon.dailyBossFridayNoon"] &&
        now.getUTCHours() < 12
      ),
  );
  await run("dungeon.climbTower", (s) =>
    formation(send, s["dungeon.climbTowerFormation"], () =>
      send("fight_starttower"),
    ),
  );
  await run(
    "dungeon.weirdTowerEnable",
    async () => {
      const selected = new Map<
        TowerStep,
        { confirmed: number; detail?: string }
      >();
      const initial = settings();
      for (const key of Object.keys(weirdTowerSteps) as TowerStep[]) {
        if (initial[key]) selected.set(key, { confirmed: 0 });
      }
      let failed: TowerStep | undefined;
      const step: TowerStepRunner = async (key, work) => {
        const receipt = selected.get(key);
        if (!receipt) return;
        const latest = settings();
        if (
          !latest["dungeon.weirdTowerEnable"] ||
          !latest[key] ||
          gameDate() !== day
        ) {
          receipt.detail = "设置或日期已变化";
          return;
        }
        try {
          const detail = await work(() => receipt.confirmed++);
          receipt.detail =
            detail ?? (receipt.confirmed ? undefined : "未满足执行条件");
        } catch (error) {
          failed ??= key;
          throw error;
        }
      };
      try {
        await weirdTower(send, settings, formation, step, { wait });
        await step("dungeon.weirdTowerPass", async (confirm) =>
          current
            ? claimTowerPass(
                send,
                settings,
                () => reserve("dungeon.weirdTowerPass"),
                confirm,
              )
            : "缺少当日角色进度",
        );
        await step("dungeon.weirdTowerClubReward", async (confirm) =>
          current
            ? towerClub(
                send,
                settings,
                () => reserve("dungeon.weirdTowerClubReward"),
                confirm,
              )
            : "缺少当日角色进度",
        );
        await mergeBox(send, settings, step);
      } finally {
        for (const [key, receipt] of selected) {
          const prefix = "怪异塔 · " + weirdTowerSteps[key] + "：";
          const confirmed = receipt.confirmed
            ? "已回读确认 " + receipt.confirmed + " 次；"
            : "";
          if (key === failed) {
            log(
              prefix + confirmed + "本次操作结果未确认，已停止后续写入",
              "warn",
            );
          } else {
            const detail =
              receipt.detail ??
              (receipt.confirmed
                ? "本项已结束"
                : failed
                  ? "前序操作中止，本项未执行"
                  : "未满足执行条件，本项未执行");
            log(prefix + confirmed + detail);
          }
        }
      }
    },
    true,
    false,
  );
  supported.add("dungeon.dreamAutoClear");
  supported.add("dungeon.dreamEnable");
  const shop = [...dreamOptions].some((key) => v[key]);
  if (dreamRequested(v) && (current || shop)) {
    const dreamSend = await openDreamSession(
      send, initial, settings, () => reserve("dungeon.dreamSelectHero"), log,
    );
    if (!dreamSend) {
      log("未核实本期梦境已开启，跳过挑战和商人购买");
    } else {
      await run(
        "dungeon.dreamAutoClear",
        async () => {
          let started = false;
          await dream(dreamSend, undefined, () => {
            const next = settings();
            if (
              !next["dungeon.dreamEnable"] ||
              !next["dungeon.dreamAutoClear"] ||
              day !== gameDate()
            )
              return false;
            if (!started) started = reserve("dungeon.dreamAutoClear");
            return started;
          });
        },
        !!current && (data?.levelId ?? 0) >= 4000,
        false,
      );
      if (shop)
        await run(
          "dungeon.dreamEnable",
          () =>
            buyDreamItems(dreamSend, settings, () =>
              reserve("dungeon.dreamEnable"),
            ),
          true,
          false,
        );
    }
  }
  await run(
    "dungeon.lampSweepFree",
    async () => {
      for (let genieId = 1; genieId <= 4; genieId++)
        if (available(times?.["genie:daily:free:" + genieId]))
          await send("genie_sweep", { genieId, sweepCnt: 1 });
    },
    !!current && !!times,
  );
  await run(
    "dungeon.lampClaimCarpet",
    async () => {
      const already = available(times?.["genie:sweep:buy"])
        ? 0
        : (stats?.["genie:sweep:buy"] ?? 0);
      for (let i = already; i < 3; i++) await send("genie_buysweep");
    },
    !!current && !!stats && !!times,
  );
  if (current)
    await runGenie(send, settings, current.dailyTime, reserve, options);
  await run(
    "event.skinEnable",
    () => runSkin(send, settings, () => reserve("event.skinEnable"), definitions, log),
    !!current,
    false,
  );
  await run(
    "event.reserveMatchGold",
    () => runMatch(send, settings, current!.dailyTime, reserve, log),
    !!current,
    false,
  );
  await run(
    "event.gachaWorkshop",
    async () =>
      (await runFreeGacha(
        send,
        settings,
        current!.dailyTime,
        weekday,
        () => reserve("event.gachaWorkshop"),
        log,
        definitions,
      )) === "skipped"
        ? SKIPPED
        : undefined,
    !!stats && available(stats["gacha:free"]) && available(times?.["gacha:free"]),
    false,
  );
  await run(
    "living.fishPointExchange",
    async () => {
      const res = await runFishPointExchange(
        send,
        settings,
        () => reserve("living.fishPointExchange"),
        log,
      );
      return res === "skipped" ? SKIPPED : res === "attempted" ? ALREADY : undefined;
    },
    true,
    false,
  );
  await run(
    "living.weeklyQuiz",
    () => {
      const fromGame = options()["living.quizFromGameTable"];
      return weeklyQuiz(
        send,
        answers,
        () =>
          settings()["living.weeklyQuiz"] &&
          options()["living.quizFromGameTable"] === fromGame,
        () => reserve("living.weeklyQuiz"),
        log,
        fromGame ? definitions : undefined,
      );
    },
    !!current,
    false,
  );
  await run(
    "other.claimAchievements",
    () =>
      claimAchievements(
        send,
        initial,
        () => settings()["other.claimAchievements"] && gameDate() === day,
        () => reserve("other.claimAchievements"),
        log,
      ),
    true,
    false,
  );
  if (current && gameDate() === day && hasDailyProgressSwitch(settings()))
    await claimDailyTaskRewards({
      db, roleId: id, day, stamp: current.dailyTime, initialRaw: initial,
      hasDailyProgressWrite: dailyProgressed,
      active: () => hasDailyProgressSwitch(settings()),
      send, definitions, log, wait,
    });
  const skipped = Object.entries(settings()).filter(
    ([key, value]) =>
      value === true && !key.startsWith("login.") && !supported.has(key),
  );
  if (skipped.length)
    log("尚未接入，已跳过 " + skipped.map(([name]) => name).join("、"), "warn");
  return partialFailure;
}
