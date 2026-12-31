export type HeroFaction = "魏国" | "蜀国" | "吴国" | "群雄";

export interface HeroCatalogEntry {
  readonly id: number;
  readonly name: string;
  readonly faction: HeroFaction;
}

export interface FishCatalogEntry {
  readonly id: number;
  readonly name: string;
}

export interface PearlSkillCatalogEntry {
  readonly id: number;
  readonly name: string;
}

export interface PearlSlotColorEntry {
  readonly id: number;
  readonly label: string;
  readonly value: "white" | "green" | "blue" | "purple" | "orange" | "red";
}

export interface LegacyTierEntry {
  readonly id: number;
  readonly name: string;
  readonly value: "green" | "blue" | "purple" | "orange" | "red" | "gold";
}

export interface LineupRule {
  readonly name: string;
  readonly required?: readonly number[];
  readonly forbidden?: readonly number[];
  readonly oneOf?: readonly (readonly number[])[];
  readonly colorProps: {
    readonly color: string;
    readonly textColor: string;
  };
}

export type LegionTechTypeId = 1 | 2 | 3 | 4 | 5 | 6;

export interface FormatCatalogLabelOptions {
  readonly includeId?: boolean;
}

/** 官方配置 94cad：HeroConf、LanguageConf。 */
export const HERO_DICT: Readonly<Record<number, HeroCatalogEntry>> = {
  101: { id: 101, name: "司马懿", faction: "魏国" },
  102: { id: 102, name: "郭嘉", faction: "魏国" },
  103: { id: 103, name: "关羽", faction: "蜀国" },
  104: { id: 104, name: "诸葛亮", faction: "蜀国" },
  105: { id: 105, name: "周瑜", faction: "吴国" },
  106: { id: 106, name: "太史慈", faction: "吴国" },
  107: { id: 107, name: "吕布", faction: "群雄" },
  108: { id: 108, name: "华佗", faction: "群雄" },
  109: { id: 109, name: "甄姬", faction: "魏国" },
  110: { id: 110, name: "黄月英", faction: "蜀国" },
  111: { id: 111, name: "孙策", faction: "吴国" },
  112: { id: 112, name: "贾诩", faction: "群雄" },
  113: { id: 113, name: "曹仁", faction: "魏国" },
  114: { id: 114, name: "姜维", faction: "蜀国" },
  115: { id: 115, name: "孙坚", faction: "吴国" },
  116: { id: 116, name: "公孙瓒", faction: "群雄" },
  117: { id: 117, name: "典韦", faction: "魏国" },
  118: { id: 118, name: "赵云", faction: "蜀国" },
  119: { id: 119, name: "大乔", faction: "吴国" },
  120: { id: 120, name: "张角", faction: "群雄" },
  121: { id: 121, name: "鲁肃", faction: "吴国" },
  122: { id: 122, name: "张辽", faction: "魏国" },
  201: { id: 201, name: "徐晃", faction: "魏国" },
  202: { id: 202, name: "荀彧", faction: "魏国" },
  203: { id: 203, name: "典韦", faction: "魏国" },
  204: { id: 204, name: "张飞", faction: "蜀国" },
  205: { id: 205, name: "赵云", faction: "蜀国" },
  206: { id: 206, name: "庞统", faction: "蜀国" },
  207: { id: 207, name: "鲁肃", faction: "吴国" },
  208: { id: 208, name: "陆逊", faction: "吴国" },
  209: { id: 209, name: "甘宁", faction: "吴国" },
  210: { id: 210, name: "貂蝉", faction: "群雄" },
  211: { id: 211, name: "董卓", faction: "群雄" },
  212: { id: 212, name: "张角", faction: "群雄" },
  213: { id: 213, name: "张辽", faction: "魏国" },
  214: { id: 214, name: "夏侯惇", faction: "魏国" },
  215: { id: 215, name: "许褚", faction: "魏国" },
  216: { id: 216, name: "夏侯渊", faction: "魏国" },
  217: { id: 217, name: "魏延", faction: "蜀国" },
  218: { id: 218, name: "黄忠", faction: "蜀国" },
  219: { id: 219, name: "马超", faction: "蜀国" },
  220: { id: 220, name: "马岱", faction: "蜀国" },
  221: { id: 221, name: "吕蒙", faction: "吴国" },
  222: { id: 222, name: "黄盖", faction: "吴国" },
  223: { id: 223, name: "蔡文姬", faction: "魏国" },
  224: { id: 224, name: "小乔", faction: "吴国" },
  225: { id: 225, name: "袁绍", faction: "群雄" },
  226: { id: 226, name: "华雄", faction: "群雄" },
  227: { id: 227, name: "颜良", faction: "群雄" },
  228: { id: 228, name: "文丑", faction: "群雄" },
  301: { id: 301, name: "周泰", faction: "吴国" },
  302: { id: 302, name: "许攸", faction: "魏国" },
  303: { id: 303, name: "于禁", faction: "魏国" },
  304: { id: 304, name: "张星彩", faction: "蜀国" },
  305: { id: 305, name: "关银屏", faction: "蜀国" },
  306: { id: 306, name: "关平", faction: "蜀国" },
  307: { id: 307, name: "程普", faction: "吴国" },
  308: { id: 308, name: "张昭", faction: "吴国" },
  309: { id: 309, name: "陆绩", faction: "吴国" },
  310: { id: 310, name: "吕玲绮", faction: "群雄" },
  311: { id: 311, name: "潘凤", faction: "群雄" },
  312: { id: 312, name: "邢道荣", faction: "群雄" },
  313: { id: 313, name: "祝融夫人", faction: "蜀国" },
  314: { id: 314, name: "孟获", faction: "蜀国" },
};

