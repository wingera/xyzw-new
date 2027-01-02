import type { Definitions } from "../../config/gameRules.js";
import type { Db } from "../../db/client.js";
import type { AutomationPreviews, CampPreviews } from "../../ports/taskPreviews.js";
import { previewExtras } from "../automation/extras.js";
import { previewAutomation } from "../automation/runner.js";
import { previewTorch } from "../automation/torch.js";
import { previewCamp } from "../camp.js";
import { previewStrategy } from "../campStrategy.js";

export function createTaskPreviews(db: Db, definitions: Definitions): AutomationPreviews & CampPreviews {
  return {
    automation: (role, send, input) => previewAutomation(db, role, send, definitions, input),
    extras: (role, send, input) => previewExtras(db, role, send, definitions, input),
    torch: (role, send, id) => previewTorch(db, role, send, definitions, id),
    camp: previewCamp,
    strategy: previewStrategy,
  };
}
