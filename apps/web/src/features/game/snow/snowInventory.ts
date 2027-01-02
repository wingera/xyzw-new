import { SNOW_EVENT, type SnowOverview, type SnowState } from "@xyzw/contracts";

type Sample = SnowOverview | null | undefined;

// Select a whole, role-specific sample. A later balance may legitimately be
// lower, so never take the maximum quantity of each item.
export function newestSnowOverview(roleId: string, ...samples: Sample[]) {
  let latest: SnowOverview | undefined;
  for (const sample of samples) {
    if (!sample || sample.roleId !== roleId || sample.activityId !== SNOW_EVENT.id) continue;
    const at = Date.parse(sample.sampledAt);
    const previous = latest && Date.parse(latest.sampledAt);
    if (
      previous === undefined ||
      at > previous ||
      (at === previous && (sample.claimed || !latest?.claimed))
    )
      latest = sample;
  }
  return latest;
}

export type SnowViewState = SnowState & { lastOverview?: SnowOverview };

// A new request first returns a running batch with overview: null. Preserve
// the most recent observation separately, without modifying the new batch.
export function snowViewState(state: SnowState, prior?: SnowViewState): SnowViewState {
  return {
    ...state,
    lastOverview: newestSnowOverview(
      state.roleId,
      prior?.lastOverview,
      prior?.batch?.overview,
      state.batch?.overview,
    ),
  };
}
