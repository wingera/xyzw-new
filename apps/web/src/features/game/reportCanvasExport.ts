import type { z } from "zod";
import type {
  DuelSeries,
  ReportListItemSchema,
  WarReportSchema,
} from "@xyzw/contracts";
import {
  aggregateBuildingsByClub,
  computeSaltMapBounds,
  parseSaltBuildingCoords,
  type SaltMapData,
} from "@/features/game/saltMapUtils";

type ReportListItem = z.infer<typeof ReportListItemSchema>;
type WarReportDetail = z.infer<typeof WarReportSchema>;

const SHANGHAI_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Return YYYY-MM-DD in Asia/Shanghai timezone. */
export function getTodayShanghaiDate(now: Date = new Date()): string {
  return SHANGHAI_FORMATTER.format(now);
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDateUtc(dateStr: string): Date | null {
  const match = ISO_DATE_RE.exec(dateStr.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function formatUtcIsoDate(dt: Date): string {
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Return 0 (Sunday) through 6 (Saturday) for a valid YYYY-MM-DD civil date, or null. */
export function getIsoDateWeekday(dateStr: string): number | null {
  const dt = parseIsoDateUtc(dateStr);
  return dt ? dt.getUTCDay() : null;
}

/** Check whether a valid YYYY-MM-DD civil date falls on targetWeekday (0 = Sunday, 6 = Saturday). */
export function isIsoDateWeekday(
  dateStr: string,
  targetWeekday: number
): boolean {
  return getIsoDateWeekday(dateStr) === targetWeekday;
}

/**
 * Return the most recent `count` occurrences (inclusive of `todayDate`) of a weekday
 * (0 = Sunday, 6 = Saturday), newest first. If `todayDate` has not reached `targetWeekday`
 * this week, the newest result is last week's occurrence.
 */
export function getRecentWeekdaysFromDate(
  todayDate: string,
  targetWeekday: number,
  count = 4
): string[] {
  const baseUtc = parseIsoDateUtc(todayDate) ?? parseIsoDateUtc(getTodayShanghaiDate())!;
  const currentDow = baseUtc.getUTCDay();
  const daysBack = (currentDow - targetWeekday + 7) % 7;
  const results: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const dt = new Date(baseUtc.getTime() - (daysBack + i * 7) * 86_400_000);
    results.push(formatUtcIsoDate(dt));
  }
  return results;
}

/**
 * Return the most recent single date (inclusive of `todayShanghai`) matching `targetWeekday`
 * (0 = Sunday, 6 = Saturday).
 */
export function getMostRecentShanghaiWeekday(
  targetWeekday: 0 | 6,
  todayShanghai: string = getTodayShanghaiDate()
): string {
  return getRecentWeekdaysFromDate(todayShanghai, targetWeekday, 1)[0]!;
}

/**
 * Return the most recent `count` occurrences (inclusive of today) of a weekday
 * in Asia/Shanghai (0 = Sunday, 6 = Saturday), newest first.
 */
export function getRecentShanghaiWeekdays(
  targetWeekday: number,
  count = 4,
  now: Date = new Date()
): string[] {
  return getRecentWeekdaysFromDate(getTodayShanghaiDate(now), targetWeekday, count);
}

export interface MonthlyWarSummaryRow {
  month: string;
  mode: "club_war" | "peach";
  matchCount: number;
  ownKills: number;
  ownDeaths: number;
  ownBuildings: number;
  ownRevives: number;
  opponentKills: number;
  opponentMatchedCount: number;
  dates: string[];
}

/** Aggregate already-synced standings reports (club_war / peach) by YYYY-MM + mode. */
export function aggregateMonthlyWarReports(
  items: readonly ReportListItem[]
): MonthlyWarSummaryRow[] {
  const buckets = new Map<string, MonthlyWarSummaryRow>();

  for (const item of items) {
    if (!("kind" in item) || item.kind !== "standings") continue;
    const month = item.date.slice(0, 7);
    const key = `${month}:${item.mode}`;
    let row = buckets.get(key);
    if (!row) {
      row = {
        month,
        mode: item.mode,
        matchCount: 0,
        ownKills: 0,
        ownDeaths: 0,
        ownBuildings: 0,
        ownRevives: 0,
        opponentKills: 0,
        opponentMatchedCount: 0,
        dates: [],
      };
      buckets.set(key, row);
    }
    row.matchCount += 1;
    row.ownKills += item.own.kills;
    row.ownDeaths += item.own.deaths ?? 0;
    row.ownBuildings += item.own.buildings ?? 0;
    row.ownRevives += item.own.revives ?? 0;
    if (item.opponent) {
      row.opponentMatchedCount += 1;
      row.opponentKills += item.opponent.kills;
    }
    if (!row.dates.includes(item.date)) {
      row.dates.push(item.date);
    }
  }

  return [...buckets.values()].sort((a, b) => {
    if (b.month !== a.month) return b.month.localeCompare(a.month);
    return a.mode.localeCompare(b.mode);
  });
}

export function exportDuelSeriesPng(series: DuelSeries) {
  const { selection, rounds } = series;
  const columns = Math.max(1, Math.ceil(rounds.length / 100));
  const count = Math.ceil(rounds.length / columns);
  const canvas = document.createElement("canvas");
  canvas.width = 460 * columns;
  canvas.height = 134 + count * 31;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#f5f9f7"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#174d38"; ctx.font = "bold 20px sans-serif";
  ctx.fillText(selection.source === "player" ? "切磋战果 · 对手 " + selection.targetId : "蟠桃园切磋 · " + selection.date, 20, 33);
  ctx.font = "16px sans-serif";
  const wins = rounds.filter(r => r.outcome === "win").length;
  const losses = rounds.filter(r => r.outcome === "loss").length;
  ctx.fillText(`已完成 ${rounds.length} 场    ${wins} 胜    ${losses} 负    ${rounds.length - wins - losses} 场待核对`, 20, 62);
  for (let col = 0; col < columns; col++) {
    const start = 460 * col;
    ctx.fillStyle = "#176046"; ctx.fillRect(start + 10, 78, 440, 32);
    ctx.fillStyle = "#fff"; ctx.font = "14px sans-serif";
    for (const [i, label] of ["场次", "对手 ID", "掉将（我 / 敌）", "结果"].entries())
      ctx.fillText(label, start + [20,82,242,372][i]!, 100);
    rounds.slice(col * count, (col + 1) * count).forEach((r, index) => {
      const y = 132 + index * 31;
      ctx.fillStyle = "#23352d";
      ctx.fillText(String(col * count + index + 1), start + 20, y);
      ctx.fillText(String(r.targetId), start + 82, y);
      ctx.fillText(`${r.selfDefeated ?? "—"} / ${r.opponentDefeated ?? "—"}`, start + 260, y);
      ctx.fillStyle = r.outcome === "win" ? "#176046" : "#90302b";
      ctx.fillText(r.outcome === "win" ? "胜利" : r.outcome === "loss" ? "失败" : "待核对", start + 372, y);
    });
  }
  triggerCanvasDownload(canvas, "切磋战果-" + series.createdAt.slice(0, 10) + ".png");
}

function triggerCanvasDownload(canvas: HTMLCanvasElement, filename: string) {
  const url = canvas.toDataURL("image/png");
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function formatExportKd(
  kills: number,
  deaths: number | undefined,
  ratio: number | null | undefined,
): string {
  if (typeof ratio === "number" && Number.isFinite(ratio)) {
    return ratio.toFixed(2);
  }
  if (typeof deaths === "number" && Number.isFinite(deaths) && deaths > 0) {
    return (kills / deaths).toFixed(2);
  }
  return "—";
}

async function loadAvatarImages(
  members: WarReportDetail["own"]["members"],
): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  const urls = Array.from(
    new Set(members.map((m) => m.avatarUrl).filter((u): u is string => Boolean(u))),
  );
  await Promise.all(
    urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.referrerPolicy = "no-referrer";
          const timer = window.setTimeout(resolve, 2500);
          img.onload = () => {
            window.clearTimeout(timer);
            map.set(url, img);
            resolve();
          };
          img.onerror = () => {
            window.clearTimeout(timer);
            resolve();
          };
          img.src = url;
        }),
    ),
  );
  return map;
}