/** 阵容流派判定规则 */
export const LINEUP_RULES: readonly LineupRule[] = [
  {
    name: "吴国",
    required: [106, 111],
    colorProps: { color: "#f5222d", textColor: "#fff" },
  },
  {
    name: "姜维",
    required: [114, 111],
    colorProps: { color: "#237804", textColor: "#fff" },
  },
  {
    name: "毒爆",
    required: [108, 112, 120],
    colorProps: { color: "#722ed1", textColor: "#fff" },
  },
  {
    name: "吕赵",
    required: [107, 116, 118],
    colorProps: { color: "#faad14", textColor: "#fff" },
  },
  {
    name: "三蜀",
    required: [104, 110, 118],
    colorProps: { color: "#389e0d", textColor: "#fff" },
  },
  {
    name: "典韦",
    required: [117, 113],
    colorProps: { color: "#40a9ff", textColor: "#fff" },
  },
  {
    name: "司马懿",
    required: [101, 113],
    colorProps: { color: "#0050b3", textColor: "#fff" },
  },
  {
    name: "关羽",
    required: [103],
    colorProps: { color: "#73d13d", textColor: "#fff" },
  },
  {
    name: "吕布",
    required: [107, 116],
    forbidden: [118],
    colorProps: { color: "#f06f44ff", textColor: "#fff" },
  },
  {
    name: "控制毒",
    required: [120, 104, 110],
    colorProps: { color: "#722ed1", textColor: "#fff" },
  },
  {
    name: "控制吴",
    required: [105, 104, 110],
    colorProps: { color: "#f5222d", textColor: "#fff" },
  },
];

/** 官方配置 94cad：pearlSkillPoolConf.id 对应 SkillSchemeConf.skillName。 */
export const PEARL_SKILL_DICT: Readonly<Record<number, PearlSkillCatalogEntry>> =
  {
    1033007: { id: 1033007, name: "碎盾" },
    1033008: { id: 1033008, name: "冥想" },
    1033009: { id: 1033009, name: "定心" },
    1033010: { id: 1033010, name: "冰清" },
    1033011: { id: 1033011, name: "攻心" },
    1033012: { id: 1033012, name: "强权" },
    1033013: { id: 1033013, name: "盾击" },
    1033014: { id: 1033014, name: "合力" },
    1033015: { id: 1033015, name: "仁心" },
    1033016: { id: 1033016, name: "游龙" },
    1033017: { id: 1033017, name: "回元" },
    1033018: { id: 1033018, name: "安澜" },
  };

