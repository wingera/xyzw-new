import { z } from "zod";
import { automationCommands } from "./automation.js";
import { roleOperationCommands } from "./roleOperations.js";

const response = z.record(z.string(), z.unknown());
const mergeActivity = z.strictObject({ actType: z.literal(1) });
const gridPosition = z.strictObject({
  gridX: z.int().min(0).max(31),
  gridY: z.int().min(0).max(31),
});
const id = z.int().positive(),
  batch = id.max(10);
const targetedBattle = z.strictObject({ targetId: id, battleVersion: id });
const apexTeam = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_:-]+$/);
const skin = z.strictObject({ actId: id.min(1000000).max(9999999) });
const challenge = skin.extend({ towerType: id.max(6) });
const battlefield = z.string().min(1).max(128);
const query = (title: string) => ({
  title,
  payload: z.strictObject({}),
  response,
});
const campFormation = z.strictObject({
  lordWeaponId: z.int().nonnegative(),
  petUId: z.literal(""),
  battleTeam: z
    .record(z.string().regex(/^[0-4]$/), id)
    .refine(
      (t) =>
        Object.keys(t).length > 0 &&
        new Set(Object.values(t)).size === Object.keys(t).length,
    ),
});
export const commands = {
  ...roleOperationCommands,
  club_attackmonster: {
    title: "营地宠物空投",
    payload: z.strictObject({
      useItem: z.literal(false),
      teamSetParams: campFormation,
    }),
    response,
  },
  item_consume: {
    title: "使用一支推图火把",
    payload: z.strictObject({
      itemId: z.literal([1008, 1009, 1010]),
      quantity: z.literal(1),
    }),
    response,
  },
  ...automationCommands,
  role_getroleinfo: query("角色信息"),
  presetteam_getinfo: query("预设阵容"),
  system_getdatabundlever: query("游戏配置版本"),
  task_claimachievement: {
    title: "领取成就",
    payload: z.strictObject({ achievementId: id.max(10000) }),
    response,
  },
  task_claimdailypoint: {
    title: "领取日常任务积分",
    payload: z.strictObject({ taskId: id.max(1000) }),
    response,
  },
  task_claimdailyreward: {
    title: "领取日常活跃度奖励",
    payload: z.strictObject({ rewardId: id.max(1000) }),
    response,
  },
  task_claimweekreward: {
    title: "领取周常活跃度奖励",
    payload: z.strictObject({ rewardId: id.max(1000) }),
    response,
  },
  lordweapon_changedefaultweapon: {
    title: "切换玩具",
    payload: z.strictObject({ weaponId: z.int().nonnegative() }),
    response,
  },
  artifact_load: {
    title: "装备空闲鱼灵",
    payload: z.strictObject({
      heroId: id,
      itemId: id,
      pearlId: z.int().nonnegative(),
      targetHeroId: z.literal(-1).optional(),
    }),
    response,
  },
  hero_gointobattle: {
    title: "武将上阵",
    payload: z.strictObject({ slot: z.int().min(0).max(5), heroId: id }),
    response,
  },
  hero_gobackbattle: {
    title: "武将下阵",
    payload: z.strictObject({ slot: z.int().min(0).max(5) }),
    response,
  },
  arena_getbattlerecord: query("竞技场战报"),
  legion_getinfo: query("俱乐部"),
  legion_getinfobyid: {
    title: "俱乐部公告",
    payload: z.strictObject({ legionId: z.string().regex(/^[1-9]\d{0,31}$/) }),
    response,
  },
  legion_getbattlefield: query("盐场报名阶段"),
  legion_getopponent: {
    title: "盐场实时分组",
    payload: z.strictObject({
      phase: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[^\p{Cc}]+$/u),
      battlefieldId: battlefield,
    }),
    response,
  },
  legion_getwarrank: {
    title: "盐场历史分组",
    payload: z.strictObject({
      date: z
        .string()
        .regex(/^\d{4}\/\d{2}\/\d{2}$/)
        .refine((v) => z.iso.date().safeParse(v.replaceAll("/", "-")).success),
    }),
    response,
  },
  warguess_getlegionwarresult: {
    title: "盐场历史积分",
    payload: z.strictObject({ battlefieldId: battlefield }),
    response,
  },
  war_enterbattlefield: {
    title: "进入盐场",
    payload: z.strictObject({
      battlefieldId: battlefield,
      useGzip: z.literal(true),
    }),
    response,
  },
  war_getbattlefieldinfo: {
    title: "盐场快照",
    payload: z.strictObject({ battlefieldId: battlefield }),
    response,
  },
  legion_signup: query("盐场报名"),
  legion_getpayloadlegioninfo: query("蟠桃报名状态"),
  legion_payloadsignup: query("蟠桃报名"),
  evotower_claimorderpassdailyreward: query("怪异塔战令每日奖励"),
  legion_getbattlefieldid: {
    title: "盐场场次",
    payload: z.strictObject({
      date: z.string().regex(/^\d{4}\/\d{2}\/\d{2}$/),
    }),
    response,
  },
  legion_getlegionwarscore: {
    title: "盐场实时积分",
    payload: z.strictObject({ battlefieldId: battlefield }),
    response,
  },
  legionwar_getkillrecord: {
    title: "盐场成员统计",
    payload: z.strictObject({ bfId: battlefield }),
    response,
  },
  club_getinfo: query("营地"),
  apex_getroleinfo: query("巅峰"),
  apex_getguesslist: {
    title: "逐鹿竞猜对阵",
    payload: z.strictObject({
      scheduleId: id.max(312),
      idx: z.int().min(0).max(200),
    }),
    response,
  },
  apex_guess: {
    title: "逐鹿竞猜",
    payload: z.strictObject({ teamId: apexTeam }),
    response,
  },
  apex_getvotelist: {
    title: "逐鹿助威榜",
    payload: z.strictObject({
      round: id.max(12),
      groupId: id,
      idx: z.int().min(0).max(200),
    }),
    response,
  },
  apex_vote: {
    title: "逐鹿助威",
    payload: z.strictObject({
      round: id.max(12),
      teamId: apexTeam,
      voteCnt: z.literal(1),
    }),
    response,
  },
  fight_startlevel: query("关卡"),
  fight_calcleveltime: query("关卡耗时"),
  activity_get: query("月度任务"),
  activity_claimtaskreward: {
    title: "领取雪场假日悬赏档位",
    payload: z.discriminatedUnion("activityId", [
      z.strictObject({ activityId:z.literal(2701011),missionId:z.int().min(101).max(200) }),
      z.strictObject({ activityId:z.literal(2701016),missionId:z.int().min(401).max(500) }),
    ]),
    response,
  },
  activity_claimweekactreward: {
    title: "招募周自选奖励",
    payload: z.strictObject({
      typ: z.literal(1),
      selectRewardsMap: z
        .record(z.string().regex(/^(?:0|[1-9]\d?)$/), id.max(100))
        .refine((v) => Object.keys(v).length > 0),
    }),
    response,
  },
  rank_getserverrank: query("区服排行"),
  arena_getarearank: {
    title: "竞技场分区榜 / 巅峰榜",
    payload: z.strictObject({ rankType: z.literal([0, 1]) }),
    response,
  },
  legion_getarearank: query("俱乐部区域榜"),
  legionwar_getgoldmonthwarrank: {
    title: "黄金月度积分榜",
    payload: z
      .strictObject({
        startRank: z.literal([1, 101, 201, 301, 401]),
        endRank: z.literal([100, 200, 300, 400, 500]),
      })
      .refine(({ startRank, endRank }) => endRank === startRank + 99),
    response,
  },
  evotower_getlegionjoinmembers: query("怪异塔成员推进"),
  saltroad_getwartype: {
    title: "伟大航路岛屿",
    payload: z.strictObject({
      date: z.string().regex(/^\d{4}\/\d{2}\/\d{2}$/),
    }),
    response,
  },
  saltroad_getsaltroadwartotalrank: {
    title: "伟大航路积分榜",
    payload: z.strictObject({
      date: z.string().regex(/^\d{6}$/),
      startRank: z.literal(1),
      endRank: z.literal([80, 200, 500, 1000]),
    }),
    response,
  },
  evotower_getinfo: query("怪异塔"),
  team_setteam: {
    title: "设置换皮专属阵容",
    payload: campFormation.extend({
      teamType: z.literal(6),
      cCMonsterId: z.literal(0),
    }),
    response,
  },
  towers_getinfo: { title: "换皮闯关进度", payload: skin, response },
  towers_start: { title: "开启换皮闯关", payload: challenge, response },
  towers_fight: { title: "挑战换皮关卡", payload: challenge, response },
  evotower_claimlegiontask: {
    title: "怪异塔俱乐部奖励",
    payload: z.strictObject({ taskId: id.min(4).max(9) }),
    response,
  },
  pkroom_getfightroominfo: query("官方赛事房间"),
  pkroom_appoint: query("预约赛事"),
  pkroom_appointreward: query("领取赛事预约奖励"),
  book_claimpointreward: query("图鉴领奖"),
  mergebox_getinfo: { title: "合成进度", payload: mergeActivity, response },
  mergebox_claimfreeenergy: {
    title: "免费钥匙",
    payload: mergeActivity,
    response,
  },
  mergebox_claimmergeprogress: {
    title: "合成奖励",
    payload: mergeActivity.extend({ taskId: id }),
    response,
  },
  mergebox_openbox: {
    title: "怪异塔开箱",
    payload: mergeActivity.extend({ pos: gridPosition }),
    response,
  },
  mergebox_mergeitem: {
    title: "合成同类道具",
    payload: mergeActivity
      .extend({ sourcePos: gridPosition, targetPos: gridPosition })
      .refine(
        ({ sourcePos: a, targetPos: b }) =>
          a.gridX !== b.gridX || a.gridY !== b.gridY,
      ),
    response,
  },
  arena_startarea: query("进入竞技场分区"),
  arena_getareatarget: {
    title: "竞技场对手",
    payload: z.strictObject({ refresh: z.boolean().optional() }),
    response,
  },
  legion_getpayloadrecord: query("蟠桃战报"),
  legion_getpayloadtask: query("蟠桃参战俱乐部"),
  legion_getpayloadbf: query("蟠桃实时对阵"),
  legion_getpayloadkillrecord: {
    title: "蟠桃击杀统计",
    payload: z.strictObject({ date: z.string().regex(/^\d{6}$/) }),
    response,
  },
  club_getdefenserecord: {
    title: "营地防守记录",
    payload: z.strictObject({ targetId: id, targetIsMirror: z.boolean() }),
    response,
  },
  club_getattackrecord: query("营地个人进攻记录"),
  club_getgrouprank: query("营地分组榜"),
  club_getrolerank: query("营地个人榜"),
  club_getdrawrecord: {
    title: "营地抽奖记录",
    payload: z.strictObject({ replace: z.literal(false), page: id.max(100) }),
    response,
  },
  club_gettargetteam: {
    title: "营地对手",
    payload: z.strictObject({ targetId: id }),
    response,
  },
  club_taskclaim: {
    title: "营地领奖",
    payload: z.strictObject({
      confId: z.literal([1, 5, 6, 7, 8, 9, 10, 11, 12, 13]),
    }),
    response,
  },
  club_attack: {
    title: "营地挑战",
    payload: z.strictObject({
      nodeId: z.int().nonnegative(),
      targetId: id,
      targetIsMirror: z.boolean().optional(),
      useDiamond: z.literal(0).optional(),
      challengeCnt: z.int().nonnegative(),
      failCnt: z.int().nonnegative(),
      useItem: z.literal(false),
      teamSetParams: campFormation,
    }),
    response,
  },
  legion_signin: query("俱乐部签到"),
  system_claimhangupreward: query("挂机奖励"),
  system_mysharecallback: {
    title: "日常分享",
    payload: z.strictObject({
      isSkipShareCard: z.literal(true),
      type: z.literal([2, 3]),
    }),
    response,
  },
  mail_claimallattachment: {
    title: "邮箱领奖",
    payload: z.strictObject({ category: z.literal(0) }),
    response,
  },
  discount_getdiscountinfo: query("每日特惠领取状态"),
  discount_claimreward: {
    title: "每日特惠",
    payload: z.strictObject({ discountId: z.literal(1) }),
    response,
  },
  card_claimreward: {
    title: "福利卡",
    payload: z.strictObject({ cardId: z.literal([1, 4003]) }),
    response,
  },
  system_signinreward: query("每日登录奖励"),
  system_sevenreward: {
    title: "七日签到",
    payload: z.strictObject({ day: id.max(7) }),
    response,
  },
  system_claimhanguporder: query("挂机达标奖励"),
  system_hangupupgrade: {
    title: "升级挂机奖励",
    payload: z.strictObject({ upgradeNum: z.literal(1) }),
    response,
  },
  collection_goodslist: query("珍宝阁列表"),
  store_getpurchase: query("黑市采购清单"),
  store_goodslist: {
    title: "黑市商品",
    payload: z.strictObject({ storeId: z.literal(1) }),
    response,
  },
  store_buy: {
    title: "黑市单件购买",
    payload: z.strictObject({ goodsId: id.max(16) }),
    response,
  },
  legion_storegoodslist: query("俱乐部商店限购"),
  legion_storebuygoods: {
    title: "俱乐部商品",
    payload: z.strictObject({
      id: z.literal([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 101, 102, 103, 104, 201, 202,
        203, 204, 205,
      ]),
      num: z.literal(0).optional(),
    }),
    response,
  },
  system_buygold: {
    title: "每日点金",
    payload: z.strictObject({ buyNum: z.literal(1) }),
    response,
  },
  legacy_claimhangup: query("领取功法残卷"),
  legacy_getinfo: query("功法进度"),
  legacy_claimgifttask: {
    title: "领取赠送上限任务",
    payload: z.strictObject({ id: id.max(5) }),
    response,
  },
  fight_startgenie: {
    title: "灯神挑战",
    payload: z.strictObject({
      genieId: id.max(5),
      lordWeaponId: z.int().nonnegative(),
      petUId: z.literal("").optional(),
      battleTeam: z
        .record(z.string().regex(/^[0-4]$/), id)
        .refine(
          (t) =>
            Object.keys(t).length > 0 &&
            new Set(Object.values(t)).size === Object.keys(t).length,
        ),
    }),
    response,
  },
  store_purchase: {
    title: "黑市采购",
    payload: z.strictObject({ goodsId: z.literal(1).optional() }),
    response,
  },
  collection_claimfreereward: query("珍宝阁免费福利"),
  bottlehelper_getinfo: query("盐罐助手进度"),
  bottlehelper_claim: query("领取盐罐"),
  study_startgame: query("每周答题"),
  study_answer: {
    title: "提交答案",
    payload: z.strictObject({
      id: z.union([id, z.string().min(1).max(64)]),
      questionId: z.tuple([id]),
      option: z.tuple([z.literal([1, 2])]),
    }),
    response,
  },
  study_claimreward: {
    title: "答题领奖",
    payload: z.strictObject({ rewardId: id.max(10) }),
    response,
  },
  bottlehelper_stop: {
    title: "停止盐罐计时",
    payload: z.strictObject({ bottleType: z.literal(-1) }),
    response,
  },
  bottlehelper_start: {
    title: "开始盐罐计时",
    payload: z.strictObject({ bottleType: z.literal(-1) }),
    response,
  },
  item_batchclaimboxpointreward: query("领取宝箱积分奖励"),
  bosstower_getinfo: query("Boss 塔进度"),
  bosstower_startboss: query("挑战 Boss 塔"),
  fight_startdungeon: {
    title: "挑战咸王梦境",
    payload: z.strictObject({ heroId: id.min(101).max(599) }),
    response,
  },
  dungeon_selecthero: {
    title: "咸王梦境开局选将",
    payload: z.strictObject({
      battleTeam: z
        .record(z.string().regex(/^[0-4]$/), id.min(101).max(599))
        .refine(
          (t) =>
            Object.keys(t).length >= 1 &&
            Object.keys(t).length <= 5 &&
            new Set(Object.values(t)).size === Object.keys(t).length,
        ),
    }),
    response,
  },
  artifact_exchange: query("钓鱼积分兑换"),
  fight_startlegionboss: query("俱乐部 Boss"),
  fight_startboss: {
    title: "每日咸王考验",
    payload: z.strictObject({ bossId: z.int().min(9901).max(9905) }),
    response,
  },
  fight_starttower: query("咸将塔"),
  evotower_claimreward: query("怪异塔宝箱"),
  evotower_readyfight: query("准备怪异塔挑战"),
  evotower_fight: {
    title: "怪异塔挑战",
    payload: z.strictObject({
      battleNum: z.literal(1),
      winNum: z.literal(1),
      isSkip: z.literal(false),
      isAuto: z.literal(false).optional(),
    }),
    response,
  },
  dungeon_buymerchant: {
    title: "梦境商人",
    payload: z
      .strictObject({
        id: z.int().min(1).max(3),
        index: z.int().min(0).max(7),
        pos: z.int().min(0).max(31),
      })
      .refine(({ id, index }) => id !== 1 || index <= 6),
    response,
  },
  genie_sweep: {
    title: "灯神扫荡",
    payload: z.union([
      z.strictObject({
        genieId: z.int().min(1).max(4),
        sweepCnt: z.literal(1).optional(),
      }),
      z.strictObject({ genieId: z.literal(5), sweepCnt: z.literal(1) }),
    ]),
    response,
  },
  genie_buysweep: query("领取扫荡卷"),
  gacha_drawreward: {
    title: "免费扭蛋",
    payload: z.strictObject({ num: z.literal(1), isGroup: z.literal(false) }),
    response,
  },
  presetteam_saveteam: {
    title: "切换阵容",
    payload: z.strictObject({ teamId: z.int().min(1).max(6) }),
    response,
  },
  fight_level: {
    title: "挑战关卡",
    payload: z.strictObject({ battleVersion: id }),
    response,
  },
  legionwar_getdetails: {
    title: "盐场详情",
    payload: z.strictObject({
      date: z.string().regex(/^\d{4}\/\d{2}\/\d{2}$/),
    }),
    response,
  },
  role_gettargetteam: {
    title: "对手",
    payload: z.strictObject({
      targetId: id,
      teamType: z.int().nonnegative().optional(),
      cCMonsterId: z.int().nonnegative().optional(),
    }),
    response,
  },
  friend_batch: {
    title: "日常好友赠领",
    payload: z.strictObject({ friendId: z.literal(0) }),
    response,
  },
  friend_list: query("好友列表"),
  friend_getfollowinfo: {
    title: "本人的关注列表",
    payload: z.strictObject({ friendId: id }),
    response,
  },
  rank_getroleinfo: {
    title: "所选玩家公开资料",
    payload: z.strictObject({
      roleId: id,
      includeBottleTeam: z.literal(false),
      isSearch: z.literal(false),
      bottleType: z.literal(0),
      includeHero: z.literal(true),
      includeHeroDetail: z.literal(true),
      includePearl: z.literal(true).optional(),
    }),
    response,
  },
  fight_startpvp: {
    title: "切磋",
    payload: targetedBattle,
    response,
  },
  fight_startareaarena: {
    title: "竞技场",
    payload: targetedBattle,
    response,
  },
  item_openpack: {
    title: "开启雪场活动普通道具",
    payload: z.strictObject({
      itemId: z.literal([5304, 5311]), number: z.int().min(1).max(999), index: z.literal(0),
    }),
    response,
  },
  item_openbox: {
    title: "开箱",
    payload: z.strictObject({
      itemId: z.int().min(2001).max(2005),
      number: z.union([id.max(30), z.literal(100)]),
    }).refine(({ itemId, number }) =>
      number <= 10 ||
      (itemId === 2001 && (number === 100 || number === 30)) ||
      (itemId >= 2002 && itemId <= 2004 && number <= 30)),
    response,
  },
  hero_recruit: {
    title: "招募",
    payload: z.union([
      z.strictObject({
        recruitType: z.literal(1),
        recruitNumber: z.literal([1, 10, 30]),
        byClub: z.literal(false),
      }),
      z.strictObject({
        recruitType: z.literal(3),
        recruitNumber: z.literal(1),
        byClub: z.literal(false).optional(),
      }),
    ]),
    response,
  },
  artifact_lottery: {
    title: "钓鱼",
    payload: z.strictObject({
      type: z.literal([1, 2]),
      lotteryNumber: z.int().min(1).max(30),
      newFree: z.literal(true),
    }).refine(({ type, lotteryNumber }) => type === 2 || lotteryNumber <= 10),
    response,
  },
} as const;
export const commandName = z.enum(
  Object.keys(commands) as (keyof typeof commands)[],
);
export type CommandName = keyof typeof commands;
export const requestSchema = z
  .strictObject({
    command: commandName,
    payload: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.int().min(1).max(60000).optional(),
  })
  .refine(
    (v) => commands[v.command].payload.safeParse(v.payload ?? {}).success,
  );
export function summarize(command: CommandName, data: unknown) {
  return (
    commands[command].title +
    "，共 " +
    Object.keys(commands[command].response.parse(data)).length +
    " 个字段"
  );
}
