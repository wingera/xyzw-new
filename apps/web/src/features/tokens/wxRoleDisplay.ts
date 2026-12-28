import { MAX_SCAN_IMPORT_ROLES } from "@xyzw/contracts";

function formatScaledUnit(value: number, unit: "万" | "亿"): string {
  const fixed = value.toFixed(2).replace(/\.?0+$/, "");
  return `${fixed}${unit}`;
}

export function hasWxRolePower(power: number | null | undefined): power is number {
  return typeof power === "number" && Number.isFinite(power) && power >= 0;
}

/**
 * Format role power for WeChat QR role selection:
 * - Missing / invalid -> "—"
 * - Real zero -> "0"
 * - >= 1亿 -> e.g. "1.28亿", "1亿"
 * - >= 1万 -> e.g. "8560万", "1.23万" (auto-promotes 9999.995万+ to "1亿")
 * - < 1万 -> integer or trimmed decimal, e.g. "1200"
 */
export function formatWxRolePower(power: number | null | undefined): string {
  if (!hasWxRolePower(power)) return "—";
  if (power === 0) return "0";
  if (power >= 1e8) return formatScaledUnit(power / 1e8, "亿");
  if (power >= 1e4) {
    if (Math.round((power / 1e4) * 100) >= 1_000_000) return "1亿";
    return formatScaledUnit(power / 1e4, "万");
  }
  return Number.isInteger(power)
    ? String(power)
    : power.toFixed(2).replace(/\.?0+$/, "");
}

export function formatWxRolePowerLabel(power: number | null | undefined): string {
  return `战力 ${formatWxRolePower(power)}`;
}

/** Toggle selected WeChat roles strictly by unique role id. */
export function toggleWxRoleSelection(
  selectedIds: readonly string[],
  roleId: string
): string[] {
  return selectedIds.includes(roleId)
    ? selectedIds.filter((id) => id !== roleId)
    : [...selectedIds, roleId];
}

/** Select up to the single-batch import cap (sorted by power) or clear selection. */
export function toggleAllWxRoleSelection(
  selectedIds: readonly string[],
  roles: ReadonlyArray<{ id: string }>,
  maxSelect = MAX_SCAN_IMPORT_ROLES
): string[] {
  const limit = Math.min(roles.length, maxSelect);
  return selectedIds.length >= limit
    ? []
    : roles.slice(0, limit).map((role) => role.id);
}

/** Label for bulk role toggle respecting the per-batch import cap. */
export function formatWxSelectAllLabel(
  selectedCount: number,
  totalCount: number,
  maxSelect = MAX_SCAN_IMPORT_ROLES
): string {
  const limit = Math.min(totalCount, maxSelect);
  if (selectedCount >= limit && limit > 0) return "清空选择";
  return totalCount > maxSelect ? `全选前 ${maxSelect}` : "全选";
}

/** Detect whether multiple authorized roles share the exact same name across servers. */
export function hasDuplicateWxRoleNames(
  roles: ReadonlyArray<{ name: string }>
): boolean {
  const seen = new Set<string>();
  for (const role of roles) {
    const key = role.name.trim();
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
