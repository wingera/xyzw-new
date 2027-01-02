import type { ResourceAction, ResourceBatch } from "@xyzw/contracts";

export function monthEndLabel(action: Extract<ResourceAction, { actionId: "monthly.fill" }>) {
  const plan = action.monthEnd!;
  const parts: string[] = [];
  for (const kind of ["fish", "arena"] as const) {
    const n = action[kind];
    if (!n) continue;
    const free = plan[kind];
    const label = kind === "fish" ? "普通钓鱼" : "竞技场";
    const unit = kind === "fish" ? "根鱼竿" : "张挑战券";
    const cost = Math.max(0, n - (free ?? 0));
    parts.push(
      `${label}至多 ${n} 次（${free == null ? "今日免费未知" : "含免费 " + Math.min(free, n) + " 次"}，最多用 ${cost} ${unit}）`,
    );
  }
  if (action.arena && action.teamId) parts.push("临时切换 " + action.teamId + " 号槽");
  return "按月底补齐 · 北京时间 " + plan.date + " · " + parts.join(" + ");
}

export function rodSummary(line: ResourceBatch["lines"][number]) {
  const used = line.fishing?.rodsUsed ?? line.completed;
  const returned = line.rodsReturned ?? 0;
  const change = used - returned;
  return `用竿 ${used} 根，返还 ${returned} 根，${change < 0 ? "净增" : "净用"} ${Math.abs(change)} 根`;
}

export function reconciledFishing(batch: Pick<ResourceBatch, "lines">) {
  const row = batch.lines.find((line) => line.reconciledAt);
  return row
    ? {
        title: "已核对返竿 · 原批次已停止",
        detail: `已确认钓鱼 ${row.completed} 次，${rodSummary(row)}。原批次因未计返竿停止，剩余 ${row.remaining} 次未发送。按最新进度重新计算后再补齐。`,
        tone: "info" as const,
      }
    : null;
}

export function formatMonthlyConfirmSummary(
  action: Extract<ResourceAction, { actionId: "monthly.fill" }>,
) {
  const parts: string[] = [];
  if (action.fish > 0) {
    const free = action.monthEnd?.fish;
    const paid = free == null ? null : Math.max(0, action.fish - free);
    parts.push(
      `钓鱼 ${action.fish} 次（${paid === null ? `最多 ${action.fish}` : `预计 ${paid}`} 根鱼竿）`,
    );
  }
  if (action.arena > 0) {
    const free = action.monthEnd?.arena;
    const paid = free == null ? null : Math.max(0, action.arena - free);
    const slot = action.teamId ? ` · ${action.teamId} 号槽` : "";
    parts.push(
      `竞技场 ${action.arena} 场（${paid === null ? `最多 ${action.arena}` : `预计 ${paid}`} 张券${slot}）`,
    );
  }
  return parts.join(" + ");
}

export function formatMonthlyBatchCompactSummary(batch: ResourceBatch): string {
  const parts: string[] = [];
  for (const line of batch.lines) {
    if (line.planned === 0 && line.completed === 0 && line.unconfirmed === 0) continue;
    const name = line.key === "normal-fishing-rod" ? "钓鱼" : "竞技场";
    const total = line.planned === null ? "?" : String(line.planned);
    parts.push(`${name} ${line.completed}/${total}`);
  }
  return parts.join(" · ");
}
