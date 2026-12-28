import { z } from "zod";

const counter = z.int().nonnegative();
const counters = z.record(z.string(), counter);
export const state = z.object({
  levelId: counter.optional(),
  dailyTask: z
    .object({
      dailyTime: counter.positive(),
      complete: z.record(z.string(), z.int().min(-1)),
    })
    .optional(),
  statistics: z.record(z.string(), z.int()).optional(),
  statisticsTime: counters.optional(),
  cardTime: z
    .record(z.string(), z.object({ lastClaimTime: counter.optional() }))
    .optional(),
  hangUp: z.object({ lastTime: counter.optional() }).optional(),
});

// The server uses negative values for unclaimed entries. Sign-in metadata
// must not prevent other tasks from reading an otherwise valid dailyTask.
export const signIn = z.object({
  role: z.object({ signInReward: z.record(z.string(), z.int()) }),
});
