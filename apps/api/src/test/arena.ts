import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { commands, type CommandName } from "@xyzw/protocol";
import * as c from "@xyzw/contracts";
import { openDatabase } from "../db/client.js";
import { account, fixture, key } from "./client.js";
import type { PaceWait } from "../modules/game/battles.js";

export const arenaNow = Date.parse("2026-12-24T12:00:00+08:00");
export function deferred() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

export async function arenaFixture(t: TestContext, wait?: PaceWait) {
  t.mock.timers.enable({ apis: ["Date"], now: arenaNow });
  const db = openDatabase(":memory:");
  const calls: string[] = [];
  const state = {
    tickets: 10 as number | undefined,
    team: 2,
    level: 401 as number | undefined,
    records: [] as unknown[],
    rankTypes: [] as unknown[],
    targets: [] as number[],
    changes: [] as number[],
    refresh: [] as boolean[],
    pool: [{ roleId: 90, name: "甲", lineupType: "吕布" }] as unknown[],
    refreshed: [] as unknown[],
    ranks: [] as unknown[],
    failRankZero: false,
    area: { weekRank: 3, score: 0 } as Record<string, unknown>,
    hooks: {} as Partial<
      Record<
        CommandName,
        (payload: Record<string, unknown>) => Promise<unknown>
      >
    >,
  };
  let conflict: ((roleId: string) => void) | undefined;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {},
    onLoginConflict(fn) {
      conflict = fn;
      return () => {
        conflict = undefined;
      };
    },
    async sendCommand(_, { command, payload }) {
      const name = command as CommandName;
      const params = payload ?? {};
      commands[name].payload.parse(params);
      calls.push(name);
      let data: unknown;
      const hook = state.hooks[name];
      if (hook) data = await hook(params);
      else
        switch (name) {
          case "role_getroleinfo":
            data = {
              role: {
                roleId: 77,
                levelId: state.level,
                gold: 0,
                diamond: 0,
                items:
                  state.tickets === undefined
                    ? {}
                    : { 1007: { num: state.tickets } },
                statistics: { "arena:rank": 12, "arena:score": 57 },
              },
            };
            break;
          case "presetteam_getinfo":
            data = { presetTeamInfo: { useTeamId: state.team } };
            break;
          case "presetteam_saveteam":
            state.changes.push(Number(params.teamId));
            state.team = Number(params.teamId);
            data = {};
            break;
          case "arena_startarea":
            data = { areaArena: state.area };
            break;
          case "arena_getarearank":
            state.rankTypes.push(params.rankType);
            if (params.rankType === 0 && state.failRankZero)
              return { command, ok: false, errorMessage: "游戏服务拒绝请求" };
            data = { rankType: params.rankType, list: state.ranks };
            break;
          case "arena_getareatarget":
            state.refresh.push(params.refresh === true);
            data = { list: params.refresh ? state.refreshed : state.pool };
            break;
          case "arena_getbattlerecord":
            data = { list: state.records };
            break;
          case "role_gettargetteam":
            data = {
              teamInfo: {
                roleId: params.targetId,
                team: { 0: { heroId: 103 } },
              },
            };
            break;
          case "fight_startlevel":
            data = { version: 9 };
            break;
          case "fight_startareaarena":
            assert.equal(params.battleVersion, 9);
            state.targets.push(Number(params.targetId));
            state.tickets!--;
            data = {
              battleId: state.targets.length,
              oppositeId: params.targetId,
            };
            break;
          default:
            throw new Error("Unexpected arena command");
        }
      return { command, data, ok: true };
    },
  };
  const client = fixture(t, undefined, { db, adapter, ...(wait && { wait }) });
  const a = await client();
  await a.call("register", 200, account());
  const add = async (name: string) =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "1", rawToken: key() }),
    ).id;
  const id = await add("甲");
  const role = "/game/roles/" + id;
  const base = role + "/arena";
  const batches = role + "/resource-batches";
  const overview = async (input: c.ArenaOverviewRequest = {}) =>
    c.ArenaOverviewSchema.parse(await a.call(base + "/overview", 200, input));
  const sync = async () =>
    c.ArenaRecordsSyncResponseSchema.parse(
      await a.call(base + "/records/sync", 200, {}),
    );
  const records = async () =>
    c.ArenaRecordsResponseSchema.parse(
      await a.call(base + "/records", 200, undefined, "GET"),
    );
  const preferences = async () =>
    c.ArenaPreferencesSchema.parse(
      await a.call(base + "/preferences", 200, undefined, "GET"),
    );
  const start = async (
    opts: Partial<Extract<c.ResourceAction, { actionId: "arena" }>> = {},
    requestId: string = randomUUID(),
  ) =>
    c.ResourceBatchSchema.parse(
      await a.call(batches, 200, {
        requestId,
        action: { actionId: "arena", count: 1, ...opts },
      }),
    );
  const end = async (batch: c.ResourceBatch) => {
    for (let i = 0; i < 30; i++) {
      await turn();
      const latest = c.ResourceBatchSchema.parse(
        await a.call(batches + "/" + batch.batchId, 200, undefined, "GET"),
      );
      if (latest.status !== "running" && latest.status !== "stopping")
        return latest;
    }
    throw new Error("Arena batch did not finish");
  };
  return {
    kick: () => conflict?.(id),
    a,
    client,
    db,
    state,
    calls,
    add,
    id,
    base,
    batches,
    role,
    overview,
    sync,
    records,
    preferences,
    start,
    end,
  };
}
