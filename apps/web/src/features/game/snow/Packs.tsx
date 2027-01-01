import { useState } from "react";
import {
  packEstimate,
  SNOW_PACKS,
  SNOW_PACK_LIMIT,
  SNOW_PACK_BATCH,
  SnowPackKeySchema,
  type SnowPackKey,
  type SnowTotals,
  type SnowOverview,
} from "@xyzw/contracts";
import { Button } from "@/components/ui/Button";
import { Amount, fmt, ItemIcon, Gains } from "./Item";
import type { SpendProps } from "./Spend";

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

function PackRow({
  kind,
  data,
  totals,
  disabled,
  review,
}: SpendProps & { kind: SnowPackKey; totals?: SnowTotals }) {
  const pair = SNOW_PACKS[kind];
  const stats = totals?.packs[kind];
  const available = data.items[pair.itemId]!;
  const max = Math.min(SNOW_PACK_LIMIT, available);
  const [quantity, change] = useState("");
  const raw = quantity || "";
  const n = /^[1-9]\d{0,2}$/.test(raw) ? Number(raw) : 0;
  const valid = n > 0 && n <= max;
  return (
    <section className="space-y-3 py-4 first:pt-0">
      <div className="flex items-center justify-between gap-2">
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
        <Amount item={pair.goldId} value={data.items[pair.goldId]!} named />
      </div>
      <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] rounded-xl bg-[var(--surface-tinted)] py-2.5 text-center">
        {[
          ["已核实开启", stats ? fmt(stats.opened) : "—"],
          ["开出金道具", stats ? fmt(stats.gold) : "—"],
          [
            "实际出金率",
            stats?.opened ? ((100 * stats.gold) / stats.opened).toFixed(2) + "%" : "—",
          ],
        ].map(([text, value]) => (
          <div key={text}>
            <p className="text-[12px] text-[var(--ink-secondary)]">{text}</p>
            <strong className="text-[16px] tabular-nums">{value}</strong>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          开启数量
          <input
            value={raw}
            disabled={disabled || !max}
            onChange={(e) => change(e.target.value)}
            maxLength={4}
            aria-label={pair.name + "开启数量"}
            inputMode="numeric"
            placeholder={max ? "1–" + max : "0"}
            className="h-9 w-20 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-center font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
          />
        </label>
        {[5, 30].map((k) => (
          <Button
            key={k}
            size="sm"
            variant="secondary"
            disabled={disabled || k > max}
            onClick={() => change(String(k))}
          >
            {k} 个
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !max}
          onClick={() => change(String(max))}
        >
          {available > max ? "最多" : "全部"}
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={disabled || !valid}
          onClick={() => review({ task: "pack", kind, count: n })}
        >
          核对开启
        </Button>
      </div>
      {raw && !valid ? (
        <p role="alert" className="text-[var(--status-warn)]">
          请输入 1 到 {fmt(max)} 的整数。
        </p>
      ) : (
        <GoldPreview
          kind={kind}
          count={valid ? n : available}
          label={
            valid ? "本次 " + n + " 个 · " + Math.ceil(n / SNOW_PACK_BATCH) + " 批" : "全部库存"
          }
        />
      )}
    </section>
  );
}
export function PackPanel({ totals, ...props }: SpendProps & { totals?: SnowTotals }) {
  return (
    <div className="text-[13px]">
      <p className="mb-4 text-[12px] leading-5 text-[var(--ink-secondary)]">
        每 5 个保底 1 个，预估按游戏标注的 25% 计算。实际出金率按本窗口核实的金道具数 ÷
        开启数计算。每批最多 30 个，最后一批按余量开启。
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
                已开 {fmt(v.opened)} · 出金 {fmt(v.gold)} ·{" "}
                {v.opened ? ((100 * v.gold) / v.opened).toFixed(2) + "%" : "暂无样本"}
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
        按本期全部已核实记录汇总，排除武将碎片。
        {missingReceipts > 0 && "有 " + missingReceipts + " 笔未返回奖励明细。"}
      </p>
    </section>
  );
}
