import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Both launchers run from the project root. Never replace an existing config,
// even when a second launcher creates it between the existence check and write.
const file = resolve("apps/api/.env");
const required = new Set([
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "CSRF_SECRET",
  "TOKEN_ENCRYPTION_KEY",
]);
const initialized = new Set<string>();
let text = readFileSync(file + ".example", "utf8").replace(
  /^([A-Z_]+)=[^\r\n]*/gm,
  (line: string, name: string) => {
    if (!required.has(name)) return line;
    if (initialized.has(name)) throw new Error("配置示例存在重复字段");
    initialized.add(name);
    return name + "=" + randomBytes(32).toString("hex");
  },
);
if (initialized.size !== required.size) throw new Error("配置示例缺少必要字段");
if (!/^STUDY_ANSWERS_PATH=/m.test(text))
  text += "\nSTUDY_ANSWERS_PATH=./data/answer.json\n";
writeFileSync(file, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
