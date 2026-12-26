import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STANDARD_LIMITS = {
  tsxMaxLines: 600,
  tsMaxLines: 800,
  testMaxLines: 1500,
  dirMaxFlatFiles: 20,
} as const;

/**
 * Controlled documentation files permitted directly under `docs/`.
 * Keeps `docs/` lean and prevents process drafts from piling up.
 */
export const APPROVED_DOCS = new Set<string>([
  "api-contract-spec.md",
  "architecture.md",
  "design-system.md",
  "engineering-constraints.md",
  "migration-checklist.md",
  "security-review.md",
]);

/**
 * Legacy draft patterns forbidden in the repository root.
 */
const FORBIDDEN_ROOT_FILE_PATTERNS = [
  /^findings\.md$/i,
  /^progress\.md$/i,
  /^task_plan\.md$/i,
  /^page-\d{4}-\d{2}-\d{2}.*\.md$/i,
];

/**
 * Frozen ratchet ceilings for pre-existing files that exceeded STANDARD_LIMITS
 * at the time `docs/engineering-constraints.md` was introduced.
 *
 * Rules:
 * - Legacy files may shrink, NEVER grow above their recorded ceiling.
 * - Once refactored below STANDARD_LIMITS, remove the entry from this table.
 * - NEVER add brand-new files here; split them into cohesive modules instead.
 */
export const LEGACY_LINE_CEILINGS: Readonly<Record<string, number>> = {
  "apps/api/src/modules/game/game.routes.ts": 1233,
  "apps/api/src/modules/roles/import.routes.ts": 1135,
  "apps/api/src/modules/wechat/direct.test.ts": 1827,
  "apps/api/src/scheduler/tasks.ts": 931,
  "apps/web/src/features/account/pages/AccountPage.tsx": 894,
  "apps/web/src/features/admin/components/ManagedReleasesPanel.tsx": 658,
  "apps/web/src/features/admin/pages/AdminOverviewPage.tsx": 1674,
  "apps/web/src/features/game/api.ts": 1578,
  "apps/web/src/features/game/campStrategy.ts": 1285,
  "apps/web/src/features/game/cloudLineupReview.ts": 1504,
  "apps/web/src/features/game/components/BattleReportsPanel.tsx": 775,
  "apps/web/src/features/game/components/CampStrategyCard.tsx": 820,
  "apps/web/src/features/game/components/CloudLineupWorkspace.tsx": 1676,
  "apps/web/src/features/game/components/DailyProgressPanel.tsx": 1089,
  "apps/web/src/features/game/components/ExpeditionPanel.tsx": 1156,
  "apps/web/src/features/game/components/GameOperationForms.tsx": 1436,
  "apps/web/src/features/game/components/GameOperationWorkbench.tsx": 1160,
  "apps/web/src/features/game/components/GameReadQueriesPanel.tsx": 1112,
  "apps/web/src/features/game/components/LineupFormationBoard.tsx": 896,
  "apps/web/src/features/game/components/PushLineupsCard.tsx": 710,
  "apps/web/src/features/game/components/PvpAndRanksPanel.tsx": 978,
  "apps/web/src/features/game/components/ResourceBatchCard.tsx": 957,
  "apps/web/src/features/game/components/ResourceHelpersPanel.tsx": 1133,
  "apps/web/src/features/game/components/WarMonthlyReportView.tsx": 836,
  "apps/web/src/features/game/components/WarStandingsDetail.tsx": 751,
  "apps/web/src/features/game/gameOperations.ts": 2345,
  "apps/web/src/features/game/pushSpecial.ts": 1758,
  "apps/web/src/features/game/rankings.ts": 1363,
  "apps/web/src/features/game/resourceBatches.ts": 1836,
  "apps/web/src/features/game/warAnalytics.test.ts": 1612,
  "apps/web/src/features/game/warAnalytics.ts": 1119,
  "apps/web/src/features/role-settings/automation.ts": 831,
  "apps/web/src/features/role-settings/catalog.ts": 1547,
  "apps/web/src/features/role-settings/components/AutomationApprovalPanel.tsx": 1763,
  "apps/web/src/features/role-settings/components/ShareSettingsDialog.tsx": 831,
  "apps/web/src/features/role-settings/pages/RoleSettingsPage.tsx": 2518,
  "apps/web/src/features/task-control/components/TemplateManagerDialog.tsx": 748,
  "apps/web/src/features/task-control/pages/TaskControlPage.tsx": 2134,
  "apps/web/src/features/task-control/taskRunsPagination.ts": 851,
  "apps/web/src/features/tokens/components/BinFilesSection.tsx": 1082,
  "apps/web/src/features/tokens/components/quick-actions/ClubPvpQuickContent.tsx": 807,
  "apps/web/src/features/tokens/components/quick-actions/RoleLogsQuickContent.tsx": 802,
  "apps/web/src/features/tokens/components/RoleDetailPanel.tsx": 1024,
  "apps/web/src/features/tokens/components/RoleOverviewCard.tsx": 993,
  "apps/web/src/features/tokens/components/TokenImportCenterDialog.tsx": 2063,
  "apps/web/src/features/tokens/pages/TokensPage.tsx": 2189,
  "packages/contracts/src/gameplay.ts": 1312,
};

