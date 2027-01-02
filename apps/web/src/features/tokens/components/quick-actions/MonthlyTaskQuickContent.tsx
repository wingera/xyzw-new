import { MonthlyTaskSection } from "@/features/game/monthly/MonthlyTaskSection";
import type { QuickActionProps } from "./quickActionShared";

export function MonthlyTaskContent({ role }: QuickActionProps) {
  return <MonthlyTaskSection role={role} autoFetch layout="modal" />;
}
