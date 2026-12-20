// When the slack role asks Slack again what each channel with sessions is: two
// installation settings, saved apart from the limits above them.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  InstallationConfig,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Button, FieldError, Input, SettingsSection, Text } from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { FormRow } from "../components/form-row.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";

const MINUTE_KEY = "slack_channel_kind_check_utc_minute";
const HOURS_KEY = "slack_channel_kind_check_interval_hours";

type Patch = { [MINUTE_KEY]?: number; [HOURS_KEY]?: number };
type Field = "time" | "hours";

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

export function SlackChannelKindCheck({
  onOutcome,
}: {
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const id = useId();
  const key = scopedKey(client, "installation-config");
  // The limits form's read; its loading and failure are shown there.
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation-config"),
      ) as Promise<InstallationConfig>,
    retry: false,
  });
  const [drafts, setDrafts] = useState<Partial<Record<Field, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

  const save = useMutation<UpdateInstallationConfigResponse, ApiError, Patch>({
    mutationFn: (body) =>
      unwrap(client.PATCH("/v1/installation-config", { body })),
    onMutate: () => onOutcome(null),
    onSuccess: (answer) => {
      const { receipt_id: _receipt, ...next } = answer;
      queryClient.setQueryData<InstallationConfig>(key, next);
      setDrafts({});
      onOutcome({ kind: "notice", text: t("limits.channelKind.saved") });
    },
    onError: (error, sent) => {
      if (error.code !== "BAD_REQUEST") {
        onOutcome({
          kind: "error",
          text: refusalText(t, error, "installation.settings.manage", role),
        });
        return;
      }
      setErrors({
        ...(MINUTE_KEY in sent && {
          time: t("limits.channelKind.time.invalid"),
        }),
        ...(HOURS_KEY in sent && {
          hours: t("limits.channelKind.hours.invalid"),
        }),
      });
      onOutcome({ kind: "error", text: t("limits.notSaved") });
    },
  });

  // An API older than the keys answers without them.
  const minute = read.data?.[MINUTE_KEY];
  const hours = read.data?.[HOURS_KEY];
  if (minute === undefined || hours === undefined) return null;

  const typed = {
    time: drafts.time ?? utcTimeText(minute.value),
    hours: drafts.hours ?? `${hours.value}`,
  };
  const parsed = {
    time: utcMinuteOf(typed.time),
    hours: checkHoursOf(typed.hours),
  };
  const patch: Patch = {
    ...(parsed.time !== null &&
      parsed.time !== minute.value && { [MINUTE_KEY]: parsed.time }),
    ...(parsed.hours !== null &&
      parsed.hours !== hours.value && { [HOURS_KEY]: parsed.hours }),
  };
  const invalid = (["time", "hours"] as const).filter(
    (field) => parsed[field] === null,
  );
  const clean = invalid.length === 0 && Object.keys(patch).length === 0;

  const change = (field: Field, text: string) => {
    setDrafts((current) => ({ ...current, [field]: text }));
    setErrors(({ [field]: _, ...rest }) => rest);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || clean) return;
    setErrors(
      Object.fromEntries(
        invalid.map((field) => [
          field,
          t(`limits.channelKind.${field}.invalid`),
        ]),
      ),
    );
    if (invalid.length === 0) save.mutate(patch);
  };

  const row = (field: Field, saved: boolean, fallback: string) => (
    <FormRow
      label={t(`limits.channelKind.${field}.title`)}
      hint={t(`limits.channelKind.${field}.hint`)}
    >
      <div className="flex items-center gap-2">
        <Input
          className="max-w-50"
          name={field === "time" ? MINUTE_KEY : HOURS_KEY}
          inputMode={field === "time" ? "text" : "numeric"}
          placeholder={field === "time" ? "HH:MM" : undefined}
          value={typed[field]}
          aria-label={t(`limits.channelKind.${field}.label`)}
          aria-invalid={errors[field] !== undefined || undefined}
          aria-describedby={`${id}-${field}-notes ${id}-${field}-error`}
          onChange={(event) => change(field, event.target.value)}
        />
        {field === "hours" ? (
          <Text as="span" variant="sub" aria-hidden="true">
            {t("limits.channelKind.hours.unit")}
          </Text>
        ) : null}
        {typed[field] === fallback ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => change(field, fallback)}
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <div id={`${id}-${field}-notes`} className="flex min-w-0 flex-col gap-2">
        <Text variant="meta">
          {t(saved ? "limits.defaultIs" : "limits.defaultApplies", {
            value:
              field === "time"
                ? `${fallback} UTC`
                : t("limits.channelKind.hours.value", { value: fallback }),
          })}
        </Text>
        <Text variant="meta">{t("limits.channelKind.applies")}</Text>
      </div>
      <FieldError id={`${id}-${field}-error`}>{errors[field]}</FieldError>
    </FormRow>
  );

  return (
    <SettingsSection
      title={t("limits.channelKind.title")}
      description={t("limits.channelKind.description")}
      onSubmit={submit}
      foot={
        <>
          <Text as="span" variant="meta">
            {clean ? t("limits.clean") : t("limits.channelKind.dirty")}
          </Text>
          <Button
            type="submit"
            size="sm"
            aria-disabled={save.isPending || clean || undefined}
          >
            {t("limits.save")}
          </Button>
        </>
      }
    >
      <div>
        {row("time", minute.saved, utcTimeText(minute.default))}
        {row("hours", hours.saved, `${hours.default}`)}
      </div>
    </SettingsSection>
  );
}
