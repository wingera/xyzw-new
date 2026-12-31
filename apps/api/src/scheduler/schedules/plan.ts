import {
  AutomationKeySchema,
  DailyExtrasSchema,
  automationParent,
  type AutomationOptions,
  type RoleSettingValues,
} from "@xyzw/contracts";
import type { GameModuleKey } from "@xyzw/shared";

type Setting = keyof RoleSettingValues;
type Switch = {
  [K in Setting]: RoleSettingValues[K] extends boolean ? K : never;
}[Setting];

export type ScheduleScope = {
  keys: ReadonlySet<string>;
  extras: boolean;
  daily: boolean;
};

export const scheduleLogPrefix = "本轮定时项 ";
export function scheduledMessage(scope: ScheduleScope) {
  const keys = [...scope.keys];
  if (scope.extras) keys.push("日常附加任务");
  return keys.length ? scheduleLogPrefix + keys.join("、") : undefined;
}

const rules = new Set<Setting>([
  "daily.jarSaveMode",
  "daily.blackMarketFridayNoon",
  "daily.blackMarketFallbackBuy",
  "dungeon.dailyBossFridayNoon",
  "event.apexShopEnable",
  "event.apexEnable",
  "dungeon.weirdTowerEnable",
  "dungeon.dreamEnable",
  "dungeon.lampEnable",
]);

function moduleFor(key: string): GameModuleKey {
  if (key.startsWith("club.camp")) return "camp-challenge";
  if (key.startsWith("event.apex")) return "apex-challenge";
  return "daily-tasks";
}

const automationKeys = new Map<string, Setting | undefined>(
  AutomationKeySchema.options.map((key) => [key, automationParent(key)]),
);
function parent(key: Switch): Setting | undefined {
  if (automationKeys.has(key)) return automationKeys.get(key);
  if (key === "daily.claimHangup5") return "daily.claimHangup";
  if (key === "daily.gongfaRaiseCap") return "daily.claimGongfa";
  if (key === "event.skinUseItems") return "event.skinEnable";
  if (key.startsWith("event.apex")) return "event.apexEnable";
  if (key.startsWith("dungeon.weirdTower")) return "dungeon.weirdTowerEnable";
  if (key.startsWith("dungeon.dream")) return "dungeon.dreamEnable";
  if (key.startsWith("dungeon.lamp") || key.startsWith("dungeon.deepSea"))
    return "dungeon.lampEnable";
}

// Only actual settings can become actions. A server-defined cron selects
// *when* an opted-in action may run, never a command or new permission.
export function scheduledPlan(
  values: RoleSettingValues,
  roleModules: GameModuleKey[],
  managed: ReadonlySet<string>,
  due: ReadonlySet<string>,
  options: () => AutomationOptions,
) {
  const keys = new Set<Switch>();
  const selected = new Set<GameModuleKey>();
  let daily = false;
  for (const name of Object.keys(values) as Setting[]) {
    if (values[name] !== true || name.startsWith("login.") || rules.has(name))
      continue;
    const key = name as Switch;
    const gate = parent(key);
    if (gate && !values[gate]) continue;
    // Monthly fishing replaces the single draw and normally shares its timer.
    const timing =
      key === "living.normalFishMonthly" && !managed.has(key)
        ? "living.normalFish"
        : key;
    const module = moduleFor(key);
    if (managed.has(timing) ? !due.has(timing) : !roleModules.includes(module))
      continue;
    if (key === "living.normalFish" && values["living.normalFishMonthly"])
      continue;
    keys.add(key);
    if (module === "daily-tasks" && !automationKeys.has(key)) daily = true;
    selected.add(module);
  }
  const extra = roleModules.includes("daily-tasks") ? options() : {};
  // Hang-up extend runs immediately after each hang-up claim when claimHangup is enabled.
  const extras = DailyExtrasSchema.keyof().options.some(
    (k) => extra[k] && !(k === "daily.hangupExtend" && values["daily.claimHangup"]),
  );
  if (extras) selected.add("daily-tasks");
  // Keep non-switch modules on the role's own plan, in its original order.
  for (const module of roleModules)
    if (!["daily-tasks", "camp-challenge", "apex-challenge"].includes(module))
      selected.add(module);
  const modules = [...new Set([...roleModules, ...selected])].filter((m) =>
    selected.has(m),
  );
  return { modules, scope: { keys, extras, daily } };
}

// Each helper re-reads the current settings before it writes. Preserve its
// conditions, formation, limits and parent gates while narrowing actions.
export function scheduledSettings(
  values: RoleSettingValues,
  scope?: ScheduleScope,
) {
  if (!scope) return values;
  const result = { ...values };
  for (const name of Object.keys(values) as Setting[]) {
    if (values[name] !== true || rules.has(name) || name.startsWith("login."))
      continue;
    const key = name as Switch;
    const gate = parent(key);
    if (!scope.keys.has(key) || (gate && !values[gate])) result[key] = false;
  }
  return result;
}
