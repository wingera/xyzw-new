import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Search } from "lucide-react";
import { cn } from "@/lib/cn";

const PAGE_SIZE = 100;
const MAX_MATCH_SCAN_NODES = 25_000;

type ExpandPreset = "default" | "all" | "root";

interface H5DebugJsonTreeProps {
  value: unknown;
  resetKey: string;
}

function isBranch(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === "object";
}

function valueContainsQuery(
  value: unknown,
  query: string,
  budget: { left: number },
): boolean {
  if (!query || budget.left <= 0) return false;
  budget.left -= 1;
  if (value === null || value === undefined) {
    return "null".includes(query);
  }
  if (typeof value === "string") {
    return value.toLowerCase().includes(query);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).toLowerCase().includes(query);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (valueContainsQuery(item, query, budget)) return true;
      if (budget.left <= 0) return false;
    }
    return false;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.toLowerCase().includes(query)) return true;
      if (valueContainsQuery(v, query, budget)) return true;
      if (budget.left <= 0) return false;
    }
  }
  return false;
}

function countTreeMatches(
  value: unknown,
  query: string,
  budget: { left: number },
): number {
  if (!query || budget.left <= 0) return 0;
  budget.left -= 1;
  if (value === null || value === undefined) {
    return "null".includes(query) ? 1 : 0;
  }
  if (typeof value === "string") {
    return value.toLowerCase().includes(query) ? 1 : 0;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).toLowerCase().includes(query) ? 1 : 0;
  }
  let hits = 0;
  if (Array.isArray(value)) {
    for (const item of value) {
      hits += countTreeMatches(item, query, budget);
      if (budget.left <= 0) break;
    }
    return hits;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.toLowerCase().includes(query)) hits += 1;
      hits += countTreeMatches(v, query, budget);
      if (budget.left <= 0) break;
    }
  }
  return hits;
}

function renderPrimitive(value: unknown, query: string) {
  if (value === null || value === undefined) {
    return <span className="text-[var(--ink-muted)] italic">null</span>;
  }
  if (typeof value === "boolean") {
    return (
      <span className="text-amber-700 dark:text-amber-300 font-semibold">
        {String(value)}
      </span>
    );
  }
  if (typeof value === "number") {
    return (
      <span className="text-sky-700 dark:text-sky-300 tabular-nums">
        {String(value)}
      </span>
    );
  }
  if (typeof value === "string") {
    if (value === "[REDACTED]") {
      return (
        <span className="rounded bg-rose-500/15 px-1 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
          [REDACTED]
        </span>
      );
    }
    const matched = query.length > 0 && value.toLowerCase().includes(query);
    return (
      <span
        className={cn(
          "text-emerald-700 dark:text-emerald-300 break-all",
          matched && "rounded bg-amber-500/25 px-0.5",
        )}
      >
        {JSON.stringify(value)}
      </span>
    );
  }
  return <span className="text-[var(--ink-primary)]">{String(value)}</span>;
}

interface TreeNodeProps {
  nodeKey: string | null;
  value: unknown;
  path: string;
  depth: number;
  preset: ExpandPreset;
  overrides: Readonly<Record<string, boolean>>;
  onToggle: (path: string, currentlyExpanded: boolean) => void;
  query: string;
  copiedPath: string | null;
  onCopySubtree: (path: string, val: unknown) => void;
}