/** 官方配置 94cad：按 ArtifactConf.artifactId 归并各星级的 ItemConf 中文名称。 */
export const FISH_DICT: Readonly<Record<number, FishCatalogEntry>> = {
  1101: { id: 1101, name: "黄金锦鲤" },
  1102: { id: 1102, name: "利刃" },
  1103: { id: 1103, name: "惊涛" },
  1104: { id: 1104, name: "骇浪" },
  1105: { id: 1105, name: "星驰" },
  1106: { id: 1106, name: "同心♂" },
  1107: { id: 1107, name: "同心♀" },
  1108: { id: 1108, name: "协力♂" },
  1109: { id: 1109, name: "协力♀" },
  1110: { id: 1110, name: "月光" },
  1111: { id: 1111, name: "铁血♂" },
  1112: { id: 1112, name: "铁血♀" },
  1113: { id: 1113, name: "丹心♂" },
  1114: { id: 1114, name: "丹心♀" },
  1115: { id: 1115, name: "巨灵" },
  1116: { id: 1116, name: "剑胆♂" },
  1117: { id: 1117, name: "剑胆♀" },
  1118: { id: 1118, name: "璇玑" },
  1119: { id: 1119, name: "琴心♂" },
  1120: { id: 1120, name: "琴心♀" },
  1121: { id: 1121, name: "回响" },
  1122: { id: 1122, name: "惊雷" },
  1123: { id: 1123, name: "月华" },
  1124: { id: 1124, name: "破阵" },
  1125: { id: 1125, name: "乘风♂" },
  1126: { id: 1126, name: "乘风♀" },

  1201: { id: 1201, name: "龙鱼·幽影" },
  1202: { id: 1202, name: "龙鱼·青龙" },
  1203: { id: 1203, name: "龙鱼·火镰" },
  1204: { id: 1204, name: "龙鱼·无双" },
  1205: { id: 1205, name: "龙鱼·永霜" },
  1206: { id: 1206, name: "龙鱼·八卦" },
  1207: { id: 1207, name: "龙鱼·紫电" },
  1208: { id: 1208, name: "龙鱼·青囊" },
  1209: { id: 1209, name: "龙鱼·洛神" },
  1210: { id: 1210, name: "龙鱼·机神" },
  1211: { id: 1211, name: "龙鱼·霸王" },
  1212: { id: 1212, name: "龙鱼·蚀骨" },
  1213: { id: 1213, name: "龙鱼·坚盾" },
  1214: { id: 1214, name: "龙鱼·麒麟" },
  1215: { id: 1215, name: "龙鱼·古锭" },
  1216: { id: 1216, name: "龙鱼·义从" },
  1217: { id: 1217, name: "龙鱼·恶来" },
  1218: { id: 1218, name: "龙鱼·龙胆" },
  1219: { id: 1219, name: "龙鱼·国色" },
  1220: { id: 1220, name: "龙鱼·天公" },
  1221: { id: 1221, name: "龙鱼·远见" },
  1222: { id: 1222, name: "龙鱼·奇袭" },

  1301: { id: 1301, name: "月尾" },
  1302: { id: 1302, name: "焰神" },
  1303: { id: 1303, name: "红蝶" },
  1304: { id: 1304, name: "赤羽" },
  1305: { id: 1305, name: "千年笛" },

  1401: { id: 1401, name: "四带胡椒" },
  1402: { id: 1402, name: "鬼狮子鱼" },
  1403: { id: 1403, name: "黑斑雀鲷" },
  1404: { id: 1404, name: "诅咒花鳅" },
  1405: { id: 1405, name: "九斑刺豚" },
  1406: { id: 1406, name: "魔鬼刺镰" },
  1407: { id: 1407, name: "黄背刺鲷" },
  1408: { id: 1408, name: "黑鳍刺鲷" },
  1409: { id: 1409, name: "长棘刺鲷" },
  1410: { id: 1410, name: "粒突箱豚" },
  1411: { id: 1411, name: "大跳跳鱼" },
  1412: { id: 1412, name: "蓝心胖头" },

  1501: { id: 1501, name: "钱胡椒" },
  1502: { id: 1502, name: "狮子鱼" },
  1503: { id: 1503, name: "塔雀鲷" },
  1504: { id: 1504, name: "紫斑鳅" },
  1505: { id: 1505, name: "密刺豚" },
  1506: { id: 1506, name: "长鳍镰" },

  1601: { id: 1601, name: "胖头鱼" },
  1602: { id: 1602, name: "青刺鲷" },
  1603: { id: 1603, name: "跳跳鱼" },
  1604: { id: 1604, name: "箱豚鱼" },
};