/**
 * Render and download a clean PNG report image (landscape or portrait) for a
 * Salt War or Peach Garden standings report using native HTML5 Canvas.
 */
export async function exportWarReportPng(
  report: WarReportDetail,
  layout: "landscape" | "portrait"
): Promise<void> {
  const scale = 2;
  const padding = 32;
  const headerH = 88;
  const summaryH = 104;
  const rowH = 30;
  const tableHeaderH = 34;
  const titleLabel = report.mode === "peach" ? "蟠桃园战报" : "盐场军团战报";

  const ownMembers = [...report.own.members].sort((a, b) => b.kills - a.kills);
  const showOpponent = report.mode !== "club_war" && Boolean(report.opponent);
  const oppMembers =
    showOpponent && report.opponent
      ? [...report.opponent.members].sort((a, b) => b.kills - a.kills)
      : [];
  const avatarImages = await loadAvatarImages([...ownMembers, ...oppMembers]);

  const isLandscape = layout === "landscape" && showOpponent;
  const width = isLandscape ? 1280 : 760;

  let height: number;
  if (isLandscape) {
    const maxRows = Math.max(ownMembers.length, oppMembers.length, 1);
    height =
      padding * 2 +
      headerH +
      summaryH +
      24 +
      tableHeaderH +
      maxRows * rowH +
      44;
  } else {
    const ownBlock =
      summaryH + 16 + tableHeaderH + Math.max(ownMembers.length, 1) * rowH + 24;
    const oppBlock = showOpponent
      ? summaryH + 16 + tableHeaderH + Math.max(oppMembers.length, 1) * rowH + 24
      : 0;
    height = padding * 2 + headerH + ownBlock + oppBlock + 32;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.scale(scale, scale);

  // Background
  ctx.fillStyle = "#0F141E";
  ctx.fillRect(0, 0, width, height);

  // Header
  ctx.fillStyle = "#F5F7FA";
  ctx.font = "600 24px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText(`${titleLabel} · ${report.date}`, padding, padding + 28);

  ctx.fillStyle = "#94A3B8";
  ctx.font = "400 13px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  const vsLine = showOpponent && report.opponent
    ? `${report.own.name ?? "本方俱乐部"} vs ${report.opponent.name ?? "对手俱乐部"}   ·   更新于 ${new Date(report.updatedAt).toLocaleString("zh-CN")}`
    : `${report.own.name ?? "本方俱乐部"}   ·   更新于 ${new Date(report.updatedAt).toLocaleString("zh-CN")}`;
  ctx.fillText(vsLine, padding, padding + 56);

  const drawSideBlock = (
    x: number,
    y: number,
    blockW: number,
    title: string,
    accent: string,
    side: WarReportDetail["own"],
    members: WarReportDetail["own"]["members"]
  ) => {
    // Summary card
    drawRoundedRect(ctx, x, y, blockW, summaryH, 14);
    ctx.fillStyle = "#182132";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.font = "600 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText(title, x + 16, y + 24);

    ctx.fillStyle = "#F8FAFC";
    ctx.font = "600 17px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText(
      truncateText(ctx, side.name ?? "未命名俱乐部", blockW - 140),
      x + 16,
      y + 48
    );

    ctx.fillStyle = "#CBD5E1";
    ctx.font = "500 12px ui-monospace, SFMono-Regular, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`参战 ${side.memberCount} 人`, x + blockW - 16, y + 24);
    ctx.textAlign = "left";

    const sideKd = formatExportKd(side.kills, side.deaths, side.killDeathRatio);
    const metrics = [
      `击杀 ${side.kills}`,
      side.deaths !== undefined ? `阵亡 ${side.deaths}` : null,
      sideKd !== "—" ? `K/D ${sideKd}` : null,
      side.buildings !== undefined ? `攻城 ${side.buildings}` : null,
      side.revives !== undefined ? `复活 ${side.revives}` : null,
    ].filter((m): m is string => Boolean(m));
    ctx.fillStyle = "#E2E8F0";
    ctx.font = "600 14px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(metrics.join("   ·   "), x + 16, y + 82);

    // Table box
    const tableY = y + summaryH + 14;
    const tableH = tableHeaderH + Math.max(members.length, 1) * rowH;
    drawRoundedRect(ctx, x, tableY, blockW, tableH, 12);
    ctx.fillStyle = "#141C2B";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.18)";
    ctx.stroke();

    // Table header
    ctx.fillStyle = "#94A3B8";
    ctx.font = "600 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    const colKills = x + blockW - 252;
    const colDeaths = x + blockW - 200;
    const colKd = x + blockW - 144;
    const colBuild = x + blockW - 88;
    const colRevive = x + blockW - 36;

    ctx.fillText("#", x + 14, tableY + 22);
    ctx.fillText("成员", x + 66, tableY + 22);
    ctx.textAlign = "right";
    ctx.fillText("击杀", colKills, tableY + 22);
    ctx.fillText("阵亡", colDeaths, tableY + 22);
    ctx.fillText("K/D", colKd, tableY + 22);
    ctx.fillText("攻城", colBuild, tableY + 22);
    ctx.fillText("复活", colRevive, tableY + 22);
    ctx.textAlign = "left";

    if (members.length === 0) {
      ctx.fillStyle = "#64748B";
      ctx.font = "400 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
      ctx.fillText("暂无成员明细", x + 16, tableY + tableHeaderH + 20);
      return tableY + tableH;
    }

    members.forEach((m, idx) => {
      const ry = tableY + tableHeaderH + idx * rowH;
      if (idx % 2 === 1) {
        ctx.fillStyle = "rgba(255,255,255,0.025)";
        ctx.fillRect(x + 1, ry, blockW - 2, rowH);
      }
      ctx.fillStyle = "#64748B";
      ctx.font = "500 12px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(String(idx + 1), x + 14, ry + 20);

      // Circular avatar (real game avatar image if CORS-loadable, else initial badge)
      const displayName = m.name ?? m.id ?? `成员 ${idx + 1}`;
      const avatarX = x + 48;
      const avatarY = ry + rowH / 2;
      const loadedImg = m.avatarUrl ? avatarImages.get(m.avatarUrl) : undefined;
      ctx.save();
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, 10, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      if (loadedImg) {
        ctx.drawImage(loadedImg, avatarX - 10, avatarY - 10, 20, 20);
      } else {
        ctx.fillStyle = accent === "#38BDF8" ? "rgba(56,189,248,0.22)" : "rgba(251,146,60,0.22)";
        ctx.fillRect(avatarX - 10, avatarY - 10, 20, 20);
        ctx.fillStyle = accent;
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(displayName.slice(0, 1), avatarX, avatarY + 3.5);
        ctx.textAlign = "left";
      }
      ctx.restore();

      ctx.fillStyle = "#F1F5F9";
      ctx.font = "500 13px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
      const nameMaxW = Math.max(96, colKills - (x + 66) - 42);
      ctx.fillText(truncateText(ctx, displayName, nameMaxW), x + 66, ry + 20);

      ctx.textAlign = "right";
      ctx.font = "600 12px ui-monospace, SFMono-Regular, monospace";
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText(String(m.kills), colKills, ry + 20);
      ctx.fillStyle = "#CBD5E1";
      ctx.fillText(m.deaths !== undefined ? String(m.deaths) : "—", colDeaths, ry + 20);
      ctx.fillStyle = "#38BDF8";
      ctx.fillText(formatExportKd(m.kills, m.deaths, m.killDeathRatio), colKd, ry + 20);
      ctx.fillStyle = "#CBD5E1";
      ctx.fillText(m.buildings !== undefined ? String(m.buildings) : "—", colBuild, ry + 20);
      ctx.fillText(m.revives !== undefined ? String(m.revives) : "—", colRevive, ry + 20);
      ctx.textAlign = "left";
    });

    return tableY + tableH;
  };

  if (isLandscape && showOpponent && report.opponent) {
    const gap = 24;
    const colW = (width - padding * 2 - gap) / 2;
    drawSideBlock(
      padding,
      padding + headerH,
      colW,
      "本方俱乐部",
      "#38BDF8",
      report.own,
      ownMembers
    );
    drawSideBlock(
      padding + colW + gap,
      padding + headerH,
      colW,
      "对手俱乐部",
      "#FB923C",
      report.opponent,
      oppMembers
    );
  } else {
    const colW = width - padding * 2;
    const nextY = drawSideBlock(
      padding,
      padding + headerH,
      colW,
      "本方俱乐部",
      "#38BDF8",
      report.own,
      ownMembers
    );
    if (showOpponent && report.opponent) {
      drawSideBlock(
        padding,
        nextY + 24,
        colW,
        "对手俱乐部",
        "#FB923C",
        report.opponent,
        oppMembers
      );
    }
  }

  // Footer watermark
  ctx.fillStyle = "#64748B";
  ctx.font = "400 11px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText("XYZW Workbench · 结构化战报导出", padding, height - 16);

  const safeMode = report.mode === "peach" ? "peach" : "salt";
  triggerCanvasDownload(
    canvas,
    `xyzw-${safeMode}-${report.date}-${layout}.png`
  );
}

