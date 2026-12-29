import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  automationReadNames,
  commands,
  type CommandName,
} from "@xyzw/protocol";
import {
  type AutomationGrant,
  type AutomationModule,
  type AutomationOptions,
  type AutomationKey,
  type RoleSettingValues,
  UpdateAutomationApprovalSchema,
} from "@xyzw/contracts";
import { openDatabase } from "../db/client.js";
import { users } from "../db/schema/auth.js";
import { roles } from "../db/schema/roles.js";
import { iso } from "../plugins/auth.js";
import type { Send } from "../modules/game/actions.js";
import { writeSettings } from "../modules/roles/settings.js";
import {
  readAutomation,
  saveAutomation,
} from "../modules/roles/automationApproval.js";
import {
  previewAutomation,
  runAutomation,
} from "../scheduler/automation/runner.js";
import type { Rules } from "../scheduler/automation/definitions.js";

export const reward = (itemId: number, value: number) => ({
  type: 3,
  itemId,
  value,
});
export const mapById = <T extends { id: number }>(rows: T[]) =>
  Object.fromEntries(rows.map((row) => [row.id, row]));
export function sampleRules(): Rules {
  return {
    COMMIT_ID: "da6870e190",
    ConstantConf: {
      recruitTicketId: 1001,
      monthMatchBetCoin: reward(1025, 20),
      betLimit: [{ type: 1, value: 1001 }],
      legionWarWarmTime: 300,
    },
    ClubWarConstantConf: {
      peopleNum: 15,
      powerNum: 50000000,
      signUpNum: 30,
      talentStartTime: 1787846400,
      talentResetDay: 28,
      talentItemId: 41003,
      chestItemId: 41004,
    },
    ClubWarScheduleConf: mapById([
      { id: 4, startDate: "2026/11/20", endDate: "2026/12/17" },
      { id: 5, startDate: "2026/12/18", endDate: "2027/01/14" },
    ]),
    ClubWarChestConf: mapById([{ id: 1, drawCost: reward(41004, 10) }]),
    ClubWarTalentConf: mapById(
      [1, 2, 3].map((id) => ({
        id,
        level: id,
        exp: 1000,
        talentReward: [reward(41010, 2)],
      })),
    ),
    ApexSeasonConf: mapById([
      { id: 1, season: 1, startDate: "2026/06/15", endDate: "2027/06/10" },
    ]),
    ApexTaskConf: mapById(
      [1, 2, 4].map((completeValue, i) => ({
        id: i + 1,
        ApexTaskType: 1,
        ResetTimeType: 2,
        completeValue,
      })),
    ),
    ApexScheduleConf: mapById([
      {
        id: 202,
        season: 1,
        round: 8,
        ApexStage: 4,
        serverDate: "2026/12/14",
        endTime: 71100,
      },
      {
        id: 206,
        season: 1,
        round: 8,
        ApexStage: 8,
        serverDate: "2026/12/21",
        endTime: 71100,
      },
      {
        id: 208,
        season: 1,
        round: 8,
        ApexStage: 10,
        serverDate: "2026/12/22",
        endDate: "2027/01/10",
        endTime: 81900,
      },
    ]),
    ApexShopConf: mapById(
      [
        [15001, 1000, 20, 25],
        [15002, 20, 20, 75],
        [30003, 1, 1500, 1],
      ].map(([item, n, cost, limitNum], i) => ({
        id: i + 1,
        buyReward: [reward(item!, n!)],
        buyPrice: [reward(16002, cost!)],
        ResetTimeType: 3,
        limitNum,
      })),
    ),
    GachaConstant: { gachaFreeDay: [2, 4, 6], gachaFreeNum: 1 },
    GachaAccumRewardConf: mapById(
      [1, 2, 3].map((id) => ({ id, num: id * 10 })),
    ),
    StudyClothesConf: mapById([
      {
        id: 10150,
        open: 1,
        studyClothesType: 0,
        studyActId: 1,
        totRightNum: 0,
      },
      {
        id: 10250,
        open: 1,
        studyClothesType: 1,
        studyActId: 1,
        totRightNum: 10,
      },
      {
        id: 10950,
        open: 1,
        studyClothesType: 2,
        studyActId: 1,
        totRightNum: 30,
      },
      {
        id: 12001,
        open: 1,
        studyClothesType: 3,
        studyActId: 2,
        totRightNum: 3,
      },
    ]),
    StudyActConf: mapById([
      { id: 1, actType: 1, startTime: 1661097600, endTime: 1835625600 },
      { id: 2, actType: 2, startTime: 1661097600, endTime: 1689696000 },
    ]),
    RollUpPackConf: mapById([
      {
        id: 17,
        packSet: 6,
        moduleType: 10055,
        paymentType: 0,
        price: 0,
        limit: 1,
        buyOrder: 0,
        merchandise: [reward(1022, 100)],
        condition: [
          { type: 2, value: 4001 },
          { type: 11, value: 3 },
        ],
      },
    ]),
    TenDayConstantConf: { TenDayDuration: 10 },
    QuenchCarnivalConstant: { levelUpItemID: 38000 },
    QuenchCarnivalLevelConf: mapById(
      [1, 2, 3].map((id) => ({ id, cost: 2400, stage: id * 2400 })),
    ),
    LegionScheduleConf: mapById(
      [
        "2026/08/30",
        "2026/09/27",
        "2026/10/25",
        "2026/11/29",
        "2026/12/27",
        "2027/01/24",
      ].map((serverDate, i) => ({
        id: i + 1,
        serverDate,
        season: i + 1,
        legionWarType: 2,
      })),
    ),
    SeasonLegionScheduleConf: mapById([
      { id: 13, seasonLegionWarType: 39, serverDate: "2026/10/25" },
    ]),
  };
}
export function sampleRole() {
  const now = Math.floor(Date.now() / 1000);
  return {
    roleId: 7001,
    legionId: 401,
    levelId: 5001,
    lord: { level: 5001 },
    createAt: Date.parse("2025-01-01T00:00:00Z"),
    dailyTask: { dailyTime: now, complete: {} as Record<string, number> },
    diamond: 100000,
    items: {
      1001: 0,
      41003: 2400,
      41004: 30,
      16002: 5000,
      38000: 5200,
      1025: 2,
    } as Record<string, number>,
    statistics: {} as Record<string, number>,
    statisticsTime: {} as Record<string, number>,
    study: {
      unlockedSkin: {} as Record<string, number>,
      totRightNum: 10,
      totCplTaskNum: 30,
      actTotCplTaskMap: { 2: 3 },
    },
  };
}
export function automationFixture(
  t: TestContext,
  at = "2026-12-15T12:00:00+08:00",
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at) });
  const db = openDatabase(":memory:");
  t.after(() => db.$client.close());
  const userId = randomUUID();
  db.insert(users)
    .values({
      id: userId,
      username: "tester",
      usernameKey: "tester",
      passwordHash: randomUUID(),
      email: "test@example.org",
      createdAt: iso(),
    })
    .run();
  const role = db
    .insert(roles)
    .values({
      id: randomUUID(),
      userId,
      name: "A",
      server: "1",
      gameRoleId: "7001",
      encrypted: randomUUID(),
      createdAt: iso(),
    })
    .returning()
    .get();
  const actor = sampleRole();
  const rules = sampleRules();
  const actions: { command: CommandName; payload: Record<string, unknown> }[] =
    [];
  const reads: CommandName[] = [],
    logs: string[] = [];
  const handlers: Partial<
    Record<CommandName, (payload: Record<string, unknown>) => unknown>
  > = {
    role_getroleinfo: () => ({ role: actor }),
    system_getdatabundlever: () => ({ dataBundleVer: rules.COMMIT_ID }),
    role_getfirstmonthdate: () => ({ firstMonthDate: "2026/08/30" }),
  };
  const send: Send = async (command, payload = {}) => {
    commands[command].payload.parse(payload);
    if (
      command === "presetteam_getinfo" ||
      command === "club_gettargetteam" ||
      command === "apex_getguesslist" ||
      automationReadNames.some((name) => name === command)
    )
      reads.push(command);
    else actions.push({ command, payload });
    const callback = handlers[command];
    assert.ok(callback, "Unexpected " + command);
    return structuredClone((await callback(payload)) ?? {});
  };
  const settings = (values: Partial<RoleSettingValues>) =>
    writeSettings(db, role, { values });
  const approve = (
    grants: AutomationGrant[],
    options: AutomationOptions = {},
  ) => {
    const { approval } = readAutomation(db, role);
    return saveAutomation(
      db,
      role,
      UpdateAutomationApprovalSchema.parse({
        expectedUpdatedAt: approval.updatedAt,
        expectedSettingsUpdatedAt: approval.settingsUpdatedAt,
        expectedGameRoleId: approval.gameRoleId,
        grants,
        options,
      }),
    );
  };
  const preview = (...keys: AutomationKey[]) =>
    previewAutomation(db, role, send, async () => rules, { keys });
  const run = (module: AutomationModule = "daily-tasks") =>
    runAutomation(
      db,
      role,
      module,
      send,
      async () => rules,
      (s) => logs.push(s),
    );
  return {
    db,
    role,
    actor,
    rules,
    settings,
    approve,
    handlers,
    preview,
    run,
    actions,
    reads,
    logs,
    send,
  };
}
