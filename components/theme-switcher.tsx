"use client";

import { useI18n } from "@/lib/i18n/provider";
import { resolveTheme, type Theme } from "@/lib/theme";

export default function ThemeSwitcher({
  theme,
  onChange,
}: {
  theme: Theme;
  onChange: (theme: Theme) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span>{t("Theme")}</span>
      <select
        value={theme}
        onChange={(event) => onChange(resolveTheme(event.target.value))}
        className="min-h-9 rounded border border-border bg-surface px-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <option value="system">{t("System")}</option>
        <option value="light">{t("Light")}</option>
        <option value="dark">{t("Dark")}</option>
      </select>
    </label>
  );
}