/**
 * Frozen ratchet ceilings for directories that currently hold > 20 direct
 * non-test `.ts`/`.tsx` files. New files should go into domain subdirectories.
 */
export const LEGACY_DIR_CEILINGS: Readonly<Record<string, number>> = {
  "apps/api/src/modules/game": 34,
  "apps/web/src/features/game": 22,
  "apps/web/src/features/game/components": 29,
  "packages/contracts/src": 24,
};

export interface StructureViolation {
  rule:
    | "boundary-import"
    | "js-business-file"
    | "file-line-limit"
    | "dir-density"
    | "unapproved-doc"
    | "forbidden-root-file"
    | "hardcoded-hex-color";
  path: string;
  message: string;
}

const WORKSPACE_FEATURE_PREFIXES = [
  "apps/web/src/features/tokens/",
  "apps/web/src/features/role-settings/",
  "apps/web/src/features/game/",
  "apps/web/src/features/task-control/",
  "apps/web/src/features/account/",
  "apps/web/src/features/admin/",
];

const HEX_COLOR_ALLOWLIST = new Set<string>([
  "apps/web/src/features/game/reportCanvasExport.ts",
  "apps/web/src/features/game/components/SaltMapSnapshot.tsx",
]);

const TAILWIND_HEX_COLOR_RE =
  /(?:^|[\s"'`])(?:[a-z0-9-]+:)*(?:bg|text|border(?:-[trblxy])?|divide|ring|from|via|to|placeholder|decoration|accent|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/;

export interface StructureCheckResult {
  ok: boolean;
  checkedFiles: number;
  violations: StructureViolation[];
}

const IMPORT_SPECIFIER_RE =
  /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  for (const match of source.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[1] ?? match[2];
    if (spec) specs.push(spec);
  }
  return specs;
}

function checkImportBoundary(relPath: string, spec: string): string | null {
  if (relPath.startsWith("apps/web/src/")) {
    if (
      spec === "@xyzw/protocol" ||
      spec.startsWith("@xyzw/protocol/") ||
      spec.includes("packages/protocol") ||
      spec === "@xyzw/api" ||
      spec.startsWith("@xyzw/api/") ||
      spec.includes("apps/api")
    ) {
      return `前端禁止引入服务端或协议包：${spec}`;
    }
  } else if (
    relPath.startsWith("packages/shared/src/") ||
    relPath.startsWith("packages/contracts/src/")
  ) {
    if (
      spec === "@xyzw/protocol" ||
      spec.startsWith("@xyzw/protocol/") ||
      spec === "@xyzw/web" ||
      spec === "@xyzw/api" ||
      spec.includes("apps/web") ||
      spec.includes("apps/api")
    ) {
      return `共享包禁止反向依赖应用或协议包：${spec}`;
    }
  } else if (relPath.startsWith("packages/protocol/src/")) {
    if (
      spec === "@xyzw/web" ||
      spec === "@xyzw/api" ||
      spec.includes("apps/web") ||
      spec.includes("apps/api")
    ) {
      return `协议包禁止反向依赖应用层：${spec}`;
    }
  }
  return null;
}

function toPosix(path: string): string {
  return path.replace(/\\/g, "/");
}

function walkSourceTree(
  rootDir: string,
  currentDir: string,
  violations: StructureViolation[],
  lineCeilings: Readonly<Record<string, number>>,
  dirCeilings: Readonly<Record<string, number>>,
  stats: { checkedFiles: number }
): void {
  if (!existsSync(currentDir)) return;
  const entries = readdirSync(currentDir, { withFileTypes: true });
  let directNonTestTsCount = 0;

  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".git"
    ) {
      continue;
    }
    const full = join(currentDir, entry.name);
    const rel = toPosix(relative(rootDir, full));

    if (entry.isDirectory()) {
      walkSourceTree(rootDir, full, violations, lineCeilings, dirCeilings, stats);
      continue;
    }

    if (!entry.isFile()) continue;

    if (/\.(?:js|jsx|cjs|mjs)$/.test(entry.name)) {
      violations.push({
        rule: "js-business-file",
        path: rel,
        message: "业务源码目录禁止新增 .js/.jsx/.cjs/.mjs 文件，请使用 TypeScript。",
      });
      continue;
    }

    if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;

    stats.checkedFiles += 1;
    const isTest = /\.test\.tsx?$/.test(entry.name);
    if (!isTest) directNonTestTsCount += 1;

    const content = readFileSync(full, "utf8");
    const lineCount = content.split("\n").length;

    const standardLimit = isTest
      ? STANDARD_LIMITS.testMaxLines
      : entry.name.endsWith(".tsx")
        ? STANDARD_LIMITS.tsxMaxLines
        : STANDARD_LIMITS.tsMaxLines;
    const legacyCeiling = lineCeilings[rel];
    const effectiveLimit =
      legacyCeiling !== undefined
        ? Math.max(standardLimit, legacyCeiling)
        : standardLimit;

    if (lineCount > effectiveLimit) {
      violations.push({
        rule: "file-line-limit",
        path: rel,
        message:
          legacyCeiling !== undefined
            ? `历史大文件行数膨胀（当前 ${lineCount} 行 > 棘轮上限 ${effectiveLimit} 行），请拆分模块而非继续堆积。`
            : `文件超过行数上限（当前 ${lineCount} 行 > 标准上限 ${standardLimit} 行），请按职责拆分子模块。`,
      });
    }

    for (const spec of extractImportSpecifiers(content)) {
      const boundaryError = checkImportBoundary(rel, spec);
      if (boundaryError) {
        violations.push({
          rule: "boundary-import",
          path: rel,
          message: boundaryError,
        });
      }
    }

    if (
      !isTest &&
      !HEX_COLOR_ALLOWLIST.has(rel) &&
      WORKSPACE_FEATURE_PREFIXES.some((prefix) => rel.startsWith(prefix)) &&
      TAILWIND_HEX_COLOR_RE.test(content)
    ) {
      violations.push({
        rule: "hardcoded-hex-color",
        path: rel,
        message:
          "工作台业务组件禁止使用 Tailwind 硬编码十六进制色值（[#...]），请改用 apps/web/src/styles/globals.css 定义的语义 CSS 变量。",
      });
    }
  }

  const relDir = toPosix(relative(rootDir, currentDir));
  const dirCeiling = dirCeilings[relDir] ?? STANDARD_LIMITS.dirMaxFlatFiles;
  if (directNonTestTsCount > dirCeiling) {
    violations.push({
      rule: "dir-density",
      path: relDir,
      message: `目录扁平源文件过多（当前 ${directNonTestTsCount} 个 > 上限 ${dirCeiling} 个），请按业务子域拆分子目录。`,
    });
  }
}

