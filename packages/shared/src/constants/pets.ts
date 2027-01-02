/**
 * Official pet catalog (28 playable pets across 7 rarities + 3 evolution forms for gold pets).
 * Derived from game config 30f68 (PetConf + PetColorConf + PetStarConf)
 * paired with shared game-assets icons bundle (d5574).
 */
import { GAME_ASSET_OBJECT_PREFIX } from "./heroSkins.js";

export interface PetCatalogEntry {
  readonly id: number;
  readonly name: string;
  readonly color: number;
  readonly colorLabel: string;
  readonly iconUrls: readonly string[];
}

export interface PetStarProgress {
  readonly star: number | null;
  readonly showStar: number;
  readonly subNodes: number | null;
  readonly evolution: 0 | 1 | 2;
  readonly evolutionLabel: "幼年体" | "完全体" | "究极体" | null;
}

export const PET_COLOR_LABELS: Readonly<Record<number, string>> = {
  1: "白",
  2: "绿",
  3: "蓝",
  4: "紫",
  5: "橙",
  6: "红",
  7: "金",
};

// Official PetStarConf base starId per gold pet (starId = base + star, star in 0..105)
const PET_STAR_ID_BASES: Readonly<Record<number, number>> = {
  701: 1001,
  702: 2001,
  703: 3001,
  704: 4001,
};

// Compact tuple: [petName, color, iconObjectPathsByEvolution]
type PetTuple = readonly [string, number, readonly string[]];

