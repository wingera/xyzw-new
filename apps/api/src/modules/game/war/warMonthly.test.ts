import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { guessAlliance, saltPills } from "./warRules.js";
import { saltSchedule } from "./saltSchedule.js";
import { monthlyReports } from "./warMonthly.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
const roleId = randomUUID();
const query = {
  roleId,
  mode: "club_war",
  month: "2026-01",
  includeCsv: "true",
} as const;
const make = (day: string, deaths: number, announcement: string) =>
  c.WarReportSchema.parse({
    id: randomUUID(),
    roleId,
    kind: "standings",
    mode: "club_war",
    date: `2026-01-${day}`,
    updatedAt: "2026-02-01T00:00:00.000Z",
    counterSource: "explicit",
    own: {
      id: "10",
      name: '=名称,"A"',
      memberCount: 1,
      kills: 3,
      deaths,
      announcement,
      members: [{ id: "11", name: "甲", kills: 3, deaths, buildings: 0 }],
    },
    opponent: null,
  });
test("B3 Shanghai reference calendar partitions missing, upcoming and extra dates without inventing rules", () => {
  assert.equal(saltSchedule.size, 315);
  assert.equal(
    [...saltSchedule.values()].filter((x) => x.freeRevives === 10).length,
    20,
  );
  const first = monthlyReports(
    query,
    [],
    shanghaiDay(Date.parse("2026-01-02T15:59:59Z")),
  );
  assert.equal(first.calendar.length, 6);
  assert.deepEqual(first.missingDates, []);
  assert.equal(first.csv, null);
  const next = monthlyReports(
    query,
    [make("02", 12, "无")],
    shanghaiDay(Date.parse("2026-01-02T16:00:00Z")),
  );
  assert.deepEqual(next.missingDates, ["2026-01-03"]);
  assert.equal(next.calendar[0]?.source, "synced_only");
  assert.equal(next.memberRankings[0]?.pills, null);
  assert.deepEqual(next.calendar.at(-1)?.freeRevives, 10);
  assert.equal(next.calendar.at(-1)?.season, 42);
  const unknown = monthlyReports(
    { ...query, month: "2028-10" },
    [],
    "2028-11-30",
  );
  assert.equal(unknown.scheduleVersion, null);
  assert.deepEqual(unknown.calendar, []);
  assert.deepEqual(
    monthlyReports(
      { ...query, mode: "peach", month: "2026-12" },
      [],
      "2026-12-15",
    ).calendar.map((x) => [x.date, x.status]),
    [
      ["2026-12-06", "missing"],
      ["2026-12-13", "missing"],
      ["2026-12-20", "upcoming"],
    ],
  );
  assert.ok(
    !c.MonthlyReportsSchema.safeParse({ ...first, matchCount: 1 }).success,
  );
  assert.ok(
    !c.MonthlyReportsSchema.safeParse({ ...next, missingDates: [] }).success,
  );
});
test("B3 announcement inference uses seven aliases, longest hit per alliance, no arbitrary tie winner", () => {
  for (const [word, name] of [
    ["龍盟", "龙盟"],
    ["曦聯盟", "曦盟"],
    ["大聯", "大联盟"],
    ["正義聯盟", "正义联盟"],
    ["戰盟", "战盟"],
    ["夢盟", "梦盟"],
    ["金鑽聯盟", "金砖联盟"],
  ] as const) {
    assert.deepEqual(guessAlliance(`欢迎 ${word}`), {
      status: "inferred",
      hits: [{ name, keyword: word }],
    });
  }
  assert.deepEqual(guessAlliance("龙 龙盟 龍"), {
    status: "inferred",
    hits: [{ name: "龙盟", keyword: "龙盟" }],
  });
  assert.equal(guessAlliance("龙盟、曦盟联谊").status, "ambiguous");
  for (const word of ["普通公告", null, "", undefined])
    assert.deepEqual(guessAlliance(word), { status: "unknown", hits: [] });
});
test("B3 monthly uses most recent date once, deducts per player and date, separates earlier alliances", () => {
  const a = make("03", 9, "龙盟"),
    b = make("31", 10, "战盟"),
    other = make("10", 6, "曦盟及梦盟");
  const stale = {
    ...a,
    updatedAt: "2026-01-31T20:00:00.000Z",
    own: { ...a.own, members: [{ ...a.own.members[0]!, kills: 90 }] },
  };
  const result = monthlyReports(
    query,
    [
      stale,
      b,
      a,
      other,
      stale,
      { ...b, roleId: randomUUID() },
      { ...a, mode: "peach" },
    ],
    "2026-02-02",
  );
  assert.equal(result.matchCount, 3);
  assert.equal(result.memberRankings[0]?.kills, 9);
  assert.equal(result.memberRankings[0]?.buildings, 0);
  assert.equal(result.clubTotals[0]?.pills, 3);
  assert.deepEqual(
    result.calendar.filter((d) => d.reportId).map((x) => x.ownPills),
    [3, 0, 0],
  );
  assert.deepEqual(
    result.alliances.map((a) => a.name).sort(),
    ["战盟", "龙盟"].sort(),
  );
  assert.ok(
    result.alliances.every(
      (x) => x.matches === 1 && x.clubCount === 1 && x.kills === 3,
    ),
  );
  assert.ok(result.csv?.startsWith('\uFEFF"月份"'));
  assert.equal(result.csv?.split("\uFEFF").length, 2);
  assert.ok(result.csv?.includes(`"'=名称,""A"""`));
  assert.ok(result.csv?.includes("待确认"));
  assert.ok(!result.csv?.includes("曦盟及梦盟"));
  assert.equal(saltPills("2026-01-31", 12), 1);
  assert.equal(saltPills("2026-01-31"), undefined);
});
test("B3 partial and legacy counters never become totals, missing IDs and transfers stay distinct", () => {
  const a = make("03", 0, ""),
    b = make("10", 8, ""),
    old = make("17", 0, "");
  delete b.own.members[0]!.buildings;
  b.own.id = "20";
  delete old.counterSource;
  const data = monthlyReports(query, [a, b, old], "2026-02-01");
  assert.equal(data.memberRankings[0]?.deaths, null);
  assert.equal(data.memberRankings[0]?.pills, null);
  assert.equal(data.memberRankings[0]?.buildings, null);
  assert.equal(data.memberRankings[0]?.clubId, null);
  assert.deepEqual(data.legacyDates, [old.date]);
  assert.equal(data.calendar[0]?.ownPills, 0);
  a.own.id = b.own.id = null;
  a.own.members[0]!.id = b.own.members[0]!.id = null;
  const separate = monthlyReports(query, [a, b]);
  assert.equal(separate.clubTotals.length, 2);
  assert.equal(separate.memberRankings.length, 2);
});

