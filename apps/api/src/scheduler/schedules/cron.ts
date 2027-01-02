import cron from "node-cron";
import { ApiError } from "../../core/errors.js";

export const invalidSchedule = () =>
  new ApiError(400, "VALIDATION_ERROR", "请检查五段 Cron 表达式与任务模块");
export function validateCron(value: string) {
  const expression = value.split(/\s+/).join(" ");
  const fields = expression.split(" ");
  if (
    fields.length !== 5 ||
    !fields.every((field) =>
      field
        .split(",")
        .every((part) =>
          /^(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/[1-9]\d?)?$/.test(part),
        ),
    ) ||
    !cron.validate(expression)
  )
    throw invalidSchedule();
  return expression;
}