const RAW_PETS: Readonly<Record<number, PetTuple>> = {
  101: ["大眼海胆", 1, ["5b/5bbdd665c5f950bb33e48a0b40995c6ae8832c92218d1c1fbc2daba1fec286eb.png"]],
  102: ["芽芽蛙", 1, ["83/83df7d68ea5223bf5dfdded950a3c04601c708cbda5e342bdc58f80b0a7e21f1.png"]],
  103: ["泡泡蝇", 1, ["06/069e6bb1db994629c78dfc7afd87df2aa939369d9b661211fddeab982f3e6f20.png"]],
  104: ["小幽灵", 1, ["4b/4bbf1b73b6613ea783d86f2b7574e8d7e9d3d267126383e7476caeae383f8284.png"]],
  201: ["你真蚌", 2, ["fd/fd568f7fc28e7f0dc71c5e249de4f734512ebe73b4f6a5ece5f6bf2a0b850e87.png"]],
  202: ["梨嘴鸭", 2, ["52/52175b586000a70ec2b0e0bd2ff6c2ff9a1b5e2bb08a9bed09d8df338fbfbd05.png"]],
  203: ["响尾蜂", 2, ["62/626815939904ca3857c451dd38cf45297dabbc41926e9e8c36dafad51c26f398.png"]],
  204: ["溜溜萝", 2, ["19/190bc16e6b08f49012e913f912709b7569b66996c12e7e6b921ba8c2dbf30e73.png"]],
  301: ["冰灯水母", 3, ["39/393298a2eb335758759bba112fa1bfbba4775e8eb0b68e01d6083267c70e17e3.png"]],
  302: ["热狗", 3, ["03/0313d75dde72e51a063030dbd787139d09f161f5af52016fce480d828b6ab46c.png"]],
  303: ["幽影蝶", 3, ["18/1877c02d18636d4f5f06ccf9b29a1074ef2d77ed42a9428fcd3eb69d7694b912.png"]],
  304: ["烛灵", 3, ["e1/e18f25ae6c29ca23cfd9e9470404129cd9197582e58bac4dae15ef7bc6a8575b.png"]],
  401: ["潮团兽", 4, ["be/be2148a4fcc4728208188d9d4a293e2f4dcea5545b5534b02ad8147a26934f71.png"]],
  402: ["盘牙", 4, ["e7/e7865ed7c36ef839c355e8e2c1981ca407ed3a534d0427e1ffcb1a763be991dd.png"]],
  403: ["铁头飞猪", 4, ["55/55dd4a75a2025d7bb0cecd8f07d26c43ce23e1fae7c5562f326aa2485f8e44a8.png"]],
  404: ["长颈树", 4, ["82/82016faeb76168cda171d42f6717cdf3b419350dc77b57f13f44697aa02ef40f.png"]],
  501: ["武虾", 5, ["b4/b442fb779f3f41577ded8bbdf3360b3104bd70983b01d358c84ef64bfa17295b.png"]],
  502: ["拳击狐", 5, ["22/22218052cbdc2cd70c4b27ecf11b64e75375149552598cb485be42042a274415.png"]],
  503: ["雷帽绒", 5, ["85/85629b6ddc9344e178ec5332c6579683e92138e696993a05d213ce02fd67780f.png"]],
  504: ["灰烬兔", 5, ["61/6147ebacddeb51bb4f181958d30fba5b890bc167142ee12f49a781d665ecc2b5.png"]],
  601: ["甲锅龟", 6, ["05/058dbcaba5585ca2a498001daa220f4879d098ec125f47f53716d28162c23d77.png"]],
  602: ["炎鬃狮", 6, ["84/843fa3a90e1e82400f7b5756390e5a656df985d6e4ff505fcc44d50685bdfea0.png"]],
  603: ["疾风隼", 6, ["a3/a3b9719f30e6f09ac4319316b81fb0dc6eb278fbaebfebbea30edfc0636e1d0d.png"]],
  604: ["蛇尾枭", 6, ["13/136480314901ee4d4755aec9ea37e8945c7ff04c9f1b71508ffb78ba6767581e.png"]],
  701: [
    "黄金章鱼",
    7,
    [
      "0b/0bb0361e18609b67d402837ffd0f16582aed9370ef32066a4bb247790cfedff1.png",
      "a1/a19b40a3521df096f34180d6cc014d632f1b4260b42a986c870ea50e79c7e831.png",
      "25/256905733fcdae0356f3add02b7be5b943c5e90215bc47e236ed63ee7b21ff27.png",
    ],
  ],
  702: [
    "赤兔马",
    7,
    [
      "b9/b90d822ca9e6620cd4f12f85474455ff468ddc819ef2409f1647a35824856a2c.png",
      "e7/e79069f7394c74309cabf318d78ac1e1dc25815c79a452aadb824f668acf58bb.png",
      "c0/c02c6a302ac99c227b7570c1b0de3a0e32823054274cf7ef23798bc90e34568e.png",
    ],
  ],
  703: [
    "玄翎鹤",
    7,
    [
      "4c/4c1cb877858e95422ca38915c7675381f1979afc71048c12adac636643908af2.png",
      "78/78dd3a5d0ddafe0199b7cc9c86b44815f79394d7d575d7dbd617b05180fafe95.png",
      "9e/9e6b35332b92bb2c6bcb78aafa2e92fddf9616bb43327c8f89dce5eefcb520d1.png",
    ],
  ],
  704: [
    "食梦貘",
    7,
    [
      "fd/fd95d57d47321a84674929762c3ed2cf2c2770473aa896d767997f30462dfe1a.png",
      "85/85414e5e72e7578b4df6b60a249b5e6c5c0345a34c1c7d47761ae55d3f5b391e.png",
      "71/712c066adf0eee41cf25a96a5596e455e569760d888ba7a5815fb5b894ad1c34.png",
    ],
  ],
};

export const PET_CATALOG_COUNT = Object.keys(RAW_PETS).length;