test("salt monthly K/D divides aggregate counters and leaves incomplete evidence unknown", () => {
  const a = make("03", 2, "龙盟");
  const b = make("10", 8, "龙盟");
  b.own.kills = b.own.members[0]!.kills = 0;
  assert.equal(monthlyReports(query, [b]).clubTotals[0]?.killDeathRatio, 0);
  const ratio = monthlyReports(query, [a, b]);
  assert.equal(ratio.clubTotals[0]?.killDeathRatio, 3 / 10);
  assert.equal(ratio.memberRankings[0]?.killDeathRatio, 3 / 10);
  assert.equal(ratio.alliances[0]?.killDeathRatio, 3 / 10);
  assert.match(ratio.csv ?? "", /"K\/D"/);
  assert.match(ratio.csv ?? "", /"0.30"/);

  const noDeaths = make("17", 0, "龙盟");
  assert.equal(monthlyReports(query, [noDeaths]).memberRankings[0]?.killDeathRatio, null);
  const combined = monthlyReports(query, [noDeaths, a]);
  assert.equal(combined.memberRankings[0]?.killDeathRatio, 6 / 2);
  delete b.counterSource;
  b.own.kills = b.own.members[0]!.kills = 4;
  const legacy = monthlyReports(query, [a, b]);
  assert.equal(legacy.memberRankings[0]?.deaths, 10);
  assert.equal(legacy.memberRankings[0]?.killDeathRatio, null);
  assert.equal(legacy.clubTotals[0]?.killDeathRatio, null);
  assert.equal(legacy.alliances[0]?.killDeathRatio, null);
  assert.equal(legacy.csv?.includes('"0.00"'), false);
  a.own.memberCount++;
  const partial = monthlyReports(query, [a]);
  assert.equal(partial.clubTotals[0]?.killDeathRatio, null);
  assert.equal(partial.memberRankings[0]?.killDeathRatio, 3 / 2);
});
