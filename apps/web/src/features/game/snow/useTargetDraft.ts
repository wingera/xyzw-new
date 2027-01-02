import { useState } from "react";

// Returning to the same form should keep the preferred batch size and reset
// a spent target when the game reports new progress.
export function useTargetDraft<T>(progress: number, fallback: T) {
  const [draft, setDraft] = useState<{ progress: number; value: T }>();
  const value = draft?.progress === progress ? draft.value : fallback;
  return [value, (next: T) => setDraft({ progress, value: next })] as const;
}
