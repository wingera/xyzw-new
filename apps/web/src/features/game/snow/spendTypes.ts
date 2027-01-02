import type { SnowOverview, SnowPlan } from "@xyzw/contracts";

export type SpendProps = {
  data: SnowOverview;
  disabled: boolean;
  review: (plan: SnowPlan) => void;
};
