import type { WsEvent } from "@xyzw/contracts";

// The scheduler publishes account-scoped facts. WebSocket delivery and
// subscriber authentication belong to the app's realtime adapter.
export type EmitTaskEvent = (
  userId: string,
  event: Extract<WsEvent, {
    type: "role.connection.changed" | "task.log.appended" | "task.run.updated";
  }>,
) => void;
