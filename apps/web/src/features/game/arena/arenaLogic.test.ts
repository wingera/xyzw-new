import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { arenaHistoryDigest } from "./api";
import {
  ArenaOverviewSchema,
  ArenaPreferencesSchema,
  ArenaRecordsResponseSchema,
  ArenaSmartBattleOptionsSchema,
  type ArenaRankItem,
  type ArenaRecordItem,
} from "@xyzw/contracts";
import {
  buildArenaBattleRunResultView,
  buildArenaRecordOpponentRateViews,
  buildArenaRecordWinRateSummary,
  buildArenaTargetListView,
  buildManualLineupLookup,
  computeTodayArenaScoreDelta,
  formatArenaPower,
  isShanghaiArenaOpen,
  resolveCorrectedRecordLineupType,
  sortArenaTargetsByWinRatePreference,
} from "@/features/game/arena/arenaLogic";

const ROLE_UUID = "11111111-1111-4111-8111-111111111111";

function makeRecord(overrides: Partial<ArenaRecordItem>): ArenaRecordItem {
  return {
    id: overrides.id ?? "rec-1",
    roleId: ROLE_UUID,
    foughtAt: overrides.foughtAt ?? "2026-12-23T04:00:00.000Z", // 12:00 Shanghai
    direction: overrides.direction ?? "attack",
    opponentRoleId: overrides.opponentRoleId ?? "2001",
    opponentName: overrides.opponentName ?? "对手A",
    opponentAvatarUrl: overrides.opponentAvatarUrl ?? null,
    detectedLineupType: overrides.detectedLineupType ?? "吴",
    isWin: overrides.isWin ?? true,
    scoreDelta: overrides.scoreDelta ?? 12,
    source: overrides.source ?? "game",
  };
}

test("only same-role history can suppress a redundant arena records download", async () => {
  const rows = [makeRecord({}), makeRecord({ id: "rec-2", scoreDelta: 0 })];
  const digest = await arenaHistoryDigest(ROLE_UUID, rows);
  assert.equal(digest, createHash("sha256").update(JSON.stringify(rows)).digest("hex"));
  assert.notEqual(await arenaHistoryDigest(ROLE_UUID, rows.toReversed()), digest);
  assert.equal(await arenaHistoryDigest("other", rows), undefined);
  assert.equal(await arenaHistoryDigest(ROLE_UUID, []), undefined);
});

test("isShanghaiArenaOpen enforces 06:00-22:00 Asia/Shanghai window", () => {
  assert.equal(isShanghaiArenaOpen(new Date("2026-12-22T21:59:59.000Z")), false); // 05:59:59 +08
  assert.equal(isShanghaiArenaOpen(new Date("2026-12-22T22:00:00.000Z")), true); // 06:00:00 +08
  assert.equal(isShanghaiArenaOpen(new Date("2026-12-23T13:59:59.000Z")), true); // 21:59:59 +08
  assert.equal(isShanghaiArenaOpen(new Date("2026-12-23T14:00:00.000Z")), false); // 22:00:00 +08
});

