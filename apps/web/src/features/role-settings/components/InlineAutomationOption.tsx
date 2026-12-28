import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AutomationApprovalSchema,
  ExtraMarketItemSchema,
  type AutomationOptions,
} from "@xyzw/contracts";
import { Switch } from "@/components/ui/Switch";
import { apiFetch } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";

const EXTRA_MARKET_LABELS: Record<(typeof ExtraMarketItemSchema.options)[number], string> = {
  gold: "黄金宝箱",
  platinum: "铂金宝箱",
  recruit: "招募令",
  redShard: "红碎",
  orangeShard: "橙碎",
  purpleShard: "紫碎",
  nightmare: "梦魇水晶",
  rod: "普通鱼竿",
  goldRod: "黄金鱼竿",
  arenaTicket: "竞技场门票",
  whiteJade: "白玉",
  colorJade: "彩玉",
  wrench: "扳手",
};

const INLINE_OPTION_KEYS = new Set<string>([
  "daily.openBoxes3",
  "daily.claimHangup",
  "daily.arena",
  "living.weeklyQuiz",
  "club.campSignup",
  "dungeon.lampSlot",
  "dungeon.deepSeaSlot",
  "daily.blackMarketFallbackBuy",
]);

export function hasInlineAutomationOption(settingKey: string): boolean {
  return INLINE_OPTION_KEYS.has(settingKey);
}