// SeasonArtifactConf 的星级 ID 去掉最后一位后分组。普通与赛季鱼灵共用
// artifactId，但 ItemConf 中的名称不同，不能仅凭四位 ID 推断赛季。
const SEASON_FISH_BY_GROUP: Readonly<Record<number, FishCatalogEntry>> = {
  25010201: { id: 1101, name: "末路·黄金锦鲤" },
  25010202: { id: 1102, name: "末路·利刃" },
  25010203: { id: 1103, name: "末路·惊涛" },
  25010204: { id: 1104, name: "末路·骇浪" },
  25010205: { id: 1105, name: "末路·星驰" },
  25010206: { id: 1106, name: "末路·同心♂" },
  25010207: { id: 1107, name: "末路·同心♀" },
  25010208: { id: 1108, name: "末路·协力♂" },
  25010209: { id: 1109, name: "末路·协力♀" },
  25010210: { id: 1110, name: "末路·月光" },
  25010211: { id: 1111, name: "末路·铁血♂" },
  25010212: { id: 1112, name: "末路·铁血♀" },
  25010301: { id: 1201, name: "末路·幽影" },
  25010302: { id: 1202, name: "末路·青龙" },
  25010303: { id: 1203, name: "末路·火镰" },
  25010304: { id: 1204, name: "末路·无双" },
  25010305: { id: 1205, name: "末路·永霜" },
  25010306: { id: 1206, name: "末路·八卦" },
  25010307: { id: 1207, name: "末路·紫电" },
  25010308: { id: 1208, name: "末路·青囊" },
  25010309: { id: 1209, name: "末路·洛神" },
  25010310: { id: 1210, name: "末路·机神" },
  25010311: { id: 1211, name: "末路·霸王" },
  25010312: { id: 1212, name: "末路·蚀骨" },
  25010313: { id: 1213, name: "末路·坚盾" },
  25010314: { id: 1214, name: "末路·麒麟" },
  25010315: { id: 1215, name: "末路·古锭" },
  25010316: { id: 1216, name: "末路·义从" },
  25010401: { id: 1301, name: "末路·月尾" },
  25010402: { id: 1302, name: "末路·焰神" },
  25010403: { id: 1303, name: "末路·红蝶" },
  25010404: { id: 1304, name: "末路·赤羽" },
  25010405: { id: 1305, name: "末路·千年笛" },
};

/** 鱼珠 / 淬炼洗练颜色字典 */
export const PEARL_SLOT_COLOR_DICT: Readonly<
  Record<number, PearlSlotColorEntry>
> = {
  1: { id: 1, label: "白色", value: "white" },
  2: { id: 2, label: "绿色", value: "green" },
  3: { id: 3, label: "蓝色", value: "blue" },
  4: { id: 4, label: "紫色", value: "purple" },
  5: { id: 5, label: "橙色", value: "orange" },
  6: { id: 6, label: "红色", value: "red" },
};

/** 玩具字典（weaponId / toyId -> 名称） */
export const WEAPON_DICT: Readonly<Record<number, string>> = {
  1: "一支穿云箭",
  2: "皮鞋手机",
  3: "懦弱百合",
  4: "正义喇叭",
  5: "祖传大饼",
  6: "冰镇啤酒",
  7: "导演话筒",
  8: "驱蚊花露水",
  9: "止痒花露水",
};

/** 传承 / 身份品阶字典 */
export const LEGACY_TIER_DICT: Readonly<Record<number, LegacyTierEntry>> = {
  1: { id: 1, name: "虾米", value: "green" },
  2: { id: 2, name: "入门", value: "blue" },
  3: { id: 3, name: "高手", value: "purple" },
  4: { id: 4, name: "宗师", value: "orange" },
  5: { id: 5, name: "泰斗", value: "red" },
  6: { id: 6, name: "至尊", value: "gold" },
  7: { id: 7, name: "珍·至尊", value: "gold" },
};

