import { gameTableVersion, readGameTable } from "../../config/gameTables.js";
import { z } from "zod";
import type { Send } from "../../core/gameCommand.js";
import { secureTransport, type HttpTransport } from "../../infrastructure/transport.js";

const version = z.object({
  dataBundleVer: gameTableVersion,
});
const positive = z.int().min(1).max(100000);
const definition = z.object({
  id: positive,
  completeCondition: positive,
  completeValue: positive,
});
const rows = z.array(definition).min(1).max(256);
const definitions = z.object({
  DailyTaskConf: z.union([
    rows,
    z
      .record(z.string().regex(/^[1-9]\d{0,5}$/), definition)
      .refine((v) =>
        Object.entries(v).every(([id, row]) => String(row.id) === id),
      )
      .transform(Object.values)
      .pipe(rows),
  ]),
});
async function read(ver: string, transport: HttpTransport) {
  const { DailyTaskConf: tasks } = definitions.parse(
    await readGameTable(ver, "config", transport),
  );
  if (
    new Set(tasks.map((row) => row.id)).size !== tasks.length ||
    new Set(tasks.map((row) => row.completeCondition)).size !== tasks.length
  )
    throw Error("Ambiguous daily definitions");
  return new Map(tasks.map((row) => [row.completeCondition, row]));
}
export function dailyDefinitions(transport: HttpTransport = secureTransport) {
  let cached: { version: string; pending: ReturnType<typeof read> } | undefined;
  return async (send: Send) => {
    const ver = version.safeParse(await send("system_getdatabundlever")).data
      ?.dataBundleVer;
    if (!ver) return null;
    if (cached?.version !== ver)
      cached = { version: ver, pending: read(ver, transport) };
    const target = cached;
    try {
      return { version: ver, rows: await target.pending };
    } catch {
      if (cached === target) cached = undefined;
      return null;
    }
  };
}
export type DailyDefinitions = Awaited<
  ReturnType<ReturnType<typeof dailyDefinitions>>
>;
