import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { and, eq, isNull, gt } from "drizzle-orm";
import { WS_CLOSE_CODES, WsEventSchema, type WsEvent } from "@xyzw/contracts";
import { identity } from "../http/identity.js";
import { iso } from "../core/time.js";
import { ApiError } from "../core/errors.js";
import { sessions, users } from "../db/schema/auth.js";
import type { Db } from "../db/client.js";

type Peer = {
  socket: WebSocket;
  userId: string;
  sessionId: string;
  family: string;
  alive: boolean;
};
export function createHub(app: FastifyInstance, db: Db) {
  const peers = new Set<Peer>();
  function valid(peer: Peer) {
    const now = iso();
    const connected =
      peer.socket.readyState === 1 && peer.socket.bufferedAmount < 262144;
    const active = (by: "session" | "family") =>
      connected &&
      db
        .select({ id: sessions.id })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(
          and(
            by === "session"
              ? eq(sessions.id, peer.sessionId)
              : eq(sessions.family, peer.family),
            eq(sessions.userId, peer.userId),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, now),
            gt(sessions.accessUntil, now),
            eq(users.status, "active"),
          ),
        )
        .get();
    if (active("session")) return true;
    // The old socket never inherits a replacement login. Distinguish a
    // successful rotation so reconnecting does not rotate the family again.
    peers.delete(peer);
    peer.socket.close(
      active("family") ? WS_CLOSE_CODES.rotated : WS_CLOSE_CODES.policy,
    );
    return false;
  }
  function emit(
    userId: string,
    event: Exclude<WsEvent, { type: "system.maintenance.changed" }>,
  ) {
    const packet = JSON.stringify(WsEventSchema.parse(event));
    for (const peer of peers)
      if (peer.userId === userId && valid(peer)) peer.socket.send(packet);
  }
  function maintenance(enabled: boolean, message: string) {
    const packet = JSON.stringify(
      WsEventSchema.parse({
        type: "system.maintenance.changed",
        ts: iso(),
        payload: { enabled, message },
      }),
    );
    for (const peer of peers) if (valid(peer)) peer.socket.send(packet);
  }
  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) {
        peer.socket.terminate();
        continue;
      }
      if (valid(peer)) {
        peer.alive = false;
        peer.socket.ping();
      }
    }
  }, 25000).unref();
  app.addHook("onClose", async () => {
    clearInterval(heartbeat);
    peers.clear();
  });
  app.get(
    "/ws",
    {
      websocket: true,
      schema: { hide: true },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      preValidation: async (req) => {
        if (!req.headers.origin || req.url !== "/ws")
          throw new ApiError(403, "FORBIDDEN", "无效的实时连接");
      },
    },
    (socket, req) => {
      const { session } = identity(req);
      const peer = {
        socket,
        userId: session.userId,
        sessionId: session.id,
        family: session.family,
        alive: true,
      };
      peers.add(peer);
      socket.on("close", () => peers.delete(peer));
      socket.on("error", () => peers.delete(peer));
      socket.on("pong", () => {
        peer.alive = true;
      });
      socket.on("message", (raw, binary) => {
        try {
          if (binary) return socket.close(WS_CLOSE_CODES.policy);
          if (!valid(peer)) return;
          const event = WsEventSchema.parse(JSON.parse(raw.toString()));
          if (event.type === "system.ping")
            socket.send(
              JSON.stringify(
                WsEventSchema.parse({
                  type: "system.pong",
                  ts: iso(),
                  payload: {},
                }),
              ),
            );
          else if (event.type !== "system.pong")
            socket.close(WS_CLOSE_CODES.policy);
        } catch {
          socket.close(WS_CLOSE_CODES.policy);
        }
      });
    },
  );
  return {
    emit,
    notify(id: string, title: string, ts: string) {
      const packet = JSON.stringify(
        WsEventSchema.parse({
          type: "notification.created",
          ts,
          payload: { id, title },
        }),
      );
      for (const peer of peers) if (valid(peer)) peer.socket.send(packet);
    },
    online: () => peers.size,
    maintenance,
    revalidate: () => {
      for (const peer of peers) valid(peer);
    },
  };
}
export type Hub = ReturnType<typeof createHub>;