test("sortArenaTargetsByWinRatePreference prioritizes threshold-meeting > unknown > below-threshold", () => {
  const records: ArenaRecordItem[] = [
    makeRecord({ id: "1", opponentRoleId: "101", opponentName: "低胜率", isWin: false, scoreDelta: -8 }),
    makeRecord({ id: "2", opponentRoleId: "101", opponentName: "低胜率", isWin: false, scoreDelta: -8 }),
    makeRecord({ id: "3", opponentRoleId: "102", opponentName: "高胜率", isWin: true, scoreDelta: 12 }),
    makeRecord({ id: "4", opponentRoleId: "102", opponentName: "高胜率", isWin: true, scoreDelta: 12 }),
    makeRecord({ id: "5", opponentRoleId: "103", opponentName: "达标中", isWin: true, scoreDelta: 10 }),
    makeRecord({ id: "6", opponentRoleId: "103", opponentName: "达标中", isWin: false, scoreDelta: -6 }),
  ];

  const targets = [
    { roleId: "101", name: "低胜率" },
    { roleId: "104", name: "未知对手" },
    { roleId: "103", name: "达标中" }, // 50%
    { roleId: "102", name: "高胜率" }, // 100%
  ];

  const sortedWithThreshold = sortArenaTargetsByWinRatePreference(
    targets,
    50,
    records
  );
  assert.deepEqual(
    sortedWithThreshold.map((item) => item.roleId),
    ["102", "103", "104", "101"]
  );

  const sortedNoThreshold = sortArenaTargetsByWinRatePreference(
    targets,
    null,
    records
  );
  assert.deepEqual(
    sortedNoThreshold.map((item) => item.roleId),
    ["102", "103", "101", "104"]
  );
});

test("buildArenaTargetListView applies manual lineup overrides and skip rules", () => {
  const rankList: ArenaRankItem[] = [
    {
      rank: 1,
      roleId: "999",
      name: "自己",
      serverId: "100",
      score: 1400,
      power: "12300000000",
      avatarUrl: null,
      lineupType: "吴",
      isSelf: true,
    },
    {
      rank: 2,
      roleId: "2001",
      name: "伪装吴国",
      serverId: "100",
      score: 1350,
      power: "11000000000",
      avatarUrl: null,
      lineupType: "吴",
      isSelf: false,
    },
    {
      rank: 3,
      roleId: "2002",
      name: "稳赢目标",
      serverId: "100",
      score: 1300,
      power: "9800000000",
      avatarUrl: null,
      lineupType: "姜维",
      isSelf: false,
    },
  ];

  const manualLookup = buildManualLineupLookup([
    {
      key: "2001",
      roleId: "2001",
      name: "伪装吴国",
      lineupType: "吕赵",
      updatedAt: "2026-12-23T01:00:00.000Z",
    },
  ]);

  const view = buildArenaTargetListView({
    sourceTargets: rankList,
    myRoleId: "999",
    skipLineups: ["吕赵", "关羽"],
    manualLookup,
    preferredWinRate: 60,
    records: [
      makeRecord({ id: "r1", opponentRoleId: "2002", opponentName: "稳赢目标", isWin: true }),
    ],
  });

  assert.equal(view.skippedTotal, 1);
  assert.equal(view.skippedTargets[0]?.roleId, "2001");
  assert.equal(view.skippedTargets[0]?.lineupType, "吕赵");
  assert.equal(view.recommendedTargets.length, 1);
  assert.equal(view.recommendedTargets[0]?.roleId, "2002");
  assert.equal(view.recommendedTargets[0]?.rateText, "100");
  assert.equal(view.recommendedTargets[0]?.powerText, "98.00亿");
});

