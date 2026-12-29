import { useEffect, useState } from "react";
import { realtimeWsClient } from "@/lib/ws-client";
import { useRoleSettingsQuery } from "@/features/role-settings/api";
import { arenaCooldownText } from "./arenaBatchStatus";

export function useArenaCooldown(roleId: string) {
  const settings = useRoleSettingsQuery(roleId);
  const [event, setEvent] = useState<{ roleId: string; until: number } | null>(
    null,
  );
  const [now, setNow] = useState(Date.now);
  const stored = settings.data?.reconnectAfter;
  const until = Math.max(
    stored ? Date.parse(stored) || 0 : 0,
    event?.roleId === roleId ? event.until : 0,
  );

  useEffect(
    () =>
      realtimeWsClient.subscribe((message) => {
        if (
          message.type !== "role.connection.changed" ||
          message.payload.roleId !== roleId ||
          !message.payload.reconnectAfter
        )
          return;
        const next = Date.parse(message.payload.reconnectAfter);
        setNow(Date.now());
        setEvent((prev) => ({
          roleId,
          until: Math.max(next, prev?.roleId === roleId ? prev.until : 0),
        }));
      }),
    [roleId],
  );

  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    if (until <= Date.now()) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= until) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [until]);

  return {
    cooldown: arenaCooldownText(until, now),
    settingsReady: settings.isSuccess,
    refreshCooldown: settings.refetch,
  };
}
