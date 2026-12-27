import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { createHash } from "node:crypto";
import h5Hashes from "../deploy/h5Assets.json" with { type: "json" };

const h5Files = new Map(
  Object.entries(h5Hashes).map(([name, hash]) => [
    "deploy/h5-client/" + name,
    hash,
  ]),
);
const limit = 64 * 1024 * 1024;
function git(args: string[], input?: string) {
  return execFileSync("git", args, {
    input,
    maxBuffer: limit,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
  });
}

function records(args: string[]) {
  return git(args).toString("utf8").split("\0").filter(Boolean);
}

// Only publish project sources and known static asset locations. A forced
// git add must not bypass this check, even when .gitignore changes.
const approved = [
  /^\.github\/(?:dependabot\.yml|labeler\.yml|pull_request_template\.md)$/,
  /^\.github\/ISSUE_TEMPLATE\/(?:bug_report|config|feature_request|question)\.yml$/,
  /^\.github\/workflows\/(?:ci|pr-triage)\.yml$/,
  /^scripts\/start\.(?:sh|bat)$/,
  /^(?:\.gitattributes|\.editorconfig|\.gitignore|\.node-version|package(?:-lock)?\.json|tsconfig\.base\.json|README\.md|LICENSE)$/,
  /^apps\/api\/\.env\.example$/,
  /^(?:apps\/(?:api|web)|packages\/(?:shared|contracts|protocol))\/(?:package\.json|tsconfig\.json|(?:vite|drizzle)\.config\.ts|src\/.+\.tsx?)$/,
  /^apps\/api\/src\/db\/migrations\/(?:\d{4}_\w+\.sql|meta\/(?:\d{4}_snapshot|_journal)\.json)$/,
  /^apps\/web\/(?:index\.html|src\/styles\/.+\.css|public\/(?:site\.webmanifest|[^/]+\.(?:png|jpg)|icons\/.+\.(?:svg|png)|team\/[a-z0-9_-]+\.png))$/,
  /^deploy\/(?:README\.md|h5Dev(?:\.test)?\.ts|h5Dev\.html|h5Assets\.json|study-answers\.json|nginx\/xyzw\.conf)$/,
  /^deploy\/h5-scripts\/(?:manifest\.json|runtime\.js|(?:d(?:[2-9]|1[0-3])|f[1-5]|e[1-9])\.js)$/,
  /^scripts\/(?:tsconfig\.json|[^/]+\.ts)$/,
];
function checkPath(path: string) {
  if (
    /[\x00-\x1f\x7f\\]/.test(path) ||
    /(?:^|\/)(?:data|backups?|screenshots|logs|dist|build|node_modules|\.git)(?:\/|$)/i.test(
      path,
    ) ||
    (path !== "apps/api/.env.example" && /(?:^|\/)\.env(?:\.|$)/i.test(path)) ||
    (!approved.some((rule) => rule.test(path)) && !h5Files.has(path))
  )
    throw new Error("path");
}

function checkH5Files(
  paths: string[],
  hashes: Record<string, string> = h5Hashes,
) {
  const present = new Set(paths);
  if (
    !present.has("apps/web/vite.config.ts") &&
    !present.has("deploy/h5Assets.json") &&
    !paths.some((file) => file.startsWith("deploy/h5-client/"))
  )
    return;
  for (const file of [
    "deploy/h5Assets.json",
    "deploy/h5Dev.ts",
    "deploy/h5Dev.html",
    ...Object.keys(hashes).map((name) => "deploy/h5-client/" + name),
  ])
    if (!present.has(file)) throw new Error("client");
}

function checkContent(
  bytes: Buffer,
  path: string,
  hashes: Record<string, string> = h5Hashes,
) {
  const rel = path.startsWith("deploy/h5-client/")
    ? path.slice("deploy/h5-client/".length)
    : "";
  const expected = rel && Object.hasOwn(hashes, rel) ? hashes[rel] : undefined;
  if (expected && createHash("sha256").update(bytes).digest("hex") !== expected)
    throw new Error("client");
  if (
    path === "deploy/h5Assets.json" &&
    JSON.stringify(JSON.parse(bytes.toString("utf8"))) !==
      JSON.stringify(hashes)
  )
    throw new Error("client");
  const text = bytes.toString("utf8");
  if (
    text.startsWith("SQLite format 3\0") ||
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(text) ||
    /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{15,}/.test(text) ||
    /\$argon2(?:id|i|d)\$v=\d+\$/.test(text) ||
    /\b(?:https?|smtps?|postgres(?:ql)?|mysql|redis):\/\/[^\s/:]+:[^@\s/]+@/i.test(
      text,
    ) ||
    /\b(?:JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|CSRF_SECRET|TOKEN_ENCRYPTION_KEY|AUTHORIZED_GAME_KEY|SMTP_URL)[ \t]*=[ \t]*["']?(?!change[-_]?me)[^\s"']+/i.test(
      text,
    ) ||
    /\b(?:password|rawToken|accessToken|refreshToken|userToken|TOKEN_ENCRYPTION_KEY|JWT_(?:ACCESS|REFRESH)_SECRET|CSRF_SECRET|AUTHORIZED_GAME_KEY)["']?\s*[:=]\s*["'`][^"'\r\n`]{12,}["'`]/i.test(
      text,
    )
  ) {
    console.error(`请检查文件 ${path}，已隐藏匹配内容。`);
    throw new Error("content");
  }
}

