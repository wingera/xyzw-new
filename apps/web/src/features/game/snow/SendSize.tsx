import { snowSteps, type SnowPlan } from "@xyzw/contracts";
import { fmt, itemInfo } from "./Item";

export function SendSize<T extends number>({
  label,
  value,
  choices,
  change,
}: {
  label: string;
  value: T;
  choices: readonly T[];
  change: (n: T) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-secondary)]">
      每条
      <select
        aria-label={label + "每条发送数量"}
        value={value}
        onChange={(e) => {
          const next = choices.find((n) => n === Number(e.target.value));
          if (next !== undefined) change(next);
        }}
        className="h-9 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-[13px] font-semibold tabular-nums text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
      >
        {choices.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SendBreakdown({ plan }: { plan: SnowPlan }) {
  if (plan.task === "jar" || plan.task === "claim" || plan.task === "pack") return null;
  const steps = snowSteps(plan);
  const groups = new Map<(typeof steps)[number]["key"], Map<number, number>>();
  for (const step of steps) {
    if (step.key === "box-points") continue;
    let amounts = groups.get(step.key);
    if (!amounts) {
      amounts = new Map();
      groups.set(step.key, amounts);
    }
    amounts.set(step.count, (amounts.get(step.count) ?? 0) + 1);
  }
  return (
    <div className="space-y-1 text-[12px] leading-5 text-[var(--ink-secondary)]">
      {[...groups].map(([key, amounts]) => {
        const unit = key === "gold-fishing-rod" ? "根" : key === "recruit-token" ? "枚" : "个";
        return (
          <p key={key}>
            {itemInfo(key).label} ·{" "}
            {[...amounts]
              .map(([count, times]) => fmt(count) + unit + " × " + fmt(times) + " 条")
              .join(" + ")}
          </p>
        );
      })}
    </div>
  );
}
