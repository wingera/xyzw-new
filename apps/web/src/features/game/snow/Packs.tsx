import { useState } from "react";
import {
  packEstimate,
  SNOW_PACKS,
  SNOW_PACK_LIMIT,
  SNOW_PACK_DEFAULT,
  SNOW_PACK_PRESETS,
  SnowPackKeySchema,
  type SnowPackKey,
  type SnowPackPlan,
  type SnowTotals,
  type SnowOverview,
} from "@xyzw/contracts";
import { Button } from "@/components/ui/Button";
import { Amount, fmt, ItemIcon, Gains } from "./Item";
import type { SpendProps } from "./spendTypes";

type PackStats = SnowTotals["packs"][SnowPackKey];
function goldRatio(stats?: PackStats) {
  if (!stats?.opened) return "暂无样本";
  if (!stats.gold) return "暂未出金";
  return "1:" + (stats.opened / stats.gold).toFixed(3);
}

export function GoldRate({ stats, detail = false }: { stats?: PackStats; detail?: boolean }) {
  const counts = stats?.opened ? `已开 ${fmt(stats.opened)} · 出金 ${fmt(stats.gold)}` : "";
  return (
    <div
      className="text-[11px] leading-4 tabular-nums text-[var(--ink-muted)]"
      title={counts || "按本期已核实的开启记录计算"}
    >
      {detail && counts ? counts + " · " : stats?.gold ? "获取率 " : ""}
      {goldRatio(stats)}
    </div>
  );
}

export function GoldPreview({
  kind,
  count,
  label,
}: {
  kind: SnowPackKey;
  count: number;
  label: string;
}) {
  const pair = SNOW_PACKS[kind];
  const estimate = packEstimate(count);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-secondary)]">
      <span>{label}</span>
      <span className="inline-flex items-center gap-1">
        <ItemIcon item={pair.goldId} size={22} />
        <b className="text-[var(--ink-primary)]">{pair.goldName}</b>
      </span>
      <span>
        保底 <b>{fmt(estimate.guaranteed)}</b> 个
      </span>
      <span>
        预估 <b>{fmt(estimate.expected)}</b> 个
      </span>
    </span>
  );
}

type PackProps = SpendProps & {
  totals?: SnowTotals;
  confirmPreset: (plan: SnowPackPlan) => void;
};

