import WebSocket from "ws";
import type {
  GameProtocolAdapter,
  ProtocolCommandResponse,
  ProtocolPacketEvent,
} from "@xyzw/shared";
import { z } from "zod";
import { bon } from "../bon/codec.js";
import { MAX_OUTPUT } from "../bon/lz4.js";
import {
  commands,
  requestSchema,
  type CommandName,
} from "../commands/registry.js";
import { decodeFrame, encodeFrame } from "./frame.js";
import {
  isRoleOperation,
  matchesOperationReply,
  roleOperationCommands,
} from "../commands/roleOperations.js";

export interface GameProtocolOptions {
  readonly endpoint?: string;
  readonly allowedHosts?: readonly string[];
  readonly connectTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
  readonly maxDecompressedBytes?: number;
}
interface Socket {
  on(event: "message", fn: (raw: unknown, binary: boolean) => void): void;
  on(event: "open" | "error" | "close" | "pong", fn: () => void): void;
  send(data: Buffer): void;
  ping(): void;
  terminate(): void;
}
type Dial = (url: string, headers: Record<string, string>) => Socket;
const gameAgent = "wss://xxz-xyzw.hortorgames.com/agent";
export const battlefieldHost = "xxz-xyzw-new.hortorgames.com";
const battlefieldTarget = z.strictObject({
  sid: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  battlefieldId: z.string().min(1).max(128),
});
const perConnectionLimit = 32;
const REJECTION_MESSAGES: ReadonlyMap<number, string> = new Map([
  [200020, "出了点小问题，请尝试重启游戏解决"],
  [200160, "模块未开启"],
  [200330, "无效的ID"],
  [200400, "操作太快，请稍后再试"],
  [200760, "当前界面状态已发生变化，请重新登录"],
  [400000, "未解锁该功能或道具不存在"],
  [400010, "物品数量不足"],
  [400122, "宝箱数量不符合要求，错误码 400122"],
  [400180, "钓鱼积分不足，暂无法兑换（错误码 400180）"],
  [400190, "没有可领取的签到奖励"],
  [600020, "不满足图鉴升级条件，错误码 600020"],
  [700010, "任务未达成完成条件"],
  [700020, "已经领取过这个任务"],
  [800040, "没有可领取的挂机奖励"],
  [1000020, "今天已经领取过奖励了"],
  [1100010, "本周限购奖励已领取"],
  [1300050, "请修改采购次数"],
  [1400010, "没有购买该月卡，不能领取每日奖励"],
  [1500010, "已经全部通关"],
  [1500020, "能量不足"],
  [1500040, "上座塔的奖励未领取"],
  [2100010, "活动未开放"],
  [2300070, "未加入俱乐部"],
  [2300190, "今天已经签到过了"],
  [2300250, "俱乐部BOSS今日攻打次数已用完"],
  [2300370, "俱乐部商品购买数量超出上限"],
  [2600030, "尚未到咸王梦境的开启时间"],
  [3300050, "购买数量超出限制"],
  [3300060, "扫荡条件不满足"],
  [3500020, "没有可领取的奖励"],
  [4100020, "当前暂无可匹配的竞技场对手"],
  [4800040, "俱乐部没有报名"],
  [4800080, "不在规定时间内或未到报名阶段"],
  [7900021, "换皮闯关当前不可开启（错误码 7900021）"],
  [7900023, "已达到使用次数上限"],
  [12000050, "今日发车次数已达上限"],
  [12000060, "不在发车时间内"],
  [12000116, "今日已领取免费奖励"],
  [12300040, "没有空格子了"],
  [12300080, "未达到解锁条件"],
  [12400000, "挂机奖励领取过于频繁"],
  [12400160, "请先开始功法残卷收集"],
]);
const responseCommands = new Map<string, CommandName>(
  (Object.keys(commands) as CommandName[]).map((cmd) => [cmd + "resp", cmd]),
);
for (const cmd of Object.keys(roleOperationCommands)) {
  if (isRoleOperation(cmd))
    responseCommands.set(cmd.replaceAll("_", "") + "resp", cmd);
}
responseCommands.set("trump_change_resp", "trump_change");
responseCommands.set("itemopenpackresp", "item_openpack");
responseCommands.set("itemopenboxresp", "item_openbox");
responseCommands.set("arenagetarearankresp", "arena_getarearank");
responseCommands.set("rankgetserverrankresp", "rank_getserverrank");
responseCommands.set("legiongetarearankresp", "legion_getarearank");
responseCommands.set(
  "legionwargetgoldmonthwarrankresp",
  "legionwar_getgoldmonthwarrank",
);
responseCommands.set("legion_getinforresp", "legion_getinfo");
responseCommands.set(
  "evotowergetlegionjoinmembersresp",
  "evotower_getlegionjoinmembers",
);
responseCommands.set("fightstartpvpresp", "fight_startpvp");
responseCommands.set("rolegetroleinforesp", "role_getroleinfo");
responseCommands.set("friendlistresp", "friend_list");
responseCommands.set("friendgetfollowinforesp", "friend_getfollowinfo");
responseCommands.set("rankgetroleinforesp", "rank_getroleinfo");
responseCommands.set("fightstartlevelresp", "fight_startlevel");
responseCommands.set("fight_startlevel", "fight_startlevel");
responseCommands.set("arenagetbattlerecordresp", "arena_getbattlerecord");
responseCommands.set("rolegettargetteamresp", "role_gettargetteam");
responseCommands.set("arenastartarearesp", "arena_startarea");
responseCommands.set("arenagetareatargetresp", "arena_getareatarget");
responseCommands.set("fightstartareaarenaresp", "fight_startareaarena");
responseCommands.set("legiongetinfobyidresp", "legion_getinfobyid");
responseCommands.set("legiongetopponentresp", "legion_getopponent");
responseCommands.set("legiongetwarrankresp", "legion_getwarrank");
responseCommands.set("legiongetpayloadbfresp", "legion_getpayloadbf");
responseCommands.set("legiongetpayloadtaskresp", "legion_getpayloadtask");
responseCommands.set("legiongetpayloadrecordresp", "legion_getpayloadrecord");
responseCommands.set(
  "legiongetpayloadkillrecordresp",
  "legion_getpayloadkillrecord",
);
// Store_BuyResp can acknowledge either a single purchase or the saved list.
const isStoreBuy = (cmd: CommandName) =>
  cmd === "store_buy" || cmd === "store_purchase";