test("record stats, today score delta, corrected lineup, and latest run tracker work accurately", () => {
  const now = new Date("2026-12-23T10:00:00.000Z"); // 18:00 Shanghai
  const rOld = makeRecord({
    id: "old",
    foughtAt: "2026-12-22T15:30:00.000Z", // 23:30 Shanghai yesterday
    opponentRoleId: "3001",
    opponentName: "老对手",
    detectedLineupType: "未知",
    isWin: true,
    scoreDelta: 15,
  });
  const rToday1 = makeRecord({
    id: "t1",
    foughtAt: "2026-12-23T02:00:00.000Z", // 10:00 Shanghai today
    opponentRoleId: "3001",
    opponentName: "老对手",
    detectedLineupType: "吴",
    isWin: true,
    scoreDelta: 10,
  });
  const rToday2 = makeRecord({
    id: "t2",
    foughtAt: "2026-12-23T02:05:00.000Z", // 10:05 Shanghai today
    opponentRoleId: "3002",
    opponentName: "强敌",
    detectedLineupType: "吕赵",
    isWin: false,
    scoreDelta: -6,
  });

  const all = [rToday2, rToday1, rOld];
  assert.deepEqual(buildArenaRecordWinRateSummary(all), {
    total: 3,
    wins: 2,
    losses: 1,
    rate: "66.7",
  });
  assert.equal(computeTodayArenaScoreDelta(all, now), 4);

  const oppRates = buildArenaRecordOpponentRateViews(all);
  assert.equal(oppRates[0]?.name, "老对手");
  assert.equal(oppRates[0]?.rate, "100");

  const manualLookup = buildManualLineupLookup([
    {
      key: "3001",
      roleId: "3001",
      name: "老对手",
      lineupType: "毒",
      updatedAt: "2026-12-23T00:00:00.000Z",
    },
  ]);
  assert.equal(resolveCorrectedRecordLineupType(rToday1, manualLookup), "毒");
  assert.equal(resolveCorrectedRecordLineupType(rToday2, manualLookup), null);

  const runView = buildArenaBattleRunResultView(all, {
    startedAt: Date.parse("2026-12-23T01:59:00.000Z"),
    endedAt: Date.parse("2026-12-23T02:10:00.000Z"),
    plannedCount: 3,
    previousRecordIds: ["old"],
  });
  assert.equal(runView.executedCount, 2);
  assert.equal(runView.wins, 1);
  assert.equal(runView.losses, 1);
  assert.equal(runView.scoreDeltaText, "+4");
  assert.equal(formatArenaPower("12309000000"), "123.09亿");
});

test("@xyzw/contracts arena workspace schemas validate valid payloads and reject invalid ones", () => {
  const prefs = ArenaPreferencesSchema.parse({
    roleId: ROLE_UUID,
    formationId: 2,
    fightCount: 5,
    preferredWinRate: 65,
    skipLineups: ["吕赵", "关羽"],
    avoidRoleIds: [1001],
    avoidHeroIds: [101],
    manualLineups: [
      {
        key: "2001",
        roleId: "2001",
        name: "玩家甲",
        lineupType: "吴",
        updatedAt: "2026-12-23T01:00:00.000Z",
      },
    ],
    updatedAt: "2026-12-23T01:00:00.000Z",
  });
  assert.equal(prefs.fightCount, 5);

  assert.equal(
    ArenaPreferencesSchema.safeParse({
      ...prefs,
      manualLineups: [
        {
          key: "wrong-key",
          roleId: "2001",
          name: "玩家甲",
          lineupType: "吴",
          updatedAt: "2026-12-23T01:00:00.000Z",
        },
      ],
    }).success,
    false
  );

  const overview = ArenaOverviewSchema.parse({
    roleId: ROLE_UUID,
    checkedAt: "2026-12-23T04:00:00.000Z",
    activityOpen: true,
    openWindow: "06:00-22:00",
    rankSource: "area_rank",
    self: {
      gameRoleId: "999",
      rank: 13,
      score: 1154,
      todayScoreDelta: 12,
      tickets: 50,
      activeTeamId: 1,
    },
    rankList: [
      {
        rank: 13,
        roleId: "999",
        name: "钱某",
        serverId: "100",
        score: 1154,
        power: "12309000000",
        avatarUrl: null,
        lineupType: "吴",
        isSelf: true,
      },
    ],
    candidates: [],
    recordsSyncedCount: 10,
  });
  assert.equal(overview.self.rank, 13);

  assert.equal(
    ArenaRecordsResponseSchema.safeParse({
      roleId: ROLE_UUID,
      updatedAt: "2026-12-23T04:00:00.000Z",
      retentionDays: 30,
      items: [makeRecord({})],
    }).success,
    true
  );

  assert.equal(
    ArenaSmartBattleOptionsSchema.safeParse({
      teamId: 3,
      restoreTeamAfter: true,
      preferredWinRate: 70,
      refreshOnAllSkipped: true,
    }).success,
    true
  );
});