function toPositiveInt(value: number | string | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[1-9]\d{0,9}$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function getPetInfo(
  petId: number | string | null | undefined,
): PetCatalogEntry | null {
  const id = toPositiveInt(petId);
  if (id === null) return null;
  const tuple = RAW_PETS[id];
  if (!tuple) return null;
  const [name, color, paths] = tuple;
  return {
    id,
    name,
    color,
    colorLabel: PET_COLOR_LABELS[color] ?? "未知",
    iconUrls: paths.map((p) => `${GAME_ASSET_OBJECT_PREFIX}${p}`),
  };
}

export function getPetName(petId: number | string | null | undefined): string | null {
  return getPetInfo(petId)?.name ?? null;
}

export function resolvePetDisplayName(
  petId: number | string | null | undefined,
  rawName?: string | null,
): string {
  const trimmed = rawName?.trim() ?? "";
  if (trimmed && !/^\d+$/.test(trimmed) && !/^宠物\s*#?\d+$/.test(trimmed)) {
    return trimmed;
  }
  const known = getPetName(petId);
  if (known) return known;
  const id = toPositiveInt(petId);
  return id !== null ? `宠物 #${id}` : "未知宠物";
}

function evolutionFromStar(star: number): 0 | 1 | 2 {
  if (star >= 60) return 2;
  if (star >= 15) return 1;
  return 0;
}

function evolutionFromShowStar(showStar: number): 0 | 1 | 2 {
  if (showStar >= 12) return 2;
  if (showStar >= 3) return 1;
  return 0;
}

/**
 * Resolves pet star progress & evolution form from official PetStarConf rules:
 * - Gold pets (701–704) map starId (1001..1106 etc.) -> star 0..105, showStar 0..20, evolution 0..2.
 * - Accepts explicit star / showStar / evolution overrides when provided directly.
 */
export function resolvePetStarProgress(
  petId: number | string | null | undefined,
  input?: {
    starId?: number | null;
    star?: number | null;
    showStar?: number | null;
    evolution?: number | null;
  } | null,
): PetStarProgress | null {
  if (!input) return null;
  const id = toPositiveInt(petId);
  const info = getPetInfo(id);
  const hasMultiForm = Boolean(info && info.iconUrls.length > 1);

  let star: number | null = null;
  if (typeof input.star === "number" && Number.isSafeInteger(input.star) && input.star >= 0) {
    star = Math.min(105, input.star);
  } else if (
    typeof input.starId === "number" &&
    Number.isSafeInteger(input.starId) &&
    input.starId > 0 &&
    id !== null
  ) {
    const base = PET_STAR_ID_BASES[id];
    if (base !== undefined) {
      const offset = input.starId - base;
      if (offset >= 0 && offset <= 105) star = offset;
    }
  }

  let showStar: number | null = null;
  if (
    typeof input.showStar === "number" &&
    Number.isSafeInteger(input.showStar) &&
    input.showStar >= 0
  ) {
    showStar = Math.min(20, input.showStar);
  } else if (star !== null) {
    showStar = Math.min(20, Math.floor(star / 5));
  }

  if (showStar === null && input.evolution == null) return null;

  const resolvedShowStar = showStar ?? 0;
  let evolution: 0 | 1 | 2;
  if (input.evolution === 0 || input.evolution === 1 || input.evolution === 2) {
    evolution = input.evolution;
  } else if (star !== null) {
    evolution = evolutionFromStar(star);
  } else {
    evolution = evolutionFromShowStar(resolvedShowStar);
  }

  const evolutionLabel = hasMultiForm
    ? evolution === 2
      ? "究极体"
      : evolution === 1
        ? "完全体"
        : "幼年体"
    : null;

  return {
    star,
    showStar: resolvedShowStar,
    subNodes: star !== null && resolvedShowStar < 20 ? star % 5 : null,
    evolution,
    evolutionLabel,
  };
}

export function getPetIconUrl(
  petId: number | string | null | undefined,
  evolution = 0,
): string | null {
  const info = getPetInfo(petId);
  if (!info || info.iconUrls.length === 0) return null;
  const idx = Math.max(0, Math.min(info.iconUrls.length - 1, Math.trunc(evolution)));
  return info.iconUrls[idx] ?? info.iconUrls[0] ?? null;
}