const isRoleRead = (cmd: CommandName) =>
  cmd === "role_getroleinfo" || cmd === "rank_getroleinfo";
responseCommands.set("evotowerinforesp", "evotower_getinfo");
responseCommands.set("mergeboxinforesp", "mergebox_getinfo");
responseCommands.set("studyresp", "study_startgame");
const dailyWrites = new Set<CommandName>([
  "activity_claimtaskreward",
  "task_claimdailypoint",
  "task_claimdailyreward",
  "task_claimweekreward",
  "dungeon_selecthero",
]);
for (const command of dailyWrites)
  responseCommands.set(command.replaceAll("_", "") + "resp", command);
const syncReplies = new Set(["syncresp", "syncrewardresp", "sync_reward_resp"]);
// This reply is shared by unrelated activities. Only an exact sequence
// can link it to our pending task claim. CommonRewardNotify is a push.
const activityRewardReplies = new Set(["activity_rewardresp", "activityrewardresp"]);
const claimEcho = z.object({
  activityId: z.int().positive().optional(),
  missionId: z.int().positive().optional(),
  taskId: z.int().positive().optional(),
  rewardId: z.int().positive().optional(),
});
const dial: Dial = (url, headers) =>
  new WebSocket(url, {
    headers,
    followRedirects: false,
    perMessageDeflate: false,
    maxPayload: MAX_OUTPUT + 65536,
  });
type Pending = {
  name: CommandName;
  claimId?: number;
  activityId?: number;
  finish: (data?: unknown, error?: string) => void;
};
type Channel = {
  battlefieldId?: string;
  socket: Socket;
  ready: boolean;
  ack: number;
  seq: number;
  pending: Map<number, Pending>;
  numberedOnly: Set<CommandName>;
  rewardReadback?: "role_getroleinfo" | "activity_get" | "done";
  close: () => void;
};