/** 俱乐部科技职业分类名称 */
export const LEGION_TECH_TYPE_NAME: Readonly<Record<LegionTechTypeId, string>> =
  {
    1: "战士",
    2: "法师",
    3: "射手",
    4: "刺客",
    5: "辅助",
    6: "肉盾",
  };

/** 俱乐部科技节点上限等级 */
export const LEGION_TECH_MAX_LEVEL: Readonly<Record<number, number>> = {
  101: 60,
  102: 50,
  103: 40,
  104: 30,
  105: 20,
  106: 20,
  107: 20,
  108: 20,
  109: 30,
  110: 30,
  111: 30,
  112: 30,
  113: 30,
  114: 30,
  201: 60,
  202: 50,
  203: 40,
  204: 30,
  205: 20,
  206: 20,
  207: 20,
  208: 20,
  209: 30,
  210: 30,
  211: 30,
  212: 30,
  213: 30,
  214: 30,
  301: 60,
  302: 50,
  303: 40,
  304: 30,
  305: 20,
  306: 20,
  307: 20,
  308: 20,
  309: 30,
  310: 30,
  311: 30,
  312: 30,
  313: 30,
  314: 30,
  401: 60,
  402: 50,
  403: 40,
  404: 30,
  405: 20,
  406: 20,
  407: 20,
  408: 20,
  409: 30,
  410: 30,
  411: 30,
  412: 30,
  413: 30,
  414: 30,
  501: 60,
  502: 50,
  503: 40,
  504: 30,
  505: 20,
  506: 20,
  507: 20,
  508: 20,
  509: 30,
  510: 30,
  511: 30,
  512: 30,
  513: 30,
  514: 30,
  601: 60,
  602: 50,
  603: 40,
  604: 30,
  605: 20,
  606: 20,
  607: 20,
  608: 20,
  609: 30,
  610: 30,
  611: 30,
  612: 30,
  613: 30,
  614: 30,
};

/** 俱乐部科技分类节点映射 */
export const LEGION_TECH_TYPE_MAP: Readonly<
  Record<LegionTechTypeId, readonly number[]>
> = {
  1: [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114],
  2: [201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214],
  3: [301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314],
  4: [401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414],
  5: [501, 502, 503, 504, 505, 506, 507, 508, 509, 510, 511, 512, 513, 514],
  6: [601, 602, 603, 604, 605, 606, 607, 608, 609, 610, 611, 612, 613, 614],
};

/** 俱乐部科技重置接口分类节点映射 */
export const LEGION_TECH_RESET_TYPE_MAP: Readonly<
  Record<LegionTechTypeId, readonly number[]>
> = {
  1: [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114],
  2: [601, 602, 603, 604, 605, 606, 607, 608, 609, 610, 611, 612, 613, 614],
  3: [501, 502, 503, 504, 505, 506, 507, 508, 509, 510, 511, 512, 513, 514],
  4: [201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214],
  5: [401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414],
  6: [301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314],
};

