import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PeachTeam } from "@xyzw/contracts";
import { createEmptyPeachLineupState } from "@/features/game/warAnalytics";
import { formatPeachTeamInline } from "./peachLineupBatch";
import {
  PeachInlineLineupCell,
  PeachLineupSpotlightCard,
} from "./PeachOpponentLineupViews";

test("formatPeachTeamInline omits hero code suffixes, displays real red quenches, four saints levels, fish/pearl, duel button, and 亿/万 power", () => {
  const team: PeachTeam = {
    heroes: [101, 102, 109, 113, 223],
    teamPower: "12833420420",
    heroDetails: [
      {
        heroId: 101,
        slot: 1,
        level: 5000,
        redQuench: 12,
        quenchHoles: 16,
        holyBeastActive: true,
        holyBeastLevel: 18,
        holyBeastStars: 2,
        artifactId: 1304005,
        pearlId: 11,
        pearlSkillId: 1033007,
        pearlSlotColors: [6, 5, 4],
      },
      {
        heroId: 102,
        slot: 2,
        level: 4000,
        redQuench: 8,
        quenchHoles: 12,
        holyBeastActive: true,
        holyBeastLevel: 10,
        holyBeastStars: 2,
        artifactId: 1204001,
        pearlSkillId: 1033010,
      },
      {
        heroId: 109,
        slot: 3,
        level: 4000,
        redQuench: 7,
        quenchHoles: 12,
        holyBeastActive: false,
        holyBeastLevel: 0,
        holyBeastStars: 0,
      },
      {
        heroId: 113,
        slot: 4,
        level: 4000,
        redQuench: 5,
        quenchHoles: 8,
        holyBeastActive: false,
        holyBeastLevel: 0,
        holyBeastStars: 0,
      },
      {
        heroId: 223,
        slot: 5,
        level: 4000,
        redQuench: 3,
        quenchHoles: 4,
        holyBeastActive: false,
        holyBeastLevel: 0,
        holyBeastStars: 0,
      },
    ],
    heroRedQuenches: [12, 8, 7, 5, 3],
    redQuenchTotal: 35,
    holyBeastCount: 2,
  };

  const summary = formatPeachTeamInline(team);
  assert.equal(summary.heroes.length, 5);
  assert.equal(summary.hasHeroDetails, true);
  assert.equal(summary.heroes[0]?.name, "司马懿");
  assert.equal(summary.heroes[0]?.name.includes("#"), false);
  assert.equal(summary.heroes[0]?.fishName, "赤羽");
  assert.equal(summary.heroes[0]?.pearlSkillName, "碎盾");
  assert.deepEqual(summary.heroes[0]?.pearlSlotColors, [6, 5, 4]);
  assert.equal(summary.heroes[1]?.fishName, "龙鱼·无双");
  assert.equal(summary.heroes[1]?.pearlSkillName, "冰清");
  assert.equal(summary.redQuenchTotal, 35);
  assert.equal(summary.holyBeastCount, 2);
  assert.equal(summary.teamPower, "12833420420");
  assert.equal(summary.heroes[0]?.redQuench, 12);
  assert.equal(summary.heroes[0]?.holyBeastLevel, 18);

  const inlineHtml = renderToStaticMarkup(
    React.createElement(PeachInlineLineupCell, {
      memberId: "337016382",
      canQuery: true,
      hasEntry: true,
      team,
      batchLoading: false,
      singleLoading: false,
      isActiveMember: false,
      onQuery: () => {},
      onInspect: () => {},
    })
  );
  assert.ok(inlineHtml.includes("128.33亿"));
  assert.ok(inlineHtml.includes("35红"));
  assert.ok(inlineHtml.includes("四圣2/5"));
  assert.ok(inlineHtml.includes("司马懿"));
  assert.ok(inlineHtml.includes("(12)"));
  assert.ok(inlineHtml.includes("[四圣18]"));
  assert.equal(inlineHtml.includes("#101"), false);
  assert.equal(inlineHtml.includes("(#101)"), false);

  const queryClient = new QueryClient();
  const spotlightHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(PeachLineupSpotlightCard, {
        roleId: "role-1",
        lineupState: createEmptyPeachLineupState(
          "role-1",
          "report-1",
          "2026-04-05T12:00:00.000Z"
        ),
        queriedMemberName: null,
        inspected: {
          memberId: "337016382",
          memberName: "对手甲",
          team,
          checkedAt: "2026-04-05T12:00:00.000Z",
        },
        onClear: () => {},
      })
    )
  );
  assert.ok(spotlightHtml.includes("128.33亿"));
  assert.ok(spotlightHtml.includes("总红淬 35"));
  assert.ok(spotlightHtml.includes("四圣 2/5"));
  assert.ok(spotlightHtml.includes("四圣 18级"));
  assert.ok(spotlightHtml.includes("未开四圣"));
  assert.ok(spotlightHtml.includes("鱼灵"));
  assert.ok(spotlightHtml.includes("赤羽"));
  assert.ok(spotlightHtml.includes("龙鱼·无双"));
  assert.ok(spotlightHtml.includes("鱼珠"));
  assert.ok(spotlightHtml.includes("碎盾"));
  assert.ok(spotlightHtml.includes("冰清"));
  assert.ok(spotlightHtml.includes("鱼珠洗练 1:红色 2:橙色 3:紫色"));
  assert.ok(spotlightHtml.includes("快速切磋"));
  assert.ok(spotlightHtml.includes("切磋"));
  assert.equal(spotlightHtml.includes("#101"), false);
});
