// When the slack role asks Slack again what each channel with sessions is: one
// row of the execution settings form, with an input for each of its two keys.
import type { InstallationConfig } from "@werft-ai/contracts";
import { Button, FieldError, FieldLabel, Input, Text } from "@werft-ai/ui";
import { type Ref, useId } from "react";
import { FormRow } from "../components/form-row.tsx";
import { useI18n } from "../i18n/i18n.tsx";

const MINUTE_KEY = "slack_channel_kind_check_utc_minute";
const HOURS_KEY = "slack_channel_kind_check_interval_hours";

type Typed = { [MINUTE_KEY]?: string; [HOURS_KEY]?: string };
type Patch = { [MINUTE_KEY]?: number; [HOURS_KEY]?: number };
type Invalid = "channelKind" | "channelKindHours";

export const utcTimeText = (minute: number) =>
  [Math.floor(minute / 60), minute % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

/** `HH:MM` as the minute of the day; else null. */
export function utcMinuteOf(text: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** A whole number of hours from 1 to a week; else null. */
export function checkHoursOf(text: string): number | null {
  const hours = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  return hours >= 1 && hours <= 168 ? hours : null;
}

/** What one save sends of the two keys, and the inputs whose text cannot be. */
export function channelKindPending(
  config: InstallationConfig,
  typed: Typed,
): { readonly patch: Patch; readonly invalid: readonly Invalid[] } {
  const patch: Patch = {};
  const invalid: Invalid[] = [];
  // An API older than the keys answers without them.
  for (const [key, row, parse] of [
    [MINUTE_KEY, "channelKind", utcMinuteOf],
    [HOURS_KEY, "channelKindHours", checkHoursOf],
  ] as const) {
    const entry = config[key];
    const text = typed[key];
    if (entry === undefined || text === undefined) continue;
    const value = parse(text);
    if (value === null) invalid.push(row);
    else if (value !== entry.value) patch[key] = value;
  }
  return { patch, invalid };
}

export function ChannelKindRow({
  config,
  typed,
  timeError,
  hoursError,
  timeRef,
  hoursRef,
  onChange,
}: {
  readonly config: InstallationConfig;
  readonly typed: Typed;
  readonly timeError: string | undefined;
  readonly hoursError: string | undefined;
  readonly timeRef: Ref<HTMLInputElement>;
  readonly hoursRef: Ref<HTMLInputElement>;
  readonly onChange: (next: Typed) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const minute = config[MINUTE_KEY];
  const hours = config[HOURS_KEY];
  if (minute === undefined || hours === undefined) return null;
  const defaults = {
    [MINUTE_KEY]: utcTimeText(minute.default),
    [HOURS_KEY]: `${hours.default}`,
  };
  const shown = {
    [MINUTE_KEY]: typed[MINUTE_KEY] ?? utcTimeText(minute.value),
    [HOURS_KEY]: typed[HOURS_KEY] ?? `${hours.value}`,
  };
  const isDefault =
    utcMinuteOf(shown[MINUTE_KEY]) === minute.default &&
    checkHoursOf(shown[HOURS_KEY]) === hours.default;

  const control = (
    name: "time" | "hours",
    key: typeof MINUTE_KEY | typeof HOURS_KEY,
    saved: boolean,
    error: string | undefined,
    ref: Ref<HTMLInputElement>,
  ) => (
    <>
      <FieldLabel htmlFor={`${id}-${name}`} className="font-normal">
        {t(`limits.channelKind.${name}.label`)}
      </FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          ref={ref}
          id={`${id}-${name}`}
          className="max-w-50"
          name={key}
          inputMode={name === "time" ? "text" : "numeric"}
          placeholder={name === "time" ? "HH:MM" : undefined}
          value={shown[key]}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={`${id}-${name}-notes ${id}-${name}-error`}
          onChange={(event) => onChange({ [key]: event.target.value })}
        />
        {name === "hours" ? (
          <Text as="span" variant="sub" aria-hidden="true">
            {t("limits.channelKind.hours.unit")}
          </Text>
        ) : null}
      </div>
      <Text id={`${id}-${name}-notes`} variant="meta">
        {t(saved ? "limits.defaultIs" : "limits.defaultApplies", {
          value:
            name === "time"
              ? `${defaults[key]} UTC`
              : t("limits.channelKind.hours.value", { value: defaults[key] }),
        })}
      </Text>
      <FieldError id={`${id}-${name}-error`}>{error}</FieldError>
    </>
  );

  return (
    <FormRow
      label={t("limits.channelKind.title")}
      hint={t("limits.channelKind.description")}
    >
      {control("time", MINUTE_KEY, minute.saved, timeError, timeRef)}
      {control("hours", HOURS_KEY, hours.saved, hoursError, hoursRef)}
      {isDefault ? null : (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          onClick={() => onChange(defaults)}
        >
          {t("limits.useDefault")}
        </Button>
      )}
      <Text variant="meta">{t("limits.channelKind.applies")}</Text>
    </FormRow>
  );
}
