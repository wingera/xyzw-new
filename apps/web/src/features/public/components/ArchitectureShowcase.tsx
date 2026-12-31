import { useState } from "react";
import { Boxes, Cpu, FileCode2, Globe, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/cn";
import { RevealOnScroll } from "./RevealOnScroll";
import { SpotlightCard } from "./SpotlightCard";

interface ArchitectureShowcaseProps {
  paused?: boolean;
}

type NodeId = "web" | "contracts" | "api" | "protocol";

interface ArchNode {
  id: NodeId;
  pkg: string;
  path: string;
  title: string;
  subtitle: string;
  accent: string;
  ring: string;
  badgeBg: string;
  icon: typeof Globe;
  bullets: string[];
  stackTags: string[];
}

const ARCH_NODE_MAP: Record<NodeId, ArchNode> = {
  web: {
    id: "web",
    pkg: "@xyzw/web",
    path: "apps/web",
    title: "React 19 前端工作台",
    subtitle: "Feature-First 业务域内聚 + 零协议泄露",
    accent: "text-sky-300",
    ring: "border-sky-400/50 bg-sky-500/10",
    badgeBg: "bg-sky-500/15 text-sky-300 border-sky-400/30",
    icon: Globe,
    bullets: [
      "Vite 8 + Tailwind CSS v4 + Radix Primitives 打造极速响应界面",
      "TanStack Query v5 + Zustand v5 清晰拆分服务端与客户端状态",
      "严禁打包原始协议文件，全部请求经统一 Cookie + CSRF 客户端发出",
    ],
    stackTags: [
      "React 19.3",
      "Vite 8.4",
      "Tailwind v4",
      "React Router 7",
      "TanStack Query 5",
    ],
  },
  contracts: {
    id: "contracts",
    pkg: "@xyzw/contracts",
    path: "packages/contracts",
    title: "Contract-First 跨端契约",
    subtitle: "前后端唯一 Zod v4 类型与 OpenAPI 源",
    accent: "text-cyan-300",
    ring: "border-cyan-400/50 bg-cyan-500/10",
    badgeBg: "bg-cyan-500/15 text-cyan-300 border-cyan-400/30",
    icon: FileCode2,
    bullets: [
      "统一 HTTP 请求/响应 Schema、错误码枚举与 WebSocket 事件结构",
      "前后端共同导入 @xyzw/contracts，彻底消灭重复手写接口类型",
      "自动驱动 Fastify Zod Type Provider 与 OpenAPI 3.1 规范输出",
    ],
    stackTags: ["Zod v4", "TypeScript 7.1 Strict", "OpenAPI 3.1", "WS Events"],
  },
  api: {
    id: "api",
    pkg: "@xyzw/api",
    path: "apps/api",
    title: "Fastify 5 安全服务引擎",
    subtitle: "全链路严格校验、定时调度与实时广播",
    accent: "text-emerald-300",
    ring: "border-emerald-400/50 bg-emerald-500/10",
    badgeBg: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30",
    icon: Cpu,
    bullets: [
      "Drizzle ORM + better-sqlite3 默认开箱即用，结构兼容 PostgreSQL",
      "Argon2 密码哈希、HttpOnly Cookie、CSRF 双检、TOTP MFA 与限流审计",
      "node-cron 防重入调度队列 + @fastify/websocket 实时推送运行状态",
    ],
    stackTags: ["Node.js 24", "Fastify 5.12", "Drizzle 0.45", "Sharp 0.35", "Argon2", "Pino 10.4"],
  },
  protocol: {
    id: "protocol",
    pkg: "@xyzw/protocol",
    path: "packages/protocol",
    title: "纯 TS 服务端游戏协议层",
    subtitle: "独立收敛 BON / LZ4 / WS 握手与指令注册表",
    accent: "text-amber-300",
    ring: "border-amber-400/50 bg-amber-500/10",
    badgeBg: "bg-amber-500/15 text-amber-300 border-amber-400/30",
    icon: Boxes,
    bullets: [
      "彻底清除历史 13MB 混淆脚本，重写为可测强类型 TypeScript 协议包",
      "内置 BON 二进制读写器、Int64 处理与带安全上限校验的 LZ4 解压",
      "实现 @xyzw/shared GameProtocolAdapter 抽象，仅由服务端安全消费",
    ],
    stackTags: ["BON Codec", "LZ4 Safe Inflate", "ws 8.23", "Adapter Pattern"],
  },
};

const ARCH_NODE_ORDER: NodeId[] = ["web", "contracts", "api", "protocol"];
const ARCH_NODES: ArchNode[] = ARCH_NODE_ORDER.map((id) => ARCH_NODE_MAP[id]);

export function ArchitectureShowcase({
  paused = false,
}: ArchitectureShowcaseProps) {
  const [selectedId, setSelectedId] = useState<NodeId>("web");
  const active = ARCH_NODE_MAP[selectedId];

  return (
    <section
      id="architecture"
      className="relative mx-auto max-w-[1180px] scroll-mt-24 px-4 py-20 sm:px-6 sm:py-24"
    >
      <RevealOnScroll>
        <div className="mb-10 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 font-mono text-[12px] text-sky-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>MONOREPO ARCHITECTURE · NPM WORKSPACES</span>
            </div>
            <h2 className="text-[28px] font-bold tracking-[-0.03em] text-white sm:text-[38px] sm:leading-[44px]">
              从浏览器到游戏协议的清晰四层链路
            </h2>
            <p className="text-[15px] leading-7 text-slate-400">
              点击任意层级查看模块职责与边界约束。所有跨端通信由{" "}
              <code className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[13px] text-sky-200">
                @xyzw/contracts
              </code>{" "}
              强类型锁定，服务端协议与凭证永不暴露至前端。
            </p>
          </div>

          <div className="font-mono text-[12px] text-slate-400">
            5 Workspaces · TypeScript 7.1 Strict
          </div>
        </div>
      </RevealOnScroll>

      {/* Interactive Signal Flow Pipeline */}
      <RevealOnScroll delayMs={90}>
        <SpotlightCard className="p-5 sm:p-8">
          <div className="relative">
            {/* Desktop animated SVG bus lines with travelling signal packets */}
            <svg
              aria-hidden="true"
              viewBox="0 0 1000 64"
              preserveAspectRatio="none"
              className="pointer-events-none mb-2 hidden h-10 w-full lg:block"
            >
              <defs>
                <linearGradient
                  id="xyzwBusGrad"
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="0%"
                >
                  <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.85" />
                  <stop offset="50%" stopColor="#34d399" stopOpacity="0.9" />
                  <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.9" />
                </linearGradient>
                <filter id="xyzwPacketGlow">
                  <feGaussianBlur stdDeviation="2.5" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              <path
                d="M 125 32 L 875 32"
                stroke="rgba(148,163,184,0.18)"
                strokeWidth="2"
                fill="none"
              />
              <path
                d="M 125 32 L 875 32"
                stroke="url(#xyzwBusGrad)"
                strokeWidth="2.5"
                strokeLinecap="round"
                fill="none"
                className="xyzw-flow-line"
              />
              {!paused && (
                <>
                  <circle
                    r="4.5"
                    fill="#7dd3fc"
                    filter="url(#xyzwPacketGlow)"
                  >
                    <animateMotion
                      dur="3.4s"
                      repeatCount="indefinite"
                      path="M 125 32 L 875 32"
                    />
                  </circle>
                  <circle
                    r="3.8"
                    fill="#fbbf24"
                    filter="url(#xyzwPacketGlow)"
                  >
                    <animateMotion
                      dur="4.2s"
                      begin="1.1s"
                      repeatCount="indefinite"
                      path="M 875 32 L 125 32"
                    />
                  </circle>
                </>
              )}
              {[125, 375, 625, 875].map((cx, index) => {
                const node = ARCH_NODES[index];
                const isSelected = node?.id === selectedId;
                return (
                  <g key={cx}>
                    {isSelected && (
                      <circle
                        cx={cx}
                        cy="32"
                        r="13"
                        fill="rgba(56,189,248,0.18)"
                      />
                    )}
                    <circle
                      cx={cx}
                      cy="32"
                      r={isSelected ? 7.5 : 5}
                      fill={isSelected ? "#38bdf8" : "#0f172a"}
                      stroke={isSelected ? "#e0f2fe" : "rgba(148,163,184,0.5)"}
                      strokeWidth="2"
                    />
                  </g>
                );
              })}
            </svg>

          {/* Selectable Layer Cards */}
          <div
            role="tablist"
            aria-label="Monorepo 架构层级"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            {ARCH_NODES.map((node) => {
              const Icon = node.icon;
              const isSelected = node.id === selectedId;
              return (
                <button
                  key={node.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setSelectedId(node.id)}
                  className={cn(
                    "group flex cursor-pointer flex-col items-start gap-3 rounded-2xl border p-4 text-left transition-[border-color,background-color,transform] duration-150 ease-out active:scale-[0.985]",
                    isSelected
                      ? node.ring
                      : "border-white/[0.08] bg-white/[0.025] hover:border-white/20 hover:bg-white/[0.05]"
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div
                      className={cn(
                        "flex h-9 w-9 items-center justify-center rounded-xl border",
                        isSelected
                          ? node.badgeBg
                          : "border-white/10 bg-white/[0.04] text-slate-300"
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {node.path}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <div
                      className={cn(
                        "font-mono text-[12px] font-semibold",
                        isSelected ? node.accent : "text-slate-300"
                      )}
                    >
                      {node.pkg}
                    </div>
                    <div className="text-[15px] font-semibold text-white">
                      {node.title}
                    </div>
                    <p className="text-[12px] leading-5 text-slate-400">
                      {node.subtitle}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Detail Inspector Panel */}
          <div className="mt-5 grid gap-5 rounded-2xl border border-white/[0.08] bg-black/45 p-5 lg:grid-cols-[1.2fr_0.8fr]">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={cn(
                    "inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium",
                    active.badgeBg
                  )}
                >
                  {active.pkg}
                </span>
                <span className="font-mono text-[12px] text-slate-400">
                  {active.path}/src/**
                </span>
              </div>

              <ul className="space-y-2 text-[14px] leading-6 text-slate-200">
                {active.bullets.map((bullet) => (
                  <li key={bullet} className="flex items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400"
                    />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
              <div className="text-[12px] font-medium text-slate-400">
                核心依赖与运行时能力
              </div>
              <div className="flex flex-wrap gap-2">
                {active.stackTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[12px] text-slate-200"
                  >
                    {tag}
                  </span>
                ))}
              </div>
              <div className="border-t border-white/[0.07] pt-3 font-mono text-[11px] text-slate-400">
                边界铁律：@xyzw/shared 与 @xyzw/contracts 跨端共享；packages/protocol 仅由 apps/api 依赖，前端零引入。
              </div>
            </div>
          </div>
          </div>
        </SpotlightCard>
      </RevealOnScroll>
    </section>
  );
}
