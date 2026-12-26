export const THEME_COOKIE = "openreply-theme";
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Follow the device until someone chooses. */
export function resolveTheme(value: unknown): Theme {
  return THEMES.find((theme) => theme === value) ?? "system";
}
