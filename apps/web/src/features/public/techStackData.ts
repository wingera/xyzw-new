import type { LucideIcon } from "lucide-react";
import {
  Binary,
  Boxes,
  Clock,
  Cookie,
  Feather,
  FileArchive,
  Fingerprint,
  KeyRound,
  Layers,
  Lock,
  Radio,
  ScrollText,
  Server,
  Shield,
  ShieldCheck,
} from "lucide-react";

export interface TechItem {
  name: string;
  version: string;
  role: string;
  color: string;
  logoSrc?: string;
  invertLogo?: boolean;
  icon?: LucideIcon;
}

export interface TechGroup {
  category: string;
  workspace: string;
  summary: string;
  icon: LucideIcon;
  accent: string;
  items: TechItem[];
}

export interface RibbonTech {
  label: string;
  color: string;
  logoSrc?: string;
  invertLogo?: boolean;
  icon?: LucideIcon;
}

export const TECH_GROUPS: TechGroup[] = [
  {
    category: "前端应用层",
    workspace: "@xyzw/web",
    summary: "严格类型 React 19 单页工作台，追求高频操作下的低延迟与极简响应。",
    icon: Layers,
    accent: "text-sky-300",
    items: [
      {
        name: "React",
        version: "19.3",
        role: "并发渲染与组件模型",
        color: "#38BDF8",
        logoSrc: "/icons/tech/react.svg",
      },
      {
        name: "TypeScript",
        version: "7.1 Strict",
        role: "全仓零 any 静态类型",
        color: "#3178C6",
        logoSrc: "/icons/tech/typescript-icon.svg",
      },
      {
        name: "Vite",
        version: "8.4",
        role: "极速 HMR 与产物构建",
        color: "#F59E0B",
        logoSrc: "/icons/tech/si-vite.svg",
      },
      {
        name: "Tailwind CSS",
        version: "4.3",
        role: "CSS 变量令牌驱动样式",
        color: "#22D3EE",
        logoSrc: "/icons/tech/tailwindcss-icon.svg",
      },
      {
        name: "React Router",
        version: "7.18",
        role: "嵌套路由与鉴权守卫",
        color: "#F43F5E",
        logoSrc: "/icons/tech/reactrouter.svg",
      },
      {
        name: "TanStack Query",
        version: "5.108",
        role: "服务端状态缓存与重试",
        color: "#FB923C",
        logoSrc: "/icons/tech/reactquery.svg",
      },
      {
        name: "Zustand",
        version: "5.1",
        role: "轻量级全局工作区状态",
        color: "#EAB308",
        icon: Boxes,
      },
      {
        name: "Radix UI",
        version: "Primitives",
        role: "无障碍弹窗与交互原语",
        color: "#CBD5E1",
        logoSrc: "/icons/tech/radixui.svg",
        invertLogo: true,
      },
      {
        name: "Lucide Icons",
        version: "1.96",
        role: "轻量矢量图标与统一视觉",
        color: "#F56565",
        icon: Feather,
      },
    ],
  },
  {
    category: "后端服务与数据层",
    workspace: "@xyzw/api",
    summary: "高吞吐 Fastify 5 服务内核，融合契约自动校验、持久化与定时调度。",
    icon: Server,
    accent: "text-emerald-300",
    items: [
      {
        name: "Node.js",
        version: "24 LTS",
        role: "原生 ESM 高性能运行时",
        color: "#34D399",
        logoSrc: "/icons/tech/nodejs-icon.svg",
      },
      {
        name: "Fastify",
        version: "5.12",
        role: "低开销插件化 HTTP 框架",
        color: "#E2E8F0",
        logoSrc: "/icons/tech/fastify.svg",
        invertLogo: true,
      },
      {
        name: "Drizzle ORM",
        version: "0.45",
        role: "类型安全 SQL 与迁移",
        color: "#A3E635",
        logoSrc: "/icons/tech/drizzle.svg",
      },
      {
        name: "better-sqlite3",
        version: "12.11",
        role: "本地零运维 / 兼容 PG",
        color: "#60A5FA",
        logoSrc: "/icons/tech/si-sqlite.svg",
      },
      {
        name: "Zod",
        version: "4.6",
        role: "跨端 Schema 运行时校验",
        color: "#38BDF8",
        logoSrc: "/icons/tech/zod.svg",
      },
      {
        name: "OpenAPI 3.1",
        version: "Swagger 9.10",
        role: "契约驱动实时接口文档",
        color: "#4ADE80",
        logoSrc: "/icons/tech/swagger.svg",
      },
      {
        name: "node-cron",
        version: "4.6",
        role: "受控队列定时任务引擎",
        color: "#FBBF24",
        icon: Clock,
      },
      {
        name: "Pino",
        version: "10.4",
        role: "脱敏结构化高性能日志",
        color: "#94A3B8",
        icon: ScrollText,
      },
      {
        name: "Sharp",
        version: "0.35",
        role: "游戏资源图片安全解码与校验",
        color: "#99CC00",
        logoSrc: "/icons/tech/sharp.svg",
      },
    ],
  },
  {
    category: "协议与零信任安全",
    workspace: "@xyzw/protocol",
    summary: "协议与加密全在服务端闭环执行，保护多账号凭证与会话安全。",
    icon: Lock,
    accent: "text-amber-300",
    items: [
      {
        name: "BON Codec",
        version: "Pure TS",
        role: "二进制协议读写与 Int64",
        color: "#F59E0B",
        icon: Binary,
      },
      {
        name: "LZ4 Inflate",
        version: "Guarded",
        role: "带解压体积上限防护",
        color: "#FB923C",
        icon: FileArchive,
      },
      {
        name: "WebSocket",
        version: "ws 8.23",
        role: "双工握手、心跳与推送",
        color: "#38BDF8",
        icon: Radio,
      },
      {
        name: "Argon2",
        version: "@node-rs 2.2",
        role: "抗暴力破解密码哈希",
        color: "#34D399",
        icon: Fingerprint,
      },
      {
        name: "AES-256-GCM",
        version: "Authenticated",
        role: "角色凭证与 BIN 加密托管",
        color: "#22D3EE",
        icon: KeyRound,
      },
      {
        name: "TOTP MFA",
        version: "otpauth 9.6",
        role: "二次验证与恢复码体系",
        color: "#F43F5E",
        icon: ShieldCheck,
      },
      {
        name: "CSRF + Cookie",
        version: "HttpOnly",
        role: "全写接口默认双重防护",
        color: "#60A5FA",
        icon: Cookie,
      },
      {
        name: "Helmet + RL",
        version: "Fastify",
        role: "安全响应头与敏感限流",
        color: "#E2E8F0",
        icon: Shield,
      },
      {
        name: "KTX2 / Basis",
        version: "WASM · toktx",
        role: "GPU 压缩纹理与按需转码",
        color: "#38BDF8",
        logoSrc: "/icons/tech/ktx2.svg",
      },
    ],
  },
];