export function InlineAutomationOption({
  roleId,
  settingKey,
}: {
  roleId: string;
  settingKey: string;
}) {
  const queryClient = useQueryClient();
  const enabled = INLINE_OPTION_KEYS.has(settingKey);

  const query = useQuery({
    queryKey: queryKeys.roleAutomation(roleId),
    queryFn: async () => {
      const raw = await apiFetch<unknown>(
        `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation`,
        { cache: "no-store" },
      );
      return AutomationApprovalSchema.parse(raw);
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });

  const mutation = useMutation({
    mutationFn: async (nextOptions: AutomationOptions) => {
      const current = query.data;
      if (!current) return null;
      const raw = await apiFetch<unknown>(
        `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation`,
        {
          method: "PUT",
          cache: "no-store",
          body: JSON.stringify({
            expectedUpdatedAt: current.updatedAt,
            expectedSettingsUpdatedAt: current.settingsUpdatedAt,
            expectedGameRoleId: current.gameRoleId,
            grants: current.grants,
            options: nextOptions,
          }),
        },
      );
      return AutomationApprovalSchema.parse(raw);
    },
    onSuccess: (updated) => {
      if (updated) {
        queryClient.setQueryData(queryKeys.roleAutomation(roleId), updated);
      }
    },
  });

  if (!enabled || !query.data) return null;
  const { options, gameRoleId } = query.data;
  const disabled = !gameRoleId || mutation.isPending;

  const patch = (next: AutomationOptions) => {
    void mutation.mutateAsync(next);
  };

  if (settingKey === "daily.openBoxes3") {
    const batch10 = options["daily.woodenChestBatchSize"] !== 3;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>宝箱 10 连开启（默认开启，避免 400122 拒收）</span>
        <Switch
          checked={batch10}
          disabled={disabled}
          onCheckedChange={(checked) => {
            const next = { ...options };
            if (checked) delete next["daily.woodenChestBatchSize"];
            else next["daily.woodenChestBatchSize"] = 3;
            patch(next);
          }}
          label="宝箱 10 连开启"
        />
      </div>
    );
  }

  if (settingKey === "daily.claimHangup") {
    const val = options["daily.hangupExtend"]?.maxPerDay ?? 0;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>挂机延期上限（每日）：</span>
        <select
          value={val}
          disabled={disabled}
          onChange={(e) => {
            const n = Number(e.target.value);
            const next = { ...options };
            if (n > 0) next["daily.hangupExtend"] = { maxPerDay: n };
            else delete next["daily.hangupExtend"];
            patch(next);
          }}
          className="h-6 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 text-[11px] text-[var(--ink-primary)]"
        >
          <option value={0}>关闭</option>
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n} 次/天
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (settingKey === "daily.arena") {
    const passOn = options["daily.arenaPass"] === true;
    const monthly = options["daily.monthlyArena"]?.maxPerDay ?? 0;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-secondary)]">
        <label className="inline-flex items-center gap-1.5">
          <span>领取竞技场通行证</span>
          <Switch
            checked={passOn}
            disabled={disabled}
            onCheckedChange={(checked) => {
              const next = { ...options };
              if (checked) next["daily.arenaPass"] = true;
              else delete next["daily.arenaPass"];
              patch(next);
            }}
            label="领取竞技场通行证"
          />
        </label>
        <label className="inline-flex items-center gap-1.5">
          <span>月度竞技场每日上限</span>
          <select
            value={monthly}
            disabled={disabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              const next = { ...options };
              if (n > 0) {
                next["daily.monthlyArena"] = { maxPerDay: n, monthlyTarget: 240 };
              } else {
                delete next["daily.monthlyArena"];
              }
              patch(next);
            }}
            className="h-6 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 text-[11px] text-[var(--ink-primary)]"
          >
            <option value={0}>关闭</option>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n} 场/天
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  }

  if (settingKey === "living.weeklyQuiz") {
    const fromTable = options["living.quizFromGameTable"] === true;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>启用同版游戏题表</span>
        <Switch
          checked={fromTable}
          disabled={disabled}
          onCheckedChange={(checked) => {
            const next = { ...options };
            if (checked) next["living.quizFromGameTable"] = true;
            else delete next["living.quizFromGameTable"];
            patch(next);
          }}
          label="启用同版游戏题表"
        />
      </div>
    );
  }

  if (settingKey === "club.campSignup") {
    const useCurrent = options["club.campFormation"] === "current";
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>使用当前营地阵容</span>
        <Switch
          checked={useCurrent}
          disabled={disabled}
          onCheckedChange={(checked) => {
            const next = { ...options };
            if (checked) next["club.campFormation"] = "current";
            else delete next["club.campFormation"];
            patch(next);
          }}
          label="使用当前营地阵容"
        />
      </div>
    );
  }

  if (settingKey === "dungeon.lampSlot" || settingKey === "dungeon.deepSeaSlot") {
    const current = options[settingKey] ?? "";
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>扩展卡槽（5/6）：</span>
        <select
          value={current}
          disabled={disabled}
          onChange={(e) => {
            const val = e.target.value;
            const next = { ...options };
            if (val === "5" || val === "6") next[settingKey] = val;
            else delete next[settingKey];
            patch(next);
          }}
          className="h-6 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 text-[11px] text-[var(--ink-primary)]"
        >
          <option value="">不覆盖</option>
          <option value="5">卡槽 5</option>
          <option value="6">卡槽 6</option>
        </select>
      </div>
    );
  }

  if (settingKey === "daily.blackMarketFallbackBuy") {
    const current = options["daily.blackMarketFallbackItem"];
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
        <span>兜底商品：</span>
        <select
          value={current?.item ?? ""}
          disabled={disabled}
          onChange={(e) => {
            const val = e.target.value;
            const next = { ...options };
            if (val) {
              next["daily.blackMarketFallbackItem"] = {
                item: val as (typeof ExtraMarketItemSchema.options)[number],
                maxCost: current?.maxCost ?? 2500,
              };
            } else {
              delete next["daily.blackMarketFallbackItem"];
            }
            patch(next);
          }}
          className="h-6 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 text-[11px] text-[var(--ink-primary)]"
        >
          <option value="">不指定</option>
          {ExtraMarketItemSchema.options.map((item) => (
            <option key={item} value={item}>
              {EXTRA_MARKET_LABELS[item]}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return null;
}