/** 俱乐部科技节点名称字典 */
export const LEGION_TECH_NAME: Readonly<Record<number, string>> = {
  101: "战士生命",
  102: "战士攻击力",
  103: "战士暴击",
  104: "战士格挡",
  105: "战士技能伤害",
  106: "战士速度",
  107: "战士体质",
  108: "战士心智",
  109: "战士抵抗",
  110: "法师抵抗",
  111: "射手抵抗",
  112: "刺客抵抗",
  113: "辅助抵抗",
  114: "肉盾抵抗",
  201: "法师生命",
  202: "法师攻击力",
  203: "法师暴击",
  204: "法师精准",
  205: "法师技能伤害",
  206: "法师速度",
  207: "法师体质",
  208: "法师心智",
  209: "战士抵抗",
  210: "法师抵抗",
  211: "射手抵抗",
  212: "刺客抵抗",
  213: "辅助抵抗",
  214: "肉盾抵抗",
  301: "射手生命",
  302: "射手攻击力",
  303: "射手格挡",
  304: "射手精准",
  305: "射手技能伤害",
  306: "射手速度",
  307: "射手体质",
  308: "射手心智",
  309: "战士抵抗",
  310: "法师抵抗",
  311: "射手抵抗",
  312: "刺客抵抗",
  313: "辅助抵抗",
  314: "肉盾抵抗",
  401: "刺客生命",
  402: "刺客暴击伤害",
  403: "刺客暴击",
  404: "刺客破甲",
  405: "刺客技能伤害",
  406: "刺客速度",
  407: "刺客体质",
  408: "刺客心智",
  409: "战士抵抗",
  410: "法师抵抗",
  411: "射手抵抗",
  412: "刺客抵抗",
  413: "辅助抵抗",
  414: "肉盾抵抗",
  501: "辅助生命",
  502: "辅助格挡",
  503: "辅助暴击",
  504: "辅助速度1",
  505: "辅助技能伤害",
  506: "辅助速度",
  507: "辅助体质",
  508: "辅助心智",
  509: "战士抵抗",
  510: "法师抵抗",
  511: "射手抵抗",
  512: "刺客抵抗",
  513: "辅助抵抗",
  514: "肉盾抵抗",
  601: "肉盾生命",
  602: "肉盾格挡1",
  603: "肉盾暴击",
  604: "肉盾格挡2",
  605: "肉盾技能伤害",
  606: "肉盾速度",
  607: "肉盾体质",
  608: "肉盾心智",
  609: "战士抵抗",
  610: "法师抵抗",
  611: "射手抵抗",
  612: "刺客抵抗",
  613: "辅助抵抗",
  614: "肉盾抵抗",
};

