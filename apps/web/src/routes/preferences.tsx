import {
  Field,
  FieldContent,
  FieldLabel,
  RadioGroup,
  RadioGroupItem,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId } from "react";
import { chooseTheme, type Theme, useTheme } from "../components/theme.ts";
import { LOCALE_NAMES, LOCALES, type Locale, useI18n } from "../i18n/i18n.tsx";

const SECTION_ID = "preferences";
const THEME_ORDER: readonly Theme[] = ["light", "dark", "system"];

/**
 * How the console looks to the caller. The theme stays in this browser; the
 * language is also saved on the server (useSavedLocale), for Slack.
 */
export function Preferences() {
  const { t, locale, setLocale } = useI18n();
  const theme = useTheme();
  return (
    <SettingsSection id={SECTION_ID} tabIndex={-1} title={t("nav.preferences")}>
      <ChoiceCard
        title={t("common.language")}
        hint={t("preferences.languageHint")}
        value={locale}
        onChange={(value) => setLocale(value as Locale)}
        options={LOCALES.map((value) => ({
          value,
          // Each language in its own words, whatever the page shows now.
          label: <span lang={value}>{LOCALE_NAMES[value]}</span>,
          note: t(`preferences.languageNote.${value}`),
        }))}
      />
      <ChoiceCard
        title={t("shell.theme")}
        hint={t("preferences.themeHint")}
        value={theme}
        onChange={(value) => chooseTheme(value as Theme)}
        options={THEME_ORDER.map((value) => ({
          value,
          label: t(`shell.theme.${value}`),
          note: t(`preferences.themeNote.${value}`),
        }))}
      />
    </SettingsSection>
  );
}

function ChoiceCard({
  title,
  hint,
  value,
  onChange,
  options,
}: {
  readonly title: string;
  readonly hint: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly {
    readonly value: string;
    readonly label: ReactNode;
    readonly note: string;
  }[];
}) {
  const hintId = useId();
  return (
    <SettingsSection
      title={title}
      titleAs="h3"
      description={hint}
      descriptionId={hintId}
    >
      <div className="@container">
        <RadioGroup
          aria-label={title}
          aria-describedby={hintId}
          value={value}
          onValueChange={onChange}
          className="gap-2 @[560px]:grid-cols-3"
        >
          {options.map((option) => (
            <FieldLabel key={option.value}>
              <Field orientation="horizontal" className="items-start">
                <RadioGroupItem value={option.value} />
                <FieldContent className="gap-1">
                  <span>{option.label}</span>
                  <Text as="span" variant="meta">
                    {option.note}
                  </Text>
                </FieldContent>
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
      </div>
    </SettingsSection>
  );
}
