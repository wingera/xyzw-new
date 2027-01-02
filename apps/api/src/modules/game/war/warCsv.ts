import type { AllianceHint, MonthlyReports } from "@xyzw/contracts";
import { encodeCsv } from "../csv.js";
import { pillEstimate } from "./warRules.js";

function alliance(hint: AllianceHint | null) {
  if (!hint) return null;
  if (hint.status === "unknown") return "未知";
  const label = hint.status === "inferred" ? "公告推测" : "待确认";
  return (
    label + " · " + hint.hits.map((h) => `${h.name}（${h.keyword}）`).join("、")
  );
}
export function warCsv(report: MonthlyReports) {
  const states = { synced: "已同步", missing: "未同步", upcoming: "未到日期" };
  const headers = [
    "月份",
    "玩法",
    "类别",
    "日期",
    "状态",
    "赛季",
    "场次类型",
    "每人免费复活",
    "本方胜负",
    "名称",
    "编号",
    "俱乐部编号",
    "场次",
    "击杀",
    "阵亡",
    "攻城",
    "复活",
    "用丹",
    "最大连击",
    "俱乐部数",
    "联盟来源与命中词",
    "数据说明",
    "所属方",
    "用丹折算（参考元）",
    "历史战场总分",
    "K/D",
  ];
  const rows: (string | number | null)[][] = [headers];
  const prefix = [report.month, report.mode === "peach" ? "蟠桃园" : "盐场"];
  for (const d of report.calendar) {
    const base = [
      ...prefix,
      "日历",
      d.date,
      states[d.status],
      d.season,
      d.type,
      d.freeRevives,
      d.outcome === "win" ? "胜" : d.outcome === "loss" ? "负" : null,
    ];
    const note = [
      d.source === "synced_only" ? "无参考规则" : "参考赛程",
      report.legacyDates.includes(d.date) ? "旧记录待核实" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    for (const side of ["own", "opponent"] as const) {
      if (side === "opponent" && !d.opponentAlliance) continue;
      rows.push([
        ...base,
        d[`${side}ClubName`],
        null,
        d[`${side}ClubId`],
        null,
        d[`${side}Kills`],
        null,
        null,
        d[`${side}Revives`],
        d[`${side}Pills`],
        null,
        null,
        alliance(d[`${side}Alliance`]),
        note,
        d.reportId ? (side === "own" ? "本方" : "对手") : null,
        pillEstimate(d[`${side}Pills`]) ?? null,
        d[`${side}BattleScore`] ?? null,
        null,
      ]);
    }
  }
  type Stats =
    | MonthlyReports["clubTotals"][number]
    | MonthlyReports["alliances"][number];
  function totals(
    kind: string,
    row: Stats,
    clubId: string | null = null,
    streak: number | null = null,
  ) {
    rows.push([
      ...prefix,
      kind,
      null,
      null,
      null,
      null,
      null,
      null,
      row.name,
      "id" in row ? row.id : null,
      clubId,
      row.matches,
      row.kills,
      row.deaths,
      row.buildings,
      row.revives,
      row.pills,
      streak,
      "clubCount" in row ? row.clubCount : null,
      "source" in row ? "公告推测" : null,
      null,
      null,
      row.pillEstimateYuan ?? null,
      row.battleScore ?? null,
      row.killDeathRatio?.toFixed(2) ?? null,
    ]);
  }
  for (const row of report.clubTotals) totals("俱乐部", row);
  for (const row of report.memberRankings)
    totals("成员", row, row.clubId, row.streak);
  for (const row of report.alliances) totals("联盟推测", row);
  return encodeCsv(rows);
}
