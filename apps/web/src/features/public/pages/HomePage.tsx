import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Gamepad2,
  KeyRound,
  Pause,
  Play,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { SystemHealth } from "@xyzw/contracts";
import { BrandMark } from "@/components/ui/BrandMark";
import { apiFetch } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ArchitectureShowcase } from "../components/ArchitectureShowcase";
import { HeroShaderCanvas } from "../components/HeroShaderCanvas";
import { RevealOnScroll } from "../components/RevealOnScroll";
import { ScrollProgressBar } from "../components/ScrollProgressBar";
import { SpotlightCard } from "../components/SpotlightCard";
import { TechStackSection } from "../components/TechStackSection";
import { WorkbenchPreview } from "../components/WorkbenchPreview";

const GITHUB_REPO_URL = "https://github.com/wingera/xyzw-new";
const CLONE_COMMAND = "git clone https://github.com/wingera/xyzw-new.git";

const CORE_CAPABILITIES = [
  {
    title: "加密角色凭证库",
    tag: "AES-256-GCM",
    description:
      "多区服角色凭证集中托管，支持 BIN 数据包解析、拖拽排序与脱敏快照一键备份恢复，明文永不落盘。",
    to: "/workspace/tokens",
    icon: KeyRound,
    accent: "text-sky-300",
    glow: "from-sky-500/20 to-cyan-500/5",
    metrics: ["密文存储", "BIN 仓库", "快照还原"],
  },
  {
    title: "自动化任务与 Cron 调度",
    tag: "NODE-CRON + WS",
    description:
      "10 大业务分类精细开关、多角色批量同步配置、受控防重入定时队列，配合 WebSocket 实时追踪每条执行日志。",
    to: "/workspace/task-control",
    icon: Clock,
    accent: "text-emerald-300",
    glow: "from-emerald-500/20 to-teal-500/5",
    metrics: ["10 大分类", "批量同步", "实时日志流"],
  },
  {
    title: "游戏战术中心与 H5 协同",
    tag: "BON / LZ4",
    description:
      "聚合云端阵容助手、推图与爬塔策略、盐场态势快照及月度战报分析，角色卡片内直接拉起 H5 工作窗口。",
    to: "/workspace/game",
    icon: Gamepad2,
    accent: "text-amber-300",
    glow: "from-amber-500/20 to-orange-500/5",
    metrics: ["战报拆解", "阵容助手", "盐场态势"],
  },
  {
    title: "零信任账号与会话防护",
    tag: "ARGON2 + TOTP",
    description:
      "全站默认 HttpOnly Cookie、CSRF 双检与敏感接口限流，提供 TOTP 二次验证、一次性恢复码及多端会话一键吊销。",
    to: "/workspace/account",
    icon: ShieldCheck,
    accent: "text-cyan-300",
    glow: "from-cyan-500/20 to-sky-500/5",
    metrics: ["TOTP MFA", "CSRF 双检", "审计日志"],
  },
];

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