export const RIBBON_STACK: RibbonTech[] = [
  { label: "React 19.3", color: "#38BDF8", logoSrc: "/icons/tech/react.svg" },
  {
    label: "TypeScript 7.1",
    color: "#3178C6",
    logoSrc: "/icons/tech/typescript-icon.svg",
  },
  { label: "Vite 8.4", color: "#F59E0B", logoSrc: "/icons/tech/si-vite.svg" },
  {
    label: "Tailwind CSS v4",
    color: "#22D3EE",
    logoSrc: "/icons/tech/tailwindcss-icon.svg",
  },
  {
    label: "Fastify 5.12",
    color: "#E2E8F0",
    logoSrc: "/icons/tech/fastify.svg",
    invertLogo: true,
  },
  { label: "Drizzle 0.45", color: "#A3E635", logoSrc: "/icons/tech/drizzle.svg" },
  { label: "Zod v4", color: "#38BDF8", logoSrc: "/icons/tech/zod.svg" },
  {
    label: "Node.js 24",
    color: "#34D399",
    logoSrc: "/icons/tech/nodejs-icon.svg",
  },
  {
    label: "SQLite / PG Ready",
    color: "#60A5FA",
    logoSrc: "/icons/tech/si-sqlite.svg",
  },
  {
    label: "OpenAPI 3.1",
    color: "#4ADE80",
    logoSrc: "/icons/tech/swagger.svg",
  },
  { label: "Pino 10.4", color: "#94A3B8", icon: ScrollText },
  {
    label: "React Router 7",
    color: "#F43F5E",
    logoSrc: "/icons/tech/reactrouter.svg",
  },
  {
    label: "TanStack Query v5",
    color: "#FB923C",
    logoSrc: "/icons/tech/reactquery.svg",
  },
  {
    label: "Radix UI",
    color: "#CBD5E1",
    logoSrc: "/icons/tech/radixui.svg",
    invertLogo: true,
  },
  { label: "Lucide 1.96", color: "#F56565", icon: Feather },
  { label: "WebSocket", color: "#38BDF8", icon: Radio },
  { label: "BON + LZ4", color: "#F59E0B", icon: Binary },
  { label: "Argon2", color: "#34D399", icon: Fingerprint },
  { label: "AES-256-GCM", color: "#22D3EE", icon: KeyRound },
  { label: "TOTP MFA", color: "#F43F5E", icon: ShieldCheck },
  {
    label: "Sharp 0.35",
    color: "#99CC00",
    logoSrc: "/icons/tech/sharp.svg",
  },
  {
    label: "KTX2 / Basis",
    color: "#38BDF8",
    logoSrc: "/icons/tech/ktx2.svg",
  },
  { label: "Zustand v5", color: "#EAB308", icon: Boxes },
  {
    label: "npm Workspaces",
    color: "#EF4444",
    logoSrc: "/icons/tech/npm-icon.svg",
  },
];
