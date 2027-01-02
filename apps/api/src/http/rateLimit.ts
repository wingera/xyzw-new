import type { FastifyRequest } from "fastify";

// Use only the authenticated account for an account-scoped route. Many
// workbenches can arrive via one reverse proxy, sharing its remote address.
export function accountRateLimit(max: number) {
  return {
    rateLimit: {
      max,
      timeWindow: "1 minute",
      keyGenerator: (req: FastifyRequest) => req.identity?.user.id ?? req.ip,
    },
  };
}
