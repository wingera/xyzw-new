import {
  PeachLineupsRequestSchema,
  PeachLineupsSchema,
  type PeachLineups,
  type PeachLineupsRequest,
  type PeachTeam,
} from "@xyzw/contracts";
import {
  formatFishLabel,
  formatPearlSkillLabel,
  getHeroSkinName,
  getLineupType,
  resolveHeroDisplayName,
} from "@xyzw/shared";
import { apiFetch } from "@/lib/api-client";

export async function fetchPeachLineups(
  roleId: string,
  request: PeachLineupsRequest,
  signal?: AbortSignal
): Promise<PeachLineups> {
  const payloadParsed = PeachLineupsRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("批量查询对手阵容参数不符合契约要求，请核对后再试。");
  }
  const raw = await apiFetch<unknown>(
    `/api/v1/game/roles/${encodeURIComponent(roleId)}/peach/lineups`,
    {
      method: "POST",
      body: JSON.stringify(payloadParsed.data),
      cache: "no-store",
      signal,
    }
  );
  const parsed = PeachLineupsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的批量阵容格式异常，已丢弃结果，请稍后重试。");
  }
  if (
    parsed.data.roleId !== roleId ||
    parsed.data.reportId !== payloadParsed.data.reportId
  ) {
    throw new Error("批量阵容响应与目标角色或战报不一致，已丢弃过期结果。");
  }
  return parsed.data;
}

export interface PeachHeroTag {
  heroId: number;
  name: string;
  slot?: number;
  level?: number;
  star?: number;
  power?: string;
  skinId?: number;
  skinName?: string;
  redQuench?: number;
  quenchHoles?: number;
  holyBeastActive?: boolean;
  holyBeastLevel?: number;
  holyBeastStars?: number;
  artifactId?: number;
  fishName?: string;
  pearlId?: number;
  pearlSkillId?: number;
  pearlSkillName?: string;
  pearlSlotColors?: number[];
}

export function formatPeachTeamInline(team: PeachTeam): {
  lineupType: string;
  heroes: PeachHeroTag[];
  hasHeroDetails: boolean;
  redQuenchTotal: number | null;
  holyBeastCount: number | null;
  teamPower: string | null;
} {
  const lineupType = team.heroes.length > 0 ? getLineupType(team.heroes) : "其他";
  const hasPerHeroRed =
    Array.isArray(team.heroRedQuenches) &&
    team.heroRedQuenches.length === team.heroes.length;
  const redByHeroId = new Map<number, number>();
  if (hasPerHeroRed) {
    team.heroes.forEach((heroId, index) => {
      redByHeroId.set(heroId, team.heroRedQuenches![index]!);
    });
  }

  const hasHeroDetails =
    Array.isArray(team.heroDetails) && team.heroDetails.length > 0;
  const heroes: PeachHeroTag[] = hasHeroDetails
    ? [...team.heroDetails!]
        .sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || a.heroId - b.heroId)
        .map((detail) => {
          const redQuench = detail.redQuench ?? redByHeroId.get(detail.heroId);
          const fishName =
            detail.artifactId !== undefined
              ? formatFishLabel(detail.artifactId, { includeId: false })
              : undefined;
          const pearlSkillName =
            detail.pearlSkillId !== undefined
              ? formatPearlSkillLabel(detail.pearlSkillId, { includeId: false })
              : undefined;
          const skinName =
            detail.skinId !== undefined
              ? getHeroSkinName(detail.skinId, detail.heroId) ?? undefined
              : undefined;
          return {
            heroId: detail.heroId,
            name: resolveHeroDisplayName(detail.heroId, undefined, {
              includeId: false,
            }),
            ...(detail.slot !== undefined ? { slot: detail.slot } : {}),
            ...(detail.level !== undefined ? { level: detail.level } : {}),
            ...(detail.star !== undefined ? { star: detail.star } : {}),
            ...(detail.power !== undefined ? { power: detail.power } : {}),
            ...(detail.skinId !== undefined ? { skinId: detail.skinId } : {}),
            ...(skinName !== undefined ? { skinName } : {}),
            ...(redQuench !== undefined ? { redQuench } : {}),
            ...(detail.quenchHoles !== undefined
              ? { quenchHoles: detail.quenchHoles }
              : {}),
            ...(detail.holyBeastActive !== undefined
              ? { holyBeastActive: detail.holyBeastActive }
              : {}),
            ...(detail.holyBeastLevel !== undefined
              ? { holyBeastLevel: detail.holyBeastLevel }
              : {}),
            ...(detail.holyBeastStars !== undefined
              ? { holyBeastStars: detail.holyBeastStars }
              : {}),
            ...(detail.artifactId !== undefined
              ? { artifactId: detail.artifactId, fishName }
              : {}),
            ...(detail.pearlId !== undefined ? { pearlId: detail.pearlId } : {}),
            ...(detail.pearlSkillId !== undefined
              ? { pearlSkillId: detail.pearlSkillId, pearlSkillName }
              : {}),
            ...(detail.pearlSlotColors !== undefined &&
            detail.pearlSlotColors.length > 0
              ? { pearlSlotColors: detail.pearlSlotColors }
              : {}),
          };
        })
    : team.heroes.map((heroId, index) => ({
        heroId,
        name: resolveHeroDisplayName(heroId, undefined, { includeId: false }),
        ...(hasPerHeroRed ? { redQuench: team.heroRedQuenches![index] } : {}),
      }));

  const withRed = heroes.filter((h) => h.redQuench !== undefined);
  const redQuenchTotal =
    typeof team.redQuenchTotal === "number"
      ? team.redQuenchTotal
      : withRed.length > 0
        ? withRed.reduce((sum, h) => sum + (h.redQuench ?? 0), 0)
        : null;

  const withHb = heroes.filter((h) => h.holyBeastActive !== undefined);
  const holyBeastCount =
    typeof team.holyBeastCount === "number"
      ? team.holyBeastCount
      : withHb.length > 0
        ? withHb.filter((h) => h.holyBeastActive === true).length
        : null;

  return {
    lineupType,
    heroes,
    hasHeroDetails,
    redQuenchTotal,
    holyBeastCount,
    teamPower: team.teamPower,
  };
}