const MAP_PALETTE = [
  "#0A84FF",
  "#FF9F0A",
  "#30D158",
  "#BF5AF2",
  "#FF375F",
  "#64D2FF",
  "#5E5CE6",
  "#FFD60A",
] as const;

/** Render and download a high-resolution PNG snapshot of the salt battlefield map. */
export function exportSaltMapPng(saltMap: SaltMapData): void {
  const width = 1920;
  const height = 1120;
  const padding = 48;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const sortedClubs = [...saltMap.clubs].sort((a, b) => b.score - a.score);
  const clubColorMap = new Map<string, string>();
  sortedClubs.forEach((c, i) => {
    clubColorMap.set(c.id, MAP_PALETTE[i % MAP_PALETTE.length]!);
  });
  const buildingStats = aggregateBuildingsByClub(saltMap.buildings);
  const positioned = saltMap.buildings.map((b) => ({
    ...b,
    ...parseSaltBuildingCoords(b.id),
  }));
  const bounds = computeSaltMapBounds(positioned);

  ctx.fillStyle = "#0B101A";
  ctx.fillRect(0, 0, width, height);

  // Header
  ctx.fillStyle = "#F8FAFC";
  ctx.font = "600 32px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText("盐场战场高清态势地图", padding, padding + 32);

  ctx.fillStyle = "#94A3B8";
  ctx.font = "400 16px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText(
    `${sortedClubs.length} 参战军团 · ${saltMap.buildings.length} 座建筑 · 导出时间 ${new Date().toLocaleString("zh-CN")}`,
    padding,
    padding + 64
  );

  // Left legend panel
  const legendW = 420;
  const mapX0 = padding + legendW + 32;
  const mapY0 = padding + 92;
  const mapW = width - mapX0 - padding;
  const mapH = height - mapY0 - padding;

  drawRoundedRect(ctx, padding, mapY0, legendW, mapH, 18);
  ctx.fillStyle = "#131B2A";
  ctx.fill();
  ctx.strokeStyle = "rgba(148,163,184,0.2)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#E2E8F0";
  ctx.font = "600 18px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText("参战军团排名", padding + 22, mapY0 + 36);

  sortedClubs.slice(0, 10).forEach((club, idx) => {
    const cy = mapY0 + 62 + idx * 82;
    const color = clubColorMap.get(club.id) ?? "#8E8E93";
    const stats = buildingStats.get(club.id);

    drawRoundedRect(ctx, padding + 18, cy, legendW - 36, 70, 12);
    ctx.fillStyle = "#1A2438";
    ctx.fill();

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(padding + 36, cy + 24, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#F8FAFC";
    ctx.font = "600 16px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText(
      truncateText(ctx, `#${idx + 1} ${club.name}`, legendW - 170),
      padding + 52,
      cy + 29
    );

    ctx.fillStyle = "#38BDF8";
    ctx.textAlign = "right";
    ctx.font = "600 15px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(`${club.score.toLocaleString()} 分`, padding + legendW - 32, cy + 29);
    ctx.textAlign = "left";

    ctx.fillStyle = "#94A3B8";
    ctx.font = "400 13px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(
      `击杀 ${club.kills} · 建筑 ${stats?.count ?? 0} · 在线 ${club.online}/${club.participants} · 复活 ${club.revives}`,
      padding + 34,
      cy + 54
    );
  });

  // Right coordinate map panel
  drawRoundedRect(ctx, mapX0, mapY0, mapW, mapH, 18);
  ctx.fillStyle = "#101725";
  ctx.fill();
  ctx.strokeStyle = "rgba(148,163,184,0.2)";
  ctx.stroke();

  // Reference grid
  ctx.strokeStyle = "rgba(148,163,184,0.14)";
  ctx.setLineDash([6, 8]);
  for (const ratio of [0.25, 0.5, 0.75]) {
    ctx.beginPath();
    ctx.moveTo(mapX0 + mapW * ratio, mapY0 + 20);
    ctx.lineTo(mapX0 + mapW * ratio, mapY0 + mapH - 20);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(mapX0 + 20, mapY0 + mapH * ratio);
    ctx.lineTo(mapX0 + mapW - 20, mapY0 + mapH * ratio);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const innerPad = 48;
  const toCanvasX = (x: number) =>
    mapX0 + innerPad + ((x - bounds.minX) / bounds.width) * (mapW - innerPad * 2);
  const toCanvasY = (y: number) =>
    mapY0 + innerPad + ((y - bounds.minY) / bounds.height) * (mapH - innerPad * 2);

  for (const b of positioned) {
    const cx = toCanvasX(b.x);
    const cy = toCanvasY(b.y);
    const color = b.clubId ? (clubColorMap.get(b.clubId) ?? "#8E8E93") : "#8E8E93";
    const radius = b.point >= 100 ? 15 : b.point >= 30 ? 11 : 8;

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#0B101A";
    ctx.stroke();

    if (b.point >= 30) {
      ctx.fillStyle = "#F8FAFC";
      ctx.font = "600 12px ui-monospace, SFMono-Regular, monospace";
      ctx.textAlign = "center";
      ctx.fillText(String(b.point), cx, cy - radius - 6);
      ctx.textAlign = "left";
    }
  }

  const stamp = getTodayShanghaiDate();
  triggerCanvasDownload(canvas, `xyzw-salt-map-${stamp}.png`);
}
