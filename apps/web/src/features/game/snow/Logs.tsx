import { ScrollText } from "lucide-react";
import { snowTaskNames, type SnowLog } from "@xyzw/contracts";
import { Amount, Gains } from "./Item";

const time = (stamp: string) =>
  new Date(stamp).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

export function Logs({ logs }: { logs: SnowLog[] }) {
  return (
    <section className="text-[13px]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">本期消耗与收获</h3>
        <span className="text-[12px] text-[var(--ink-secondary)]">最近 50 条 · 已排除武将碎片</span>
      </div>
      {!logs.length && (
        <div className="grid justify-items-center gap-2 py-9 text-[var(--ink-secondary)]">
          <ScrollText size={26} />
          还没有消耗记录
        </div>
      )}
      <ol className="divide-y divide-[var(--border-subtle)]">
        {logs.map((log) => (
          <li key={log.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <time className="mr-1 text-[12px] tabular-nums text-[var(--ink-secondary)]">
                {new Date(log.createdAt).toLocaleDateString("zh-CN", {
                  month: "numeric",
                  day: "numeric",
                  timeZone: "Asia/Shanghai",
                })}{" "}
                {time(log.createdAt)}
              </time>
              {log.claim ? (
                <span className="font-semibold">
                  领取{log.claim.track === "snow" ? "雪山" : "星愿"}悬赏 ·{" "}
                  {snowTaskNames[log.claim.task]}第 {log.claim.tier} 档
                </span>
              ) : (
                <>
                  {log.confirmed
                    ? log.key === "globe" || log.key === "bottle"
                      ? "开启"
                      : log.key === "jar"
                        ? "收取"
                        : log.key === "box-points"
                          ? "兑换"
                          : "消耗"
                    : "请求"}
                  <Amount item={log.key} value={log.count} named />
                </>
              )}
              <b
                className={log.confirmed ? "text-[var(--status-ok)]" : "text-[var(--status-warn)]"}
              >
                {log.confirmed
                  ? log.claim?.readbackAt
                    ? "回查已到账"
                    : "已核实"
                  : log.rejectedCode
                    ? "限速拒绝，未扣除"
                    : "待核对"}
              </b>
            </div>
            {log.rejectedCode ? (
              <p className="text-[12px] text-[var(--ink-secondary)]">
                错误码 {log.rejectedCode} · 已核对库存和进度，均无变化。
              </p>
            ) : (
              <div className="flex items-start gap-3 rounded-xl bg-[var(--surface-tinted)] p-3">
                <span className="shrink-0 text-[var(--ink-secondary)]">
                  {log.confirmed ? "获得" : "回包"}
                </span>
                <Gains rewards={log.rewards} hiddenFragments={log.hiddenFragments} />
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