function PackRow({
  kind,
  data,
  totals,
  disabled,
  review,
  confirmPreset,
}: PackProps & { kind: SnowPackKey }) {
  const pair = SNOW_PACKS[kind];
  const stats = totals?.packs[kind];
  const available = data.items[pair.itemId]!;
  const max = Math.min(SNOW_PACK_LIMIT, available);
  const [choice, change] = useState<
    | (typeof SNOW_PACK_PRESETS)[number]
    | {
        text: string;
        stock: number;
      }
  >(SNOW_PACK_DEFAULT);
  const custom = typeof choice === "object" && choice.stock === available ? choice.text : null;
  const preset = typeof choice === "number" && choice <= max ? choice : SNOW_PACK_DEFAULT;
  const raw = custom ?? (max ? String(Math.min(max, preset)) : "");
  const n = /^[1-9]\d{0,2}$/.test(raw) ? Number(raw) : 0;
  const valid = n > 0 && n <= max;
  const quick = custom === null && n === preset && valid;
  const plan: SnowPackPlan = { task: "pack", kind, count: n, mode: "single" };
  return (
    <section className="space-y-3 py-4 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ItemIcon item={pair.itemId} size={37} />
          <div>
            <h3 className="text-[15px] font-bold">{pair.name}</h3>
            <p className="text-[12px] text-[var(--ink-secondary)]">
              持有 {fmt(available)} · 累计获得{" "}
              {stats ? fmt(Math.max(stats.acquired, available)) : "—"}
            </p>
          </div>
        </div>
        <div className="ml-auto text-right">
          <Amount item={pair.goldId} value={data.items[pair.goldId]!} named />
          <GoldRate stats={stats} detail />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          自定义
          <input
            value={raw}
            disabled={disabled || !max}
            onChange={(e) => change({ text: e.target.value, stock: available })}
            maxLength={4}
            aria-label={pair.name + "开启数量"}
            inputMode="numeric"
            placeholder={max ? "1–" + max : "0"}
            className="h-9 w-20 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-center font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
          />
        </label>
        {SNOW_PACK_PRESETS.map((k) => (
          <Button
            key={k}
            size="sm"
            variant={quick && n === k ? "outline" : "secondary"}
            className="px-2.5"
            aria-pressed={quick && n === k}
            disabled={disabled || k > max}
            onClick={() => change(k)}
          >
            {k} 个
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !max}
          onClick={() => change({ text: String(max), stock: available })}
        >
          {available > max ? "最多 " + fmt(max) : "全部"}
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={disabled || !valid}
          onClick={() => (quick ? confirmPreset(plan) : review(plan))}
        >
          {quick ? "确认开启 " + n + " 个" : "核对开启"}
        </Button>
      </div>
      {max && raw && !valid ? (
        <p role="alert" className="text-[var(--status-warn)]">
          请输入 1 到 {fmt(max)} 的整数。
        </p>
      ) : (
        <GoldPreview
          kind={kind}
          count={valid ? n : available}
          label={valid ? pair.name + " " + fmt(available) + " → " + fmt(available - n) : "全部库存"}
        />
      )}
    </section>
  );
}
export function PackPanel({ totals, ...props }: PackProps) {
  return (
    <div className="text-[13px]">
      <p className="mb-3 text-[12px] text-[var(--ink-secondary)]">
        快捷档即点即开 · 5 个保底 1 金（25% 预估）
      </p>
      <div className="divide-y divide-[var(--border-subtle)]">
        {SnowPackKeySchema.options.map((kind) => (
          <PackRow key={kind} kind={kind} {...props} totals={totals} />
        ))}
      </div>
    </div>
  );
}

export function ResourceTotals({ totals, data }: { totals?: SnowTotals; data?: SnowOverview }) {
  if (!totals) return <p className="text-[13px]">暂无已核实的统计</p>;
  const { spent, gains, packs, missingReceipts } = totals;
  return (
    <section className="space-y-4 text-[13px]">
      <div className="grid grid-cols-2 gap-3">
        {SnowPackKeySchema.options.map((k) => {
          const pair = SNOW_PACKS[k],
            v = packs[k];
          return (
            <div key={k} className="rounded-xl bg-[var(--surface-tinted)] p-3">
              <h3 className="mb-2 font-semibold">累计获得 · {pair.name}</h3>
              <div className="flex flex-wrap gap-2">
                <Amount item={pair.itemId} value={v.acquired} named />
                <Amount item={pair.goldId} value={v.goldAcquired} named />
              </div>
              <div className="mt-1 text-[12px] text-[var(--ink-secondary)]">
                已开 {fmt(v.opened)} · 出金 {fmt(v.gold)} · {goldRatio(v)}
              </div>
            </div>
          );
        })}
      </div>
      {data && (
        <div>
          <h3 className="mb-2 font-semibold">游戏内本期累计</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <Amount item="recruit-token" value={data.progress.recruit} named />
            <Amount item="gold-fishing-rod" value={data.progress.catch} named />
            <Amount item="jar" value={data.progress.jar} named />
            <Amount item="diamond" value={data.progress.gold} named />
            <span>
              宝箱积分 <b>{fmt(data.progress.chest)}</b>
            </span>
          </div>
        </div>
      )}
      <div className="grid gap-4 border-t border-[var(--border-subtle)] pt-4 sm:grid-cols-[2fr_3fr]">
        <div>
          <h3 className="mb-2 font-semibold">本窗口已使用</h3>
          <div className="flex flex-wrap gap-3">
            {spent.length
              ? spent.map((s) => <Amount key={s.key} item={s.key} value={s.count} named />)
              : "暂无消耗"}
          </div>
        </div>
        <div>
          <h3 className="mb-2 font-semibold">本窗口已获得</h3>
          {gains.length ? <Gains rewards={gains} /> : "暂无资源记录"}
        </div>
      </div>
      <p className="text-[12px] text-[var(--ink-secondary)]">
        已核实记录汇总（不含武将碎片）
        {missingReceipts > 0 && ` · ${missingReceipts} 笔无明细`}
      </p>
    </section>
  );
}
