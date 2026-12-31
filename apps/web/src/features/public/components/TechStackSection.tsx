import type { LucideIcon } from "lucide-react";
import {
  Cpu,
  Database,
  Lock,
  Radio,
  Sparkles,
  Workflow,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { RIBBON_STACK, TECH_GROUPS } from "../techStackData";
import { RevealOnScroll } from "./RevealOnScroll";
import { SpotlightCard } from "./SpotlightCard";

function TechGlyph({
  logoSrc,
  invertLogo,
  icon: FallbackIcon,
  color,
  size = "md",
}: {
  logoSrc?: string;
  invertLogo?: boolean;
  icon?: LucideIcon;
  color: string;
  size?: "sm" | "md";
}) {
  if (size === "sm") {
    if (logoSrc) {
      return (
        <img
          src={logoSrc}
          alt=""
          aria-hidden="true"
          width={14}
          height={14}
          loading="lazy"
          className={cn(
            "h-3.5 w-3.5 shrink-0 object-contain",
            invertLogo && "brightness-0 invert"
          )}
        />
      );
    }
    const Icon = FallbackIcon ?? Cpu;
    return (
      <Icon
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0"
        style={{ color }}
      />
    );
  }

  return (
    <div
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.09] bg-white/[0.04] transition-[transform,border-color,background-color] duration-150 group-hover/item:scale-105 group-hover/item:border-white/20 group-hover/item:bg-white/[0.08]"
      style={{
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.06), 0 0 18px -8px ${color}`,
      }}
    >
      {logoSrc ? (
        <img
          src={logoSrc}
          alt=""
          aria-hidden="true"
          width={18}
          height={18}
          loading="lazy"
          className={cn(
            "h-[18px] w-[18px] object-contain",
            invertLogo && "brightness-0 invert"
          )}
        />
      ) : (
        (() => {
          const Icon = FallbackIcon ?? Cpu;
          return (
            <Icon
              aria-hidden="true"
              className="h-[17px] w-[17px]"
              style={{ color }}
            />
          );
        })()
      )}
    </div>
  );
}

export function TechStackSection() {
  return (
    <section
      id="tech-stack"
      className="relative mx-auto max-w-[1180px] scroll-mt-24 px-4 py-20 sm:px-6 sm:py-24"
    >
      <div className="mb-10 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 font-mono text-[12px] text-emerald-300">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>PRODUCTION TECH STACK · VERIFIED FROM PACKAGE.JSON</span>
          </div>
          <h2 className="text-[28px] font-bold tracking-[-0.03em] text-white sm:text-[38px] sm:leading-[44px]">
            现代全栈 TypeScript 技术底座
          </h2>
          <p className="text-[15px] leading-7 text-slate-400">
            彻底告别历史胶水层与冗余构建链路，统一收敛至 Node.js 24 + npm
            Workspaces 驱动的强类型工程体系。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] text-slate-300">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1">
            <img
              src="/icons/tech/nodejs-icon.svg"
              alt=""
              aria-hidden="true"
              width={14}
              height={14}
              className="h-3.5 w-3.5 object-contain"
            />
            Node &gt;=24
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1">
            <Database className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            Drizzle + SQLite
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1">
            <Radio className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            BON + WS
          </span>
        </div>
      </div>

      {/* Smooth masked marquee strip with authentic icons */}
      <div
        className="xyzw-marquee-shell relative mb-8 overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.02] py-3"
        style={{
          maskImage:
            "linear-gradient(to right, transparent, black 8%, black 92%, transparent)",
          WebkitMaskImage:
            "linear-gradient(to right, transparent, black 8%, black 92%, transparent)",
        }}
      >
        <div className="xyzw-marquee-track flex w-max items-center gap-2.5">
          {[...RIBBON_STACK, ...RIBBON_STACK].map((item, idx) => (
            <span
              key={`${item.label}-${idx}`}
              className="inline-flex shrink-0 items-center gap-2 rounded-full border border-white/[0.09] bg-[#0b1220] px-3.5 py-1.5 font-mono text-[12px] text-slate-200"
            >
              <TechGlyph
                logoSrc={item.logoSrc}
                invertLogo={item.invertLogo}
                icon={item.icon}
                color={item.color}
                size="sm"
              />
              {item.label}
            </span>
          ))}
        </div>
      </div>

      {/* 3-Column Spotlight Tech Matrix */}
      <div className="grid gap-5 lg:grid-cols-3">
        {TECH_GROUPS.map((group, idx) => {
          const Icon = group.icon;
          return (
            <RevealOnScroll key={group.category} delayMs={idx * 85}>
              <SpotlightCard className="h-full p-6">
                <div className="flex h-full flex-col gap-5">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05]">
                          <Icon
                            className={`h-4 w-4 ${group.accent}`}
                            aria-hidden="true"
                          />
                        </div>
                        <h3 className="text-[17px] font-semibold text-white">
                          {group.category}
                        </h3>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">
                        {group.workspace}
                      </span>
                    </div>

                    <p className="text-[13px] leading-6 text-slate-400">
                      {group.summary}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                    {group.items.map((tech) => (
                      <div
                        key={tech.name}
                        className="group/item flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/35 px-3 py-2.5 transition-[border-color,background-color,transform] duration-150 hover:translate-x-0.5 hover:border-white/[0.16] hover:bg-white/[0.045]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <TechGlyph
                            logoSrc={tech.logoSrc}
                            invertLogo={tech.invertLogo}
                            icon={tech.icon}
                            color={tech.color}
                            size="md"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-semibold text-white">
                              {tech.name}
                            </div>
                            <div className="truncate text-[11px] text-slate-400">
                              {tech.role}
                            </div>
                          </div>
                        </div>

                        <span className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
                          {tech.version}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </SpotlightCard>
            </RevealOnScroll>
          );
        })}
      </div>

      {/* Bottom Engineering Highlight Strip */}
      <div className="mt-5 grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: Workflow,
            title: "零胶水层 Monorepo",
            desc: "前后端与契约同仓构建，一键 npm run typecheck / build / test。",
          },
          {
            icon: Lock,
            title: "全默认安全基线",
            desc: "写操作默认强制 Cookie + CSRF 校验，敏感接口限流并记录审计日志。",
          },
          {
            icon: Cpu,
            title: "协议彻底服务端化",
            desc: "前端体积轻量化，BON 编解码与 WebSocket 队列全部在后端可控运行。",
          },
        ].map(({ icon: Icon, title, desc }) => (
          <div
            key={title}
            className="flex items-start gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4"
          >
            <Icon
              className="mt-0.5 h-4 w-4 shrink-0 text-sky-400"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <div className="text-[14px] font-semibold text-white">{title}</div>
              <p className="text-[12px] leading-5 text-slate-400">{desc}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