export function createClient(
  options: GameProtocolOptions = {},
  open: Dial = dial,
): GameProtocolAdapter {
  const limit = z
    .int()
    .positive()
    .max(MAX_OUTPUT)
    .parse(options.maxDecompressedBytes ?? MAX_OUTPUT);
  const duration = z.int().positive().max(60000);
  const timeout = duration.parse(options.connectTimeoutMs ?? 10000);
  const commandTimeout = duration.parse(options.commandTimeoutMs ?? 10000);
  const url = options.endpoint ? new URL(options.endpoint) : null;
  if (
    url &&
    (url.protocol !== "wss:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.port ||
      !options.allowedHosts?.includes(url.hostname) ||
      !z.hostname().safeParse(url.hostname).success)
  )
    throw new Error("Invalid game endpoint");
  const channels = new Map<string, Channel>();
  // A terminal frame can arrive immediately after open, before the scheduler
  // gets its first turn. Retain only the category until the next call.
  const expiredOnOpen = new Set<string>();
  const listeners = new Set<(event: ProtocolPacketEvent) => void>();
  const conflicts = new Set<(id: string) => void>();
  return {
    adapterName: "bon-wss",
    isStub: false,
    connectionStats() {
      let connected = 0,
        pendingCommands = 0;
      for (const channel of channels.values()) {
        if (channel.ready) connected++;
        pendingCommands += channel.pending.size;
      }
      return {
        connecting: channels.size - connected,
        connected,
        pendingCommands,
        perConnectionLimit,
      };
    },
    getStatus(id) {
      if (!url) return "unconfigured";
      const channel = channels.get(id);
      return !channel
        ? "disconnected"
        : channel.ready
          ? "connected"
          : "connecting";
    },
    onPacket(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onLoginConflict(fn) {
      conflicts.add(fn);
      return () => conflicts.delete(fn);
    },
    async disconnect(id) {
      expiredOnOpen.delete(id);
      channels.get(id)?.close();
    },
    async connect(id, token, battlefield) {
      const target = battlefield
        ? battlefieldTarget.parse(battlefield)
        : undefined;
      if (
        target &&
        (url?.href !== gameAgent ||
          !options.allowedHosts?.includes(battlefieldHost))
      )
        throw new Error("Battlefield unavailable");
      if (
        !url ||
        !id ||
        !/^[^\p{Cc}]{8,4096}$/u.test(token) ||
        !token.trim() ||
        (url.href !== gameAgent && !/^[!-~]+$/.test(token))
      )
        throw new Error("Invalid connection parameters");
      expiredOnOpen.delete(id);
      channels.get(id)?.close();
      let socket: Socket;
      try {
        if (url.href === gameAgent) {
          const endpoint = target
            ? "wss://" + battlefieldHost + "/agent"
            : gameAgent;
          const route = target ? "&sid2=" + encodeURIComponent(target.sid) : "";
          socket = open(
            endpoint +
              "?p=" +
              encodeURIComponent(token) +
              "&e=x" +
              route +
              "&lang=chinese",
            {},
          );
        } else socket = open(url.href, { Authorization: "Bearer " + token });
      } catch {
        throw new Error("Game connection failed");
      }
      return new Promise<void>((resolve, reject) => {
        let heartbeat: NodeJS.Timeout | undefined;
        let alive = true;
        const timer = setTimeout(close, timeout);
        const channel: Channel = {
          battlefieldId: target?.battlefieldId,
          socket,
          ready: false,
          ack: 0,
          seq: 0,
          pending: new Map(),
          numberedOnly: new Set(),
          close,
        };
        channels.set(id, channel);
        function close() {
          terminate("连接已断开");
        }
        function terminate(reason: string) {
          if (channels.get(id) !== channel) return;
          channels.delete(id);
          clearTimeout(timer);
          clearInterval(heartbeat);
          if (!channel.ready) reject(new Error("Game connection failed"));
          for (const waiter of channel.pending.values())
            waiter.finish(undefined, reason);
          socket.terminate();
        }
        socket.on("error", close);
        socket.on("close", close);
        socket.on("pong", () => {
          alive = true;
        });
        socket.on("open", () => {
          if (channels.get(id) !== channel) return;
          clearTimeout(timer);
          channel.ready = true;
          heartbeat = setInterval(() => {
            if (!alive) return close();
            alive = false;
            try {
              socket.ping();
            } catch {
              close();
            }
          }, 20000).unref();
          resolve();
        });
        socket.on("message", (raw, binary) => {
          if (channels.get(id) !== channel || !channel.ready) return;
          try {
            if (!binary || !Buffer.isBuffer(raw))
              return terminate("游戏回包解析失败");
            const msg = decodeFrame(raw, limit);
            if (msg.terminal) {
              if (msg.tokenExpired) {
                if (channel.seq === 0 && !channel.battlefieldId) {
                  if (expiredOnOpen.size >= 1024)
                    expiredOnOpen.delete(expiredOnOpen.values().next().value!);
                  expiredOnOpen.add(id);
                }
                terminate("游戏角色凭证已过期");
              } else close();
              if (msg.loginConflict) for (const notify of conflicts) notify(id);
              return;
            }
            if (msg.seq !== undefined) channel.ack = msg.seq;
            const reply = msg.cmd?.toLowerCase();
            const named = responseCommands.get(reply ?? "");
            const matches = (name: CommandName) =>
              name === named || (named === "store_buy" && isStoreBuy(name));
            const waiter = msg.resp
              ? channel.pending.get(msg.resp)
              : [...channel.pending.values()].find(
                  (item) =>
                    !channel.numberedOnly.has(item.name) && matches(item.name),
                );
            if (!waiter) return;
            if (channel.rewardReadback && (!msg.resp || named !== waiter.name))
              return;
            // Each fight uses the same payload. A duplicate without the
            // original request number cannot acknowledge the following level.
            if (waiter.name === "team_setteam" || waiter.name === "towers_start" ||
                waiter.name === "towers_fight") {
              if (!msg.resp) return;
              const teamSync = waiter.name === "team_setteam" && reply === "syncteamresp";
              if (!teamSync && named !== waiter.name && !(msg.code && !reply)) return;
            }
            // Accept a shared box reply only when correlated to this pack.
            // Never settle a write using an unnumbered shared reply or push.
            const packBoxReply =
              waiter.name === "item_openpack" && !!msg.resp && named === "item_openbox";
            if (waiter.name === "item_openpack") {
              if (msg.resp === 0) return;
              if (
                named !== waiter.name && !packBoxReply &&
                !(msg.resp && (reply === undefined || syncReplies.has(reply)))
              ) return;
              channel.numberedOnly.add(waiter.name);
            }
            if (dailyWrites.has(waiter.name)) {
              // A push's own seq is not an echo of our request. Only an
              // exact, dedicated response can be matched by name alone.
              if (msg.resp === 0) return;
              const activityReward = waiter.name === "activity_claimtaskreward" &&
                !!msg.resp && activityRewardReplies.has(reply ?? "");
              if (
                named !== waiter.name && !activityReward &&
                !(msg.resp && (reply === undefined || syncReplies.has(reply)))
              )
                return;
              if (waiter.claimId !== undefined) {
                const echo = claimEcho.safeParse(msg.body);
                if (!echo.success) return;
                if (waiter.activityId !== undefined && echo.data.activityId !== undefined &&
                    waiter.activityId !== echo.data.activityId) return;
                const id =
                  waiter.name === "task_claimdailypoint"
                    ? echo.data.taskId
                    : waiter.name === "activity_claimtaskreward"
                      ? echo.data.missionId : echo.data.rewardId;
                if (id !== undefined && id !== waiter.claimId) return;
              }
              // A duplicate named acknowledgement must not complete the
              // next tier of the same claim on this connection.
              channel.numberedOnly.add(waiter.name);
            }
            // Both box operations can receive item_openboxresp. Only a
            // matching sequence distinguishes a points claim from an open.
            const pointsReply =
              msg.resp &&
              named === "item_openbox" &&
              waiter.name === "item_batchclaimboxpointreward";
            // Only the echoed request sequence can distinguish this legacy
            // player-card reply from the current login's own role profile.
            const rankedReply =
              msg.resp &&
              named === "role_getroleinfo" &&
              waiter.name === "rank_getroleinfo";
            if (isRoleOperation(waiter.name)) {
              if (!matchesOperationReply(waiter.name, msg.cmd, !!msg.resp))
                return;
            } else if (
              named &&
              !matches(waiter.name) &&
              !pointsReply &&
              !packBoxReply &&
              !rankedReply
            )
              return;
            if (
              msg.code &&
              !(waiter.name === "pkroom_appoint" && msg.code === 11900050)
            ) {
              const detail = REJECTION_MESSAGES.get(msg.code);
              waiter.finish(
                undefined,
                detail
                  ? `游戏服务拒绝请求（${detail}）`
                  : `游戏服务拒绝请求（错误码 ${msg.code}）`,
              );
              return;
            }
            const data = commands[waiter.name].response.parse(msg.body);
            waiter.finish(data);
            for (const fn of listeners)
              fn({
                roleId: id,
                command: waiter.name,
                receivedAt: new Date().toISOString(),
                payload: data,
              });
          } catch {
            terminate("游戏回包解析失败");
          }
        });
      });
    },
    async sendCommand(id, request) {
      const parsed = requestSchema.parse(request);
      const { command } = parsed;
      const channel = channels.get(id);
      if (!channel && expiredOnOpen.delete(id))
        return { ok: false, command, errorMessage: "游戏角色凭证已过期" };
      if (!channel?.ready || channel.pending.size >= perConnectionLimit)
        return { ok: false, command, errorMessage: "连接不可用或队列已满" };
      if (channel.rewardReadback) {
        if (channel.rewardReadback !== command || channel.pending.size)
          return { ok: false, command, errorMessage: "指令超时，仅允许核对本次结果" };
        channel.rewardReadback = command === "role_getroleinfo" ? "activity_get" : "done";
      }
      const war =
        command === "war_enterbattlefield" ||
        command === "war_getbattlefieldinfo";
      if (
        war !== !!channel.battlefieldId ||
        (war && parsed.payload?.battlefieldId !== channel.battlefieldId)
      )
        return { ok: false, command, errorMessage: "战场与当前连接不匹配" };
      // Once two requests overlap, even a later single waiter could get the other's reply.
      function requireSequence() {
        channel!.numberedOnly.add(command);
        if (isStoreBuy(command)) {
          channel!.numberedOnly.add("store_buy");
          channel!.numberedOnly.add("store_purchase");
        }
        if (isRoleRead(command)) {
          channel!.numberedOnly.add("role_getroleinfo");
          channel!.numberedOnly.add("rank_getroleinfo");
        }
        if (isRoleOperation(command)) {
          for (const name of Object.keys(roleOperationCommands))
            if (isRoleOperation(name)) channel!.numberedOnly.add(name);
        }
      }
      if (
        [...channel.pending.values()].some(
          (p) =>
            p.name === command ||
            (isStoreBuy(p.name) && isStoreBuy(command)) ||
            (isRoleOperation(p.name) && isRoleOperation(command)) ||
            (isRoleRead(p.name) && isRoleRead(command)),
        )
      )
        requireSequence();
      const seq = ++channel.seq;
      const payload = commands[command].payload.parse(parsed.payload ?? {});
      const body = bon.encode(payload);
      const claimId = dailyWrites.has(command)
        ? "taskId" in payload
          ? payload.taskId
          : "rewardId" in payload
            ? payload.rewardId
            : "missionId" in payload ? payload.missionId : undefined
        : undefined;
      const frame = encodeFrame({
        ...(channel.battlefieldId ? { hint: channel.battlefieldId } : {}),
        ack: channel.ack,
        cmd: command,
        seq,
        time: Date.now(),
        body,
      });
      return new Promise<ProtocolCommandResponse>((resolve) => {
        const timer = setTimeout(() => {
          requireSequence();
          finish(undefined, "指令超时");
          // Only a sole reward command may drain its two verification reads. Seal the
          // connection against all writes and late/unrelated acknowledgments.
          if (url?.href === gameAgent) {
            if (
              (command === "activity_claimtaskreward" || command === "item_openpack") &&
              !channel.pending.size
            )
              channel.rewardReadback = "role_getroleinfo";
            else channel.close();
          }
        }, parsed.timeoutMs ?? commandTimeout);
        function finish(data?: unknown, errorMessage?: string) {
          clearTimeout(timer);
          channel?.pending.delete(seq);
          resolve(
            errorMessage
              ? { command, ok: false, errorMessage }
              : { command, ok: true, data },
          );
        }
        const activityId = command === "activity_claimtaskreward" && "activityId" in payload
          ? payload.activityId : undefined;
        channel.pending.set(seq, { name: command, claimId, activityId, finish });
        try {
          channel.socket.send(frame);
        } catch {
          channel.close();
        }
      });
    },
  };
}