function toPositiveInteger(value: number | string | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function getHeroInfo(
  heroId: number | string | null | undefined,
): HeroCatalogEntry | null {
  const id = toPositiveInteger(heroId);
  if (id === null) return null;
  return HERO_DICT[id] ?? null;
}

export function getHeroName(
  heroId: number | string | null | undefined,
): string | null {
  return getHeroInfo(heroId)?.name ?? null;
}

export function formatHeroLabel(
  heroId: number,
  options?: FormatCatalogLabelOptions,
): string {
  const info = getHeroInfo(heroId);
  if (!info) return `武将 #${heroId}`;
  return options?.includeId === false ? info.name : `${info.name} (#${info.id})`;
}

/**
 * 解析武将展示名称：优先保留服务端已提供的真实中文名；
 * 若缺失、为空或仅包含裸数字 ID /「武将101」占位符，则通过本地武将字典映射。
 */
export function resolveHeroDisplayName(
  heroId: number,
  providedName?: string | null,
  options?: FormatCatalogLabelOptions,
): string {
  const trimmed = typeof providedName === "string" ? providedName.trim() : "";
  if (trimmed) {
    const idText = String(heroId);
    const isNumericPlaceholder =
      trimmed === idText ||
      trimmed === `#${idText}` ||
      trimmed === `武将${idText}` ||
      trimmed === `武将 ${idText}` ||
      trimmed === `武将 #${idText}`;
    if (!isNumericPlaceholder) {
      return trimmed;
    }
  }
  return formatHeroLabel(heroId, options);
}

/**
 * 识别四位鱼灵 ID、普通或赛季星级 ID，也兼容以四位鱼灵 ID 开头的实例编号。
 */
export function getFishInfo(
  fishOrArtifactId: number | string | null | undefined,
): FishCatalogEntry | null {
  const id = toPositiveInteger(fishOrArtifactId);
  if (id === null) return null;
  const direct = FISH_DICT[id];
  if (direct) return direct;
  const star = id % 10;
  if (star >= 1 && star <= 5) {
    const seasonal = SEASON_FISH_BY_GROUP[Math.floor(id / 10)];
    if (seasonal) return seasonal;
  }
  if (id >= 10000) {
    const prefix = Number(String(id).slice(0, 4));
    return FISH_DICT[prefix] ?? null;
  }
  return null;
}

export function getFishName(
  fishOrArtifactId: number | string | null | undefined,
): string | null {
  return getFishInfo(fishOrArtifactId)?.name ?? null;
}

export function formatFishLabel(
  fishOrArtifactId: number,
  options?: FormatCatalogLabelOptions,
): string {
  const info = getFishInfo(fishOrArtifactId);
  if (!info) return `鱼灵 #${fishOrArtifactId}`;
  return options?.includeId === false
    ? info.name
    : `${info.name} (#${fishOrArtifactId})`;
}

export function getPearlSkillInfo(
  skillId: number | string | null | undefined,
): PearlSkillCatalogEntry | null {
  const id = toPositiveInteger(skillId);
  if (id === null) return null;
  return PEARL_SKILL_DICT[id] ?? null;
}

export function getPearlSkillName(
  skillId: number | string | null | undefined,
): string | null {
  return getPearlSkillInfo(skillId)?.name ?? null;
}

export function formatPearlSkillLabel(
  skillId: number,
  options?: FormatCatalogLabelOptions,
): string {
  const info = getPearlSkillInfo(skillId);
  if (!info) return `技能 ${skillId}`;
  return options?.includeId === false ? info.name : `${info.name} (#${info.id})`;
}

export function getPearlSlotColor(
  colorId: number | string | null | undefined,
): PearlSlotColorEntry | null {
  const id = toPositiveInteger(colorId);
  if (id === null) return null;
  return PEARL_SLOT_COLOR_DICT[id] ?? null;
}

export function formatPearlSlotColor(colorId: number): string {
  const entry = getPearlSlotColor(colorId);
  return entry ? `${entry.label}(${entry.id})` : String(colorId);
}

export function getWeaponName(
  weaponId: number | string | null | undefined,
): string | null {
  const id = toPositiveInteger(weaponId);
  if (id === null) return null;
  return WEAPON_DICT[id] ?? null;
}

export function formatWeaponLabel(
  weaponId: number,
  options?: FormatCatalogLabelOptions,
): string {
  const name = getWeaponName(weaponId);
  if (!name) return `玩具 #${weaponId}`;
  return options?.includeId === false ? name : `${name} (#${weaponId})`;
}

export function getLegacyTierInfo(
  tierId: number | string | null | undefined,
): LegacyTierEntry | null {
  const id = toPositiveInteger(tierId);
  if (id === null) return null;
  return LEGACY_TIER_DICT[id] ?? null;
}

export function getLegionTechType(
  researchId: number | string | null | undefined,
): LegionTechTypeId | null {
  const id = toPositiveInteger(researchId);
  if (id === null) return null;
  if (id >= 101 && id <= 114) return 1;
  if (id >= 201 && id <= 214) return 2;
  if (id >= 301 && id <= 314) return 3;
  if (id >= 401 && id <= 414) return 4;
  if (id >= 501 && id <= 514) return 5;
  if (id >= 601 && id <= 614) return 6;
  return null;
}

export function getLegionTechName(
  researchId: number | string | null | undefined,
): string | null {
  const id = toPositiveInteger(researchId);
  if (id === null) return null;
  return LEGION_TECH_NAME[id] ?? null;
}

export function formatLegionTechLabel(
  researchId: number | string,
  options?: FormatCatalogLabelOptions,
): string {
  const name = getLegionTechName(researchId);
  if (!name) return `科技 #${researchId}`;
  return options?.includeId === false ? name : `${name} (#${researchId})`;
}

export function getLineupType(
  heroes: ReadonlyArray<number | { readonly heroId: number }>,
): string {
  const ids = new Set<number>();
  for (const item of heroes) {
    const id = typeof item === "number" ? item : item.heroId;
    if (Number.isSafeInteger(id) && id > 0) {
      ids.add(id);
    }
  }

  for (const rule of LINEUP_RULES) {
    if (rule.required && !rule.required.every((id) => ids.has(id))) {
      continue;
    }
    if (rule.forbidden && rule.forbidden.some((id) => ids.has(id))) {
      continue;
    }
    if (
      rule.oneOf &&
      !rule.oneOf.every((group) => group.some((id) => ids.has(id)))
    ) {
      continue;
    }
    return rule.name;
  }

  return "其他";
}
