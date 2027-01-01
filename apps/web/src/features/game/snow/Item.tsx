import { useState } from "react";
import { CircleStar, Gift, Package } from "lucide-react";
import type { ResourceKey, SnowLog } from "@xyzw/contracts";
import { getHeroName } from "@xyzw/shared";
import { RESOURCE_META_MAP } from "@/features/tokens/resourceRefreshDiff";
import { getHeroAvatarUrl } from "../constants/heroAvatars";
import { snowArt } from "./itemArt";

type IconKey = ResourceKey | SnowLog["key"] | number;
const local: Record<number, [string, string]> = {
  1008: ["木材火把", "wood-torch"],
  1009: ["青铜火把", "bronze-torch"],
  1010: ["咸神火把", "salty-torch"],
  3001: ["金币礼包", "gold-gift-pack"],
  3005: ["随机紫将碎片", "purple-shard"],
  3006: ["随机橙将碎片", "orange-shard"],
  3007: ["随机红将碎片", "red-shard"],
  3008: ["精铁福袋", "iron"],
  3009: ["进阶石福袋", "advance-stone-bag"],
  3010: ["晶石福袋", "crystal-bag"],
};
export const fmt = (n: number) => n.toLocaleString("zh-CN");
export function itemInfo(item: IconKey): { label: string; icon: string } {
  if (item === "globe" || item === "bottle") return itemInfo(item === "globe" ? 5304 : 5311);
  if (item === "box-points") return { label: "兑换积分", icon: "" };
  if (item === "jar") return { label: "盐罐", icon: "" };
  if (typeof item === "string") return RESOURCE_META_MAP.get(item) ?? { label: item, icon: "" };
  const hero = getHeroName(item);
  if (hero)
    return {
      label: hero + "碎片",
      icon: getHeroAvatarUrl(item === 122 ? 213 : item) ?? "",
    };
  const common = local[item];
  if (common) return { label: common[0], icon: "/icons/resources/" + common[1] + ".png" };
  const art = snowArt[item];
  if (!art) return { label: "物品 #" + item, icon: "" };
  const [label, digest] = art;
  return { label, icon: "/game-assets/objects/" + digest.slice(0, 2) + "/" + digest + ".png" };
}

function Jar() {
  return (
    <svg viewBox="0 0 48 48" role="img" aria-label="盐罐" className="h-full w-full">
      <g stroke="#593925" strokeWidth="2.2" strokeLinejoin="round">
        <path fill="#ad6342" d="M13 13h22c-1 8 9 8 8 18S34 45 24 45 6 41 5 31s9-11 8-18Z" />
        <path fill="#f1b46c" d="M6 26Q23 31 42 26l-1 10Q24 42 7 36Z" />
        <path fill="#ffeac4" d="M12 13 15 7 22 4l8 2 6 7" />
        <rect x="9" y="11" width="30" height="7" rx="3" fill="#d98751" />
        <path stroke="#ffdea9" fill="none" d="m12 24 3-3" strokeLinecap="round" />
      </g>
      <path fill="#fff1cd" stroke="#8a3e22" strokeWidth="1.4" d="m24 20 10 10-10 10-10-10Z" />
      <text x="24" y="34" fontSize="10" fontWeight="bold" textAnchor="middle" fill="#7e381e">
        盐
      </text>
    </svg>
  );
}

export function ItemIcon({ item, size = 26 }: { item: IconKey; size?: number }) {
  const { icon, label } = itemInfo(item);
  const [failed, setFailed] = useState("");
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={label}
    >
      {item === "box-points" ? (
        <CircleStar size={size} className="text-[var(--status-warn)]" />
      ) : item === "jar" ? (
        <Jar />
      ) : icon && failed !== icon ? (
        <img
          src={icon}
          alt={label}
          onError={() => setFailed(icon)}
          className="h-full w-full object-contain"
        />
      ) : (
        <span
          role="img"
          aria-label={label}
          className="flex h-full w-full items-center justify-center rounded-full bg-[var(--status-warn-soft)] text-[12px] font-bold text-[var(--status-warn)]"
        >
          {typeof item === "number" && snowArt[item] ? label.slice(0, 1) : <Package size={16} />}
        </span>
      )}
    </span>
  );
}

export function Amount({
  item,
  value,
  named = false,
}: {
  item: IconKey;
  value: string | number;
  named?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <ItemIcon item={item} size={23} />
      {named && <span>{itemInfo(item).label}</span>}
      <strong className="font-semibold">×{typeof value === "string" ? value : fmt(value)}</strong>
    </span>
  );
}

export function Gains({ rewards, hiddenFragments }: Pick<SnowLog, "rewards" | "hiddenFragments">) {
  if (!rewards?.length && hiddenFragments)
    return <span className="text-[var(--ink-secondary)]">本批仅获得武将碎片，已隐藏</span>;
  if (!rewards?.length) return <span className="text-[var(--ink-secondary)]">回包未列出奖励</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {rewards.map((r) => {
        const id = r.key ?? (r.type === 3 ? r.itemId : null);
        const key = r.type + "-" + r.itemId;
        if (r.type === 7 && r.itemId === 0)
          return (
            <span key={key} className="inline-flex items-center gap-1">
              <ItemIcon item="gold" size={23} />
              挂机金币 <b>×{BigInt(r.quantity).toLocaleString("zh-CN")}</b>
            </span>
          );
        return id === null ? (
          <span className="inline-flex items-center gap-1" key={key}>
            <Gift size={16} />
            奖励 {r.type}/{r.itemId} ×{r.quantity}
          </span>
        ) : (
          <Amount key={key} item={id} value={r.quantity} named />
        );
      })}
    </div>
  );
}
