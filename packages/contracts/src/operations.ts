import { z } from "zod";
import {
  ResourceKeySchema,
  LogPageSchema,
  LogPageQuerySchema,
  LogAnchorSchema,
  matchesLogPage,
  onShanghaiDate,
} from "./resources.js";

export const OperationLogsQuerySchema = LogPageQuerySchema.extend({
  batchId: z.uuid().optional(),
  runId: z.uuid().optional(),
  anchor: LogAnchorSchema.optional(),
});
export type OperationLogsQuery = z.infer<typeof OperationLogsQuerySchema>;
export const ReceiptItemSchema = z.strictObject({
  type: z.int().positive(),
  itemId: z.int().nonnegative(),
  quantity: z.string().regex(/^[1-9]\d{0,39}$/),
  key: ResourceKeySchema.nullable(),
});
export const CommandReceiptSchema = z.strictObject({
  command: z.string().regex(/^[a-z0-9_]{1,80}$/),
  requestedCount: z.int().min(1).max(999).nullable(),
  requestedResource: ResourceKeySchema.nullable(),
  status: z.enum(["responded", "unconfirmed"]),
  rewards: z.array(ReceiptItemSchema).max(100).nullable(),
  costs: z.array(ReceiptItemSchema).max(100).nullable(),
}).refine((r) => r.command === "item_openpack" || (r.requestedCount ?? 0) <= 100);
export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;
export const OperationEntrySchema = z.strictObject({
  id: z.int().positive(),
  batchId: z.uuid(),
  runId: z.uuid().nullable(),
  source: z.enum(["action", "manual", "schedule"]),
  action: z.string().min(1).max(80),
  sequence: z.int().positive(),
  createdAt: z.iso.datetime(),
  receipt: CommandReceiptSchema,
});
export const OperationLogsSchema = z
  .strictObject({
    roleId: z.uuid(),
    date: z.iso.date().nullable(),
    batchId: z.uuid().nullable(),
    runId: z.uuid().nullable(),
    anchor: z.int().nonnegative(),
    pagination: LogPageSchema,
    items: z.array(OperationEntrySchema).max(100),
  })
  .refine(
    (page) =>
      matchesLogPage(page.pagination, page.items.length) &&
      page.items.every(
        (entry, i) =>
          onShanghaiDate(entry.createdAt, page.date) &&
          entry.id <= page.anchor &&
          (i === 0 || entry.id < page.items[i - 1]!.id) &&
          (entry.source === "action"
            ? entry.runId === null
            : entry.runId === entry.batchId) &&
          (page.runId === null || entry.runId === page.runId) &&
          (page.batchId === null || entry.batchId === page.batchId) &&
          (entry.receipt.status !== "unconfirmed" ||
            (!entry.receipt.rewards && !entry.receipt.costs)),
      ),
  );
export type OperationLogs = z.infer<typeof OperationLogsSchema>;
