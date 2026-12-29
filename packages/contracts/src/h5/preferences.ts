import { z } from "zod";

// Only the game's finite settings are portable. Never accept a storage dump,
// a client-selected identity, arbitrary keys, or free-form strings here.
const toggle = z.enum(["true", "false"]);
const fields = {
  MUSIC_OPEN: toggle,
  SOUND_OPEN: toggle,
  VIBRATE_OPEN: toggle,
  CLICK_EFFECT_OPEN: toggle,
  SIMPLIFY_FLY_NUMBER: toggle,
  PRIVACY_OPEN: toggle,
  AFK_GAP: z.enum(["0", "1", "2", "3"]),
  PIXEL_LEVEL: z.enum(["0", "1", "2"]),
  ClientFPS: z.enum(["15", "30", "60", "120"]),
};
export const H5GamePreferencesSchema = z.strictObject(fields).partial();
export type H5GamePreferences = z.infer<typeof H5GamePreferencesSchema>;

// Serialized into the isolated game frame without shipping Zod or exposing
// unrelated workbench code to the launcher.
export const H5_GAME_PREFERENCE_OPTIONS = Object.fromEntries<readonly string[]>(
  Object.entries(fields).map(([key, type]) => [key, type.options]),
);

export const H5PreferenceContextSchema = z.strictObject({
  gameRoleId: z.string().min(1).max(128),
  values: H5GamePreferencesSchema,
});
export type H5PreferenceContext = z.infer<typeof H5PreferenceContextSchema>;
export const H5PreferencesSavedSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({ saved: z.literal(true) }),
});