// During an unstaged upgrade the index can still contain the previous
// release. Only trust that baseline if its manifest is the exact HEAD blob,
// with the same vetted file set. A partially staged upgrade must still fail.
function indexedHashes(manifestId?: string): Record<string, string> {
  if (!manifestId) return h5Hashes;
  const bytes = git(["cat-file", "blob", manifestId]);
  if (bytes.length > 64 * 1024) throw new Error("client");
  const hashes: unknown = JSON.parse(bytes.toString("utf8"));
  if (JSON.stringify(hashes) === JSON.stringify(h5Hashes)) return h5Hashes;
  const headId = git(["rev-parse", "--verify", "HEAD:deploy/h5Assets.json"])
    .toString()
    .trim();
  if (
    manifestId !== headId ||
    !hashes ||
    typeof hashes !== "object" ||
    Array.isArray(hashes) ||
    Object.keys(hashes).length === 0 ||
    !Object.entries(hashes).every(
      ([name, value]) =>
        typeof name === "string" &&
        !name.includes("..") &&
        typeof value === "string" &&
        /^[a-f0-9]{64}$/.test(value),
    )
  )
    throw new Error("client");
  return hashes as Record<string, string>;
}

// Read exactly the blobs named by the index or the pinned commit. Never
// substitute working-tree files for staged or committed contents.
function checkObjects(entries: string[], staged = false) {
  const objects = entries.map((entry) => {
    const tab = entry.indexOf("\t");
    const meta = entry.slice(0, tab);
    const match = /^100(?:644|755) (?:blob )?([0-9a-f]{40,64})(?: 0)?$/.exec(
      meta,
    );
    if (!match || tab < 0) throw new Error("type");
    const path = entry.slice(tab + 1);
    checkPath(path);
    return { id: match[1]!, path };
  });
  if (!objects.length) return;
  const hashes = staged
    ? indexedHashes(
        objects.find(({ path }) => path === "deploy/h5Assets.json")?.id,
      )
    : h5Hashes;
  checkH5Files(
    objects.map(({ path }) => path),
    hashes,
  );
  // Reject extra H5 client files in the index that are not in the vetted manifest.
  for (const { path } of objects) {
    if (
      path.startsWith("deploy/h5-client/") &&
      !Object.hasOwn(hashes, path.slice("deploy/h5-client/".length))
    )
      throw new Error("client");
  }
  const batch = git(
    ["cat-file", "--batch"],
    objects.map(({ id }) => id).join("\n") + "\n",
  );
  let pos = 0;
  for (const { id, path } of objects) {
    const end = batch.indexOf(10, pos);
    const [oid, type, size] = batch.toString("ascii", pos, end).split(" ");
    const next = end + 1 + Number(size);
    if (end < 0 || oid !== id || type !== "blob" || batch[next] !== 10)
      throw new Error("git");
    checkContent(batch.subarray(end + 1, next), path, hashes);
    pos = next + 1;
  }
}

function check() {
  const staged = records(["ls-files", "--stage", "-z"]);
  checkObjects(staged, true);
  const files = records([
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  checkH5Files(files);
  for (const path of files) {
    checkPath(path);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > limit) throw new Error("type");
    checkContent(readFileSync(path), path);
  }
  console.log(
    `检查通过，索引 ${staged.length} 项，工作区候选文件 ${files.length} 项。`,
  );
}

function archive() {
  const commit = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    .toString()
    .trim();
  const tree = git(["rev-parse", commit + "^{tree}"])
    .toString()
    .trim();
  const entries = records(["ls-tree", "-rz", tree]);
  if (!entries.length) throw new Error("empty");
  checkObjects(entries);
  const zip = git(["archive", "--format=zip", "--prefix=xyzw/", tree]);
  const output = `deploy/build/xyzw-source-${commit.slice(0, 12)}.zip`;
  mkdirSync("deploy/build", { recursive: true });
  writeFileSync(output, zip, { flag: "wx", mode: 0o600 });
  console.log(
    `已检查 HEAD 的 ${entries.length} 个文件，生成 ${output}。未提交的改动不在包内。`,
  );
}

try {
  if (process.argv[2] === "check") check();
  else if (process.argv[2] === "archive") archive();
  else throw new Error("usage");
} catch (error) {
  // Git errors may carry entire buffers, including file contents.
  const reason = error instanceof Error ? error.message : "";
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const messages: Record<string, string> = {
    client: "H5 客户端缺少文件或与校验清单不一致。",
    path: "有文件不在发布清单中，请核对 Git 文件列表。",
    type: "存在非普通文件、未合并条目或超限文件。",
    content: "检测到疑似凭据或数据库内容，请移除后重新检查。",
    empty: "提交为空。",
  };
  console.error(
    "已停止。" +
      (code === "EEXIST"
        ? "同名源码包已存在，未覆盖。"
        : (messages[reason] ??
          "请确认已有提交、文件可读且检查数据不超过 64 MiB。")),
  );
  process.exitCode = 1;
}