function JsonTreeNode({
  nodeKey,
  value,
  path,
  depth,
  preset,
  overrides,
  onToggle,
  query,
  copiedPath,
  onCopySubtree,
}: TreeNodeProps) {
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const keyMatched =
    query.length > 0 &&
    nodeKey !== null &&
    nodeKey.toLowerCase().includes(query);

  if (!isBranch(value)) {
    return (
      <div className="flex items-start gap-1 py-[1px] leading-[1.45]">
        <span className="w-3.5 shrink-0" />
        {nodeKey !== null && (
          <span
            className={cn(
              "shrink-0 text-[var(--accent-primary)]",
              keyMatched && "rounded bg-amber-500/25 px-0.5",
            )}
          >
            {JSON.stringify(nodeKey)}
            <span className="text-[var(--ink-muted)]">: </span>
          </span>
        )}
        {renderPrimitive(value, query)}
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries: Array<[string, unknown]> = isArr
    ? value.map((item, idx) => [String(idx), item])
    : Object.entries(value);
  const count = entries.length;
  const openChar = isArr ? "[" : "{";
  const closeChar = isArr ? "]" : "}";

  if (count === 0) {
    return (
      <div className="flex items-start gap-1 py-[1px] leading-[1.45]">
        <span className="w-3.5 shrink-0" />
        {nodeKey !== null && (
          <span
            className={cn(
              "shrink-0 text-[var(--accent-primary)]",
              keyMatched && "rounded bg-amber-500/25 px-0.5",
            )}
          >
            {JSON.stringify(nodeKey)}
            <span className="text-[var(--ink-muted)]">: </span>
          </span>
        )}
        <span className="text-[var(--ink-muted)]">
          {openChar}
          {closeChar}
        </span>
      </div>
    );
  }

  const defaultExpanded =
    preset === "all"
      ? true
      : preset === "root"
        ? depth === 0
        : depth < 2;
  const hasDescendantMatch =
    query.length > 0 &&
    !keyMatched &&
    valueContainsQuery(value, query, { left: 4000 });
  const expanded =
    overrides[path] !== undefined
      ? overrides[path]
      : hasDescendantMatch || defaultExpanded;

  const shownEntries = entries.slice(0, visibleLimit);
  const remaining = count - shownEntries.length;

  return (
    <div className="leading-[1.45]">
      <div className="group flex items-center gap-1 py-[1px] hover:bg-[var(--surface-fill)]/50 rounded px-0.5 -mx-0.5">
        <button
          type="button"
          onClick={() => onToggle(path, expanded)}
          aria-label={expanded ? "折叠节点" : "展开节点"}
          className="inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onToggle(path, expanded)}
          className="inline-flex min-w-0 cursor-pointer items-baseline gap-1 text-left"
        >
          {nodeKey !== null && (
            <span
              className={cn(
                "shrink-0 text-[var(--accent-primary)]",
                keyMatched && "rounded bg-amber-500/25 px-0.5",
              )}
            >
              {JSON.stringify(nodeKey)}
              <span className="text-[var(--ink-muted)]">:</span>
            </span>
          )}
          <span className="text-[var(--ink-secondary)]">{openChar}</span>
          {!expanded && (
            <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
              {isArr ? `${count} items` : `${count} keys`}
            </span>
          )}
          {!expanded && (
            <span className="text-[var(--ink-secondary)]">{closeChar}</span>
          )}
          {expanded && (
            <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
              {isArr ? `(${count})` : `(${count})`}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCopySubtree(path, value);
          }}
          title="复制此节点 JSON"
          className="ml-auto inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-[var(--ink-muted)] opacity-0 transition-opacity hover:bg-[var(--surface-fill)] hover:text-[var(--ink-primary)] group-hover:opacity-100"
        >
          {copiedPath === path ? (
            <>
              <Check className="h-2.5 w-2.5 text-[var(--status-ok)]" />
              <span>已复制</span>
            </>
          ) : (
            <Copy className="h-2.5 w-2.5" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="ml-3 border-l border-[var(--border-subtle)] pl-2.5">
          {shownEntries.map(([childKey, childVal]) => {
            const childPath = `${path}.${childKey}`;
            return (
              <JsonTreeNode
                key={childPath}
                nodeKey={isArr ? `[${childKey}]` : childKey}
                value={childVal}
                path={childPath}
                depth={depth + 1}
                preset={preset}
                overrides={overrides}
                onToggle={onToggle}
                query={query}
                copiedPath={copiedPath}
                onCopySubtree={onCopySubtree}
              />
            );
          })}
          {remaining > 0 && (
            <div className="flex items-center gap-2 py-1 text-[10px]">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                className="cursor-pointer rounded bg-[var(--surface-fill)] px-2 py-0.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                再展开 {Math.min(remaining, PAGE_SIZE)} 项（剩余 {remaining}）
              </button>
              <button
                type="button"
                onClick={() => setVisibleLimit(count)}
                className="cursor-pointer rounded bg-[var(--surface-fill)] px-2 py-0.5 text-[var(--accent-primary)] hover:underline"
              >
                全部展开 ({count})
              </button>
            </div>
          )}
          <div className="text-[var(--ink-secondary)]">{closeChar}</div>
        </div>
      )}
    </div>
  );
}

export function H5DebugJsonTree({ value, resetKey }: H5DebugJsonTreeProps) {
  const [stateKey, setStateKey] = useState(resetKey);
  const [preset, setPreset] = useState<ExpandPreset>("default");
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  if (stateKey !== resetKey) {
    setStateKey(resetKey);
    setPreset("default");
    setOverrides({});
  }

  const normalizedQuery = query.trim().toLowerCase();
  const matchCount = useMemo(() => {
    if (!normalizedQuery) return 0;
    return countTreeMatches(value, normalizedQuery, {
      left: MAX_MATCH_SCAN_NODES,
    });
  }, [value, normalizedQuery]);

  const handleToggle = (path: string, currentlyExpanded: boolean) => {
    setOverrides((prev) => ({ ...prev, [path]: !currentlyExpanded }));
  };

  const handleApplyPreset = (next: ExpandPreset) => {
    setPreset(next);
    setOverrides({});
  };

  const handleCopySubtree = async (path: string, subtree: unknown) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(subtree, null, 2));
      setCopiedPath(path);
      window.setTimeout(() => {
        setCopiedPath((cur) => (cur === path ? null : cur));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts.
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="relative flex-1 min-w-[140px]">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="在当前树中定位字段或值…"
            className="h-7 w-full rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] pl-7 pr-14 font-mono text-[11px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
          {normalizedQuery && (
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
              {matchCount} 处
            </span>
          )}
        </div>

        <div className="inline-flex rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-[10px]">
          {(
            [
              { id: "default", label: "2层" },
              { id: "all", label: "全展开" },
              { id: "root", label: "收起" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleApplyPreset(opt.id)}
              className={cn(
                "cursor-pointer rounded-[5px] px-2 py-0.5 transition-colors",
                preset === opt.id && Object.keys(overrides).length === 0
                  ? "bg-[var(--accent-primary)] text-white"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-[260px] flex-1 overflow-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2.5 font-mono text-[11px]">
        <JsonTreeNode
          nodeKey={null}
          value={value}
          path="$"
          depth={0}
          preset={preset}
          overrides={overrides}
          onToggle={handleToggle}
          query={normalizedQuery}
          copiedPath={copiedPath}
          onCopySubtree={handleCopySubtree}
        />
      </div>
    </div>
  );
}
