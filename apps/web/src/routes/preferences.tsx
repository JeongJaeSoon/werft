import {
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsSection,
} from "@werft-ai/ui";
import { useId } from "react";
import { chooseTheme, THEMES, useTheme } from "../components/theme.ts";
import {
  chooseTimeDisplay,
  TIME_DISPLAYS,
  useTimeDisplay,
} from "../components/time-display.ts";
import { LOCALE_NAMES, type Locale, useI18n } from "../i18n/i18n.tsx";

const SECTION_ID = "preferences";
const LANGUAGE_ORDER: readonly Locale[] = ["ko", "en", "ja"];

/**
 * How the console looks to the caller. Theme and time display stay in this
 * browser; the language is also saved on the server (useSavedLocale), for
 * Slack.
 */
export function Preferences() {
  const { t, locale, setLocale } = useI18n();
  const theme = useTheme();
  const timeDisplay = useTimeDisplay();
  return (
    <SettingsSection
      id={SECTION_ID}
      tabIndex={-1}
      title={t("menu.preferences")}
      rows={
        <>
          <ChoiceRow
            title={t("common.language")}
            hint={t("preferences.languageHint")}
            value={locale}
            onChange={setLocale}
            options={LANGUAGE_ORDER}
            // Each language in its own words, whatever the page shows now.
            label={(value) => LOCALE_NAMES[value]}
            lang={(value) => value}
          />
          <ChoiceRow
            title={t("shell.theme")}
            value={theme}
            onChange={chooseTheme}
            options={THEMES}
            label={(value) => t(`shell.theme.${value}`)}
          />
          <ChoiceRow
            title={t("preferences.time")}
            hint={t("preferences.timeHint")}
            value={timeDisplay}
            onChange={chooseTimeDisplay}
            options={TIME_DISPLAYS}
            label={(value) => t(`preferences.time.${value}`)}
          />
        </>
      }
    />
  );
}

function ChoiceRow<T extends string>({
  title,
  hint,
  value,
  onChange,
  options,
  label,
  lang,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly options: readonly T[];
  readonly label: (value: T) => string;
  readonly lang?: (value: T) => string;
}) {
  const hintId = useId();
  return (
    <SettingRow
      stackOnPhone
      title={title}
      description={hint ? <span id={hintId}>{hint}</span> : null}
      actions={
        <SegmentedControl
          aria-label={title}
          aria-describedby={hint ? hintId : undefined}
          value={value}
          onValueChange={(next) => onChange(next as T)}
        >
          {options.map((option) => (
            <SegmentedControlItem
              key={option}
              value={option}
              lang={lang?.(option)}
            >
              {label(option)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      }
    />
  );
}