export function HomePage() {
  const [motionPaused, setMotionPaused] = useState(false);
  const [copiedClone, setCopiedClone] = useState(false);

  const healthQuery = useQuery({
    queryKey: queryKeys.systemHealth,
    queryFn: () => apiFetch<SystemHealth>("/api/v1/system/health"),
    retry: false,
  });

  const apiVersion = healthQuery.data?.version ?? "3.0.0";
  const apiOnline = healthQuery.isSuccess;

  const handleCopyClone = async () => {
    try {
      await navigator.clipboard.writeText(CLONE_COMMAND);
      setCopiedClone(true);
      window.setTimeout(() => setCopiedClone(false), 2000);
    } catch {
      setCopiedClone(false);
    }
  };

  return (
    <div
      className="xyzw-stage relative overflow-x-clip"
      data-motion-paused={motionPaused ? "true" : "false"}
    >
      <ScrollProgressBar />

      {/* HERO STAGE — Volumetric WebGL GLSL Shader + Interactive Workbench */}
      <section className="relative flex min-h-svh flex-col justify-center pt-24 pb-20 sm:pt-28 sm:pb-24">
        <HeroShaderCanvas paused={motionPaused} />

        {/* Subtle ambient floating light orbs */}
        <div
          aria-hidden="true"
          className="xyzw-orb-float pointer-events-none absolute top-28 left-[8%] h-48 w-48 rounded-full bg-sky-500/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="xyzw-orb-float pointer-events-none absolute top-44 right-[9%] h-44 w-44 rounded-full bg-amber-500/12 blur-3xl"
          style={{ animationDelay: "1.8s" }}
        />

        <div className="relative z-10 mx-auto w-full max-w-[1180px] px-4 sm:px-6">
          <div className="mx-auto max-w-[820px] text-center">
            {/* Version & Open-Source Status Pill */}
            <div
              className="xyzw-hero-enter inline-flex flex-wrap items-center justify-center gap-2.5 rounded-full border border-white/12 bg-black/45 px-3.5 py-1.5 backdrop-blur-xl"
              style={{ animationDelay: "20ms" }}
            >
              <span className="relative flex h-2 w-2">
                {apiOnline && (
                  <span className="xyzw-status-ring absolute inline-flex h-full w-full rounded-full bg-emerald-400" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    apiOnline ? "bg-emerald-400" : "bg-sky-400"
                  }`}
                />
              </span>
              <span className="font-mono text-[12px] font-medium text-slate-200 tabular-nums">
                XYZW v{apiVersion}
              </span>
              <span className="h-3 w-px bg-white/15" aria-hidden="true" />
              <span className="text-[12px] text-slate-300">
                {apiOnline
                  ? "API 契约在线 · /api/v1"
                  : "React 19 + Fastify 5 + BON 全栈架构"}
              </span>
            </div>

            {/* Hero Display Headline */}
            <h1
              className="xyzw-hero-enter mt-7 text-[36px] font-bold leading-[1.12] tracking-[-0.038em] text-white sm:text-[56px] lg:text-[64px]"
              style={{ animationDelay: "70ms" }}
            >
              <span className="block bg-gradient-to-b from-white via-white to-slate-300 bg-clip-text text-transparent">
                多账号高频运维
              </span>
              <span className="xyzw-gradient-text mt-1 block bg-gradient-to-r from-sky-300 via-cyan-100 to-amber-200 bg-clip-text text-transparent">
                全栈强类型游戏工作台
              </span>
            </h1>

            {/* Concise Value Proposition */}
            <p
              className="xyzw-hero-enter mx-auto mt-5 max-w-[660px] text-[15px] leading-7 text-slate-300 sm:text-[17px] sm:leading-8"
              style={{ animationDelay: "120ms" }}
            >
              彻底重构的 Monorepo 架构：前端零协议残留，服务端收敛 BON / LZ4
              二进制通信、AES-256-GCM 凭证托管与 Cron 受控调度。
            </p>

            {/* Primary Actions (non-duplicated with header) */}
            <div
              className="xyzw-hero-enter mt-8 flex flex-wrap items-center justify-center gap-3.5"
              style={{ animationDelay: "170ms" }}
            >
              <Link
                to="/workspace/tokens"
                className="xyzw-cta-shimmer group inline-flex h-12 items-center gap-2 rounded-full bg-gradient-to-b from-sky-400 to-blue-600 px-7 text-[15px] font-semibold text-white no-underline shadow-[0_0_0_1px_rgba(125,211,252,0.45),0_14px_38px_-10px_rgba(47,140,255,0.8)] transition-[transform,filter,box-shadow] duration-150 ease-out hover:brightness-110 active:scale-[0.97]"
              >
                <span>进入工作台</span>
                <ArrowRight
                  className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>

              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="group inline-flex h-12 items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-6 text-[15px] font-medium text-white no-underline backdrop-blur-md transition-[background-color,border-color,transform] duration-150 ease-out hover:border-sky-400/45 hover:bg-white/[0.11] active:scale-[0.97]"
              >
                <GitHubMark className="h-4 w-4 shrink-0 text-white" />
                <span>查看 GitHub 仓库</span>
                <ArrowUpRight
                  className="h-4 w-4 text-slate-400 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-sky-300"
                  aria-hidden="true"
                />
              </a>
            </div>
          </div>

          {/* Interactive Flagship Workbench Stage */}
          <div
            className="xyzw-hero-enter mt-12 sm:mt-16"
            style={{ animationDelay: "220ms" }}
          >
            <WorkbenchPreview paused={motionPaused} />
          </div>
        </div>
      </section>

      {/* CORE CAPABILITIES BENTO */}
      <section
        id="capabilities"
        className="xyzw-grid-backdrop relative border-y border-white/[0.06] py-20 sm:py-24"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(60% 50% at 50% 0%, rgba(47,140,255,0.12) 0%, rgba(5,7,11,0.94) 72%)",
          }}
        />

        <div className="relative z-10 mx-auto max-w-[1180px] scroll-mt-24 px-4 sm:px-6">
          <RevealOnScroll>
            <div className="mb-10 max-w-2xl space-y-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 font-mono text-[12px] text-sky-300">
                <span>CORE MODULES · ZERO BLOAT</span>
              </div>
              <h2 className="text-[28px] font-bold tracking-[-0.03em] text-white sm:text-[38px] sm:leading-[44px]">
                去繁就简，聚焦四大高频核心域
              </h2>
              <p className="text-[15px] leading-7 text-slate-400">
                移除历史杂乱入口与重复页面，将角色凭证、自动化调度、战术推演与账号安全压缩至最短操作路径。
              </p>
            </div>
          </RevealOnScroll>

          <div className="grid gap-5 md:grid-cols-2">
            {CORE_CAPABILITIES.map((cap, idx) => {
              const Icon = cap.icon;
              return (
                <RevealOnScroll key={cap.title} delayMs={idx * 75}>
                  <Link
                    to={cap.to}
                    className="group block h-full no-underline focus-visible:rounded-[20px]"
                  >
                    <SpotlightCard className="h-full p-6 sm:p-7">
                      <div className="flex h-full flex-col justify-between gap-6">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-3">
                            <div
                              className={`flex h-11 w-11 items-center justify-center rounded-2xl border border-white/12 bg-gradient-to-br transition-transform duration-200 group-hover:scale-110 ${cap.glow}`}
                            >
                              <Icon
                                className={`h-5 w-5 ${cap.accent}`}
                                aria-hidden="true"
                              />
                            </div>
                            <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] font-medium text-slate-300">
                              {cap.tag}
                            </span>
                          </div>

                          <div className="space-y-2">
                            <h3 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-white">
                              <span>{cap.title}</span>
                              <ArrowUpRight
                                className="h-4 w-4 text-slate-500 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-sky-300"
                                aria-hidden="true"
                              />
                            </h3>
                            <p className="text-[14px] leading-6 text-slate-400">
                              {cap.description}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
                          {cap.metrics.map((item) => (
                            <span
                              key={item}
                              className="rounded-lg border border-white/[0.08] bg-black/40 px-2.5 py-1 font-mono text-[11px] text-slate-300"
                            >
                              {item}
                            </span>
                          ))}
                        </div>
                      </div>
                    </SpotlightCard>
                  </Link>
                </RevealOnScroll>
              );
            })}
          </div>
        </div>
      </section>

      {/* MONOREPO ARCHITECTURE SIGNAL FLOW */}
      <ArchitectureShowcase paused={motionPaused} />

      {/* TECH STACK MATRIX */}
      <div className="border-t border-white/[0.06]">
        <TechStackSection />
      </div>

      {/* OPEN SOURCE GITHUB REPOSITORY SPOTLIGHT */}
      <section className="mx-auto max-w-[1180px] px-4 pt-6 pb-20 sm:px-6 sm:pb-24">
        <RevealOnScroll>
          <div className="xyzw-beam-frame xyzw-beam-orbit">
            <div className="relative overflow-hidden rounded-[21px] bg-[#070c15] p-7 sm:p-11">
              <div
                aria-hidden="true"
                className="xyzw-orb-float pointer-events-none absolute -top-24 right-0 h-72 w-72 rounded-full bg-sky-500/15 blur-3xl"
              />
              <div
                aria-hidden="true"
                className="xyzw-orb-float pointer-events-none absolute -bottom-24 left-12 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl"
                style={{ animationDelay: "2.2s" }}
              />

            <div className="relative z-10 grid items-center gap-8 lg:grid-cols-[1.08fr_0.92fr]">
              <div className="min-w-0 space-y-4">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/[0.05] px-3 py-1 font-mono text-[12px] text-slate-200">
                  <GitHubMark className="h-3.5 w-3.5" />
                  <span>OPEN SOURCE REPOSITORY</span>
                </div>

                <h2 className="text-[24px] font-bold tracking-[-0.03em] text-white [text-wrap:balance] sm:text-[34px] sm:leading-[42px]">
                  全仓开源，透明可审计的工程实现
                </h2>

                <p className="max-w-xl text-[14px] leading-7 text-slate-300 sm:text-[15px]">
                  查看完整的前端 React 19 + Vite 8 实现、Fastify 5 后端模块、Zod v4
                  跨端契约与 TypeScript 7.1 服务端游戏协议源码。
                </p>

                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-2 break-all font-mono text-[13px] text-sky-300 underline decoration-sky-400/40 underline-offset-4 transition-colors hover:text-sky-200 sm:text-[14px]"
                >
                  <span>{GITHUB_REPO_URL}</span>
                  <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                </a>
              </div>

              <div className="min-w-0 space-y-3">
                {/* Interactive Clone Command Box */}
                <div className="flex w-full min-w-0 items-center justify-between gap-2 overflow-hidden rounded-2xl border border-white/12 bg-black/60 px-3.5 py-3 font-mono text-[12px] text-slate-200 sm:px-4">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Terminal
                      className="h-4 w-4 shrink-0 text-sky-400"
                      aria-hidden="true"
                    />
                    <code className="block min-w-0 truncate">{CLONE_COMMAND}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyClone()}
                    aria-label="复制 git clone 命令"
                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.06] px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-sky-400/40 hover:bg-white/[0.12] hover:text-white"
                  >
                    {copiedClone ? (
                      <>
                        <Check
                          className="h-3.5 w-3.5 text-emerald-400"
                          aria-hidden="true"
                        />
                        <span className="text-emerald-300">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-slate-950 no-underline transition-[background-color,transform] duration-150 ease-out hover:bg-sky-100 active:scale-[0.97]"
                  >
                    <GitHubMark className="h-4 w-4" />
                    <span>前往 GitHub</span>
                  </a>
                  <Link
                    to="/workspace/tokens"
                    className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-5 text-[14px] font-medium text-white no-underline transition-[background-color,border-color,transform] duration-150 ease-out hover:border-sky-400/45 hover:bg-white/[0.11] active:scale-[0.97]"
                  >
                    <span>启动工作台</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </div>
          </div>
          </div>
        </RevealOnScroll>
      </section>

      {/* MINIMAL ARCHITECTURAL FOOTER + WCAG MOTION CONTROL */}
      <footer className="border-t border-white/[0.08] bg-[#04060a]">
        <div className="mx-auto flex max-w-[1180px] flex-col items-start justify-between gap-4 px-4 py-8 sm:flex-row sm:items-center sm:px-6">
          <div className="flex items-center gap-3">
            <BrandMark size="sm" className="ring-white/15" />
            <div className="text-[13px] text-slate-400">
              <span className="font-semibold text-white">XYZW 控制台</span>
              <span className="mx-2 text-slate-600">/</span>
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-[12px] text-slate-300 no-underline transition-colors hover:text-sky-300"
              >
                github.com/wingera/xyzw-new
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[13px] text-slate-400">
            <Link
              to="/pricing"
              className="no-underline transition-colors hover:text-white"
            >
              方案说明
            </Link>
            <Link
              to="/changelog"
              className="no-underline transition-colors hover:text-white"
            >
              更新日志
            </Link>
            <Link
              to="/login"
              className="no-underline transition-colors hover:text-white"
            >
              登录账号
            </Link>
            <button
              type="button"
              onClick={() => setMotionPaused((prev) => !prev)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 text-[12px] font-medium text-slate-300 transition-colors hover:border-white/25 hover:text-white"
            >
              {motionPaused ? (
                <>
                  <Play className="h-3 w-3 text-sky-400" aria-hidden="true" />
                  <span>恢复动效</span>
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3 text-slate-400" aria-hidden="true" />
                  <span>暂停动效</span>
                </>
              )}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
