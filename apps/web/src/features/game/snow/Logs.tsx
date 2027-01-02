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

function LogAction({ log }: { log: SnowLog }) {
  if (log.claim)
    return (
      <span className="font-semibold">
        领取{log.claim.track === "snow" ? "雪山" : "星愿"}悬赏 · {snowTaskNames[log.claim.task]}第{" "}
        {log.claim.tier} 档
      </span>
    );
  const verb = !log.confirmed
    ? "请求"
    : log.key === "globe" || log.key === "bottle"
      ? "开启"
      : log.key === "jar"
        ? "收取"
        : log.key === "box-points"
          ? "兑换"
          : "消耗";
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {verb}
      <Amount item={log.key} value={log.count} named />
    </span>
  );
}

function LogState({ log }: { log: SnowLog }) {
  return (
    <b className={log.confirmed ? "text-[var(--status-ok)]" : "text-[var(--status-warn)]"}>
      {log.confirmed
        ? log.claim?.readbackAt || log.packReadback
          ? "回查已到账"
          : "已核实"
        : log.rejectedCode
          ? log.rejectedCode === 400122
            ? "箱数不符，未扣除"
            : "限速拒绝，未扣除"
          : "待核对"}
    </b>
  );
}

function LogRewards({ log }: { log: SnowLog }) {
  if (!log.confirmed && !log.rewards?.length)
    return <span>未收到可核实的奖励回包，请刷新核对库存。不要重复发送。</span>;
  if (log.packReadback && !log.rewards?.length)
    return <span>已核实扣量，未观察到可列出的资源增量。</span>;
  return <Gains rewards={log.rewards} hiddenFragments={log.hiddenFragments} />;
}

export function RecentLogs({ logs }: { logs: SnowLog[] }) {
  return (
    <section
      role="log"
      aria-label="最近消耗与收获"
      aria-live="polite"
      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[12px]"
    >
      {!logs.length ? (
        <p className="flex items-center gap-2 py-2 text-[var(--ink-muted)]">
          <ScrollText size={15} /> 暂无消耗记录
        </p>
      ) : (
        <ol
          key={logs[0]!.id}
          className="max-h-28 divide-y divide-[var(--border-subtle)] overflow-y-auto"
        >
          {logs.slice(0, 3).map((log) => (
            <li key={log.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <time className="tabular-nums text-[var(--ink-muted)]" dateTime={log.createdAt}>
                {time(log.createdAt)}
              </time>
              <LogAction log={log} />
              {log.confirmed && (
                <div className="flex min-w-0 flex-1 basis-52 items-center gap-2 max-sm:order-last max-sm:basis-full">
                  <span className="shrink-0 text-[var(--ink-secondary)]">获得</span>
                  <LogRewards log={log} />
                </div>
              )}
              <span className="ml-auto whitespace-nowrap">
                <LogState log={log} />
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Logs({ logs }: { logs: SnowLog[] }) {
  return (
    <section className="text-[13px]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">本期消耗与收获</h3>
        <span className="text-[12px] text-[var(--ink-secondary)]">最近 50 条 · 不含武将碎片</span>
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
              <LogAction log={log} />
              <LogState log={log} />
            </div>
            {log.rejectedCode ? (
              <p className="text-[12px] text-[var(--ink-secondary)]">
                错误码 {log.rejectedCode} · 库存与进度无变化
              </p>
            ) : (
              <div className="flex items-start gap-3 rounded-xl bg-[var(--surface-tinted)] p-3">
                <span className="shrink-0 text-[var(--ink-secondary)]">
                  {log.confirmed ? "获得" : "回包"}
                </span>
                <LogRewards log={log} />
              </div>
            )}
            {log.packReadback?.partial && (
              <p className="text-[12px] text-[var(--ink-secondary)]">
                按库存差值回查（不含武将碎片）
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