export function runStructureCheck(
  rootDir: string,
  options?: {
    lineCeilings?: Readonly<Record<string, number>>;
    dirCeilings?: Readonly<Record<string, number>>;
  }
): StructureCheckResult {
  const absRoot = resolve(rootDir);
  const violations: StructureViolation[] = [];
  const stats = { checkedFiles: 0 };
  const lineCeilings = options?.lineCeilings ?? LEGACY_LINE_CEILINGS;
  const dirCeilings = options?.dirCeilings ?? LEGACY_DIR_CEILINGS;

  // 1. Check root directory for forbidden legacy draft artifacts
  if (existsSync(absRoot)) {
    for (const entry of readdirSync(absRoot, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (FORBIDDEN_ROOT_FILE_PATTERNS.some((re) => re.test(entry.name))) {
        violations.push({
          rule: "forbidden-root-file",
          path: entry.name,
          message: "根目录禁止堆放过程草稿或临时抓取文档。",
        });
      }
    }
  }

  // 2. Check controlled docs/ list
  const docsDir = join(absRoot, "docs");
  if (existsSync(docsDir)) {
    for (const entry of readdirSync(docsDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = `docs/${entry.name}`;
      if (entry.isDirectory() || !APPROVED_DOCS.has(entry.name)) {
        violations.push({
          rule: "unapproved-doc",
          path: rel,
          message:
            "docs/ 仅保留受控核心文档；新增文档须先更新 docs/architecture.md 与 scripts/structureCheck.ts 的白名单。",
        });
      }
    }
  }

  // 3. Walk apps/*/src and packages/*/src
  for (const group of ["apps", "packages"] as const) {
    const groupDir = join(absRoot, group);
    if (!existsSync(groupDir)) continue;
    for (const pkg of readdirSync(groupDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const srcDir = join(groupDir, pkg.name, "src");
      walkSourceTree(
        absRoot,
        srcDir,
        violations,
        lineCeilings,
        dirCeilings,
        stats
      );
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: stats.checkedFiles,
    violations,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const result = runStructureCheck(repoRoot);
  if (!result.ok) {
    console.error(`结构守护检查失败，共发现 ${result.violations.length} 项违规：`);
    for (const v of result.violations) {
      console.error(`- [${v.rule}] ${v.path}: ${v.message}`);
    }
    process.exitCode = 1;
  } else {
    console.log(
      `结构守护检查通过，共检查 ${result.checkedFiles} 个 TypeScript 源文件，0 项违规。`
    );
  }
}
