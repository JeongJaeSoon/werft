import {
  type UseMutationResult,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AchievementJudgeChangeResponse,
  AchievementJudgeResponse,
  AchievementJudgeSettings,
} from "@werft-ai/contracts";
import { useWerft, VALUES } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Badge,
  FieldError,
  FieldLabel,
  RefusalNote,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useMe, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SettingField } from "../components/setting-field.tsx";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { changeRefusal } from "./achievement-rule-checks.ts";
import { useUsage } from "./achievement-rules-data.ts";
import { useAchievementJudge } from "./decision-model.tsx";
import { type Draft, draftOf, numberOf } from "./execution-limits-data.ts";
import { useNumberText, useRangeText } from "./limit-row.tsx";
import { sectionTarget } from "./section-target.ts";
import { EstimatedCalls } from "./session-achievements.tsx";
import { FormDialog } from "./settings-entries.tsx";

export const JUDGE_SECTION = "achievement-judge";
const FIELDS = VALUES.achievement_judge.fields;
/** What turning the judging by turns on starts from. */
const FIRST_TURNS = 10;

/** The numbers, which a window changes, and their names. */
const NUMBERS = {
  every_n_turns: "achievementRules.judge.turns",
  daily_budget_usd: "achievementRules.judge.dailyBudget",
  max_per_session: "achievementRules.judge.maxPerSession",
} as const;
type JudgeNumber = keyof typeof NUMBERS;

type Save = UseMutationResult<
  AchievementJudgeChangeResponse,
  ApiError,
  Partial<AchievementJudgeSettings>
>;

/** When the rules judged by AI are judged, by what, and for how much. */
export function JudgeCard({ reason }: { readonly reason: string | undefined }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const numberText = useNumberText();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const judge = useAchievementJudge();
  const today = useUsage("1");
  const month = useUsage("month");
  const [changing, setChanging] = useState<{
    readonly name: JudgeNumber;
    readonly opener: HTMLElement;
  } | null>(null);

  const save: Save = useMutation({
    mutationFn: (body) =>
      unwrap(
        client.PUT("/v1/workspaces/{id}/achievement-judge", {
          params: { path: { id: workspaceId } },
          body,
        }),
      ),
    onSuccess: ({ achievement_judge }) => {
      queryClient.setQueryData<AchievementJudgeResponse>(
        scopedKey(client, "achievement-judge"),
        (old) => ({
          achievement_judge,
          connections: old?.connections ?? [],
        }),
      );
      notify(t("achievementRules.judge.saved"));
    },
  });

  if (judge.isError) {
    return (
      <div>
        <LoadFailure error={judge.error} onRetry={() => void judge.refetch()} />
      </div>
    );
  }
  if (!judge.data)
    return <Skeleton lines={4} label={t("status.loading.title")} />;

  const { achievement_judge: settings, connections } = judge.data;
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const spent = (figures: typeof today) =>
    figures.data ? usd(figures.data.judge_cost_usd) : "—";
  const busy = save.isPending;
  const change = (body: Partial<AchievementJudgeSettings>) => {
    if (!busy) save.mutate(body);
  };
  const named = settings.connection_id;
  const turns = settings.every_n_turns;
  /** The refusal of a row that saves as it is pressed; a window says its own. */
  const resultOf = (name: keyof AchievementJudgeSettings) =>
    save.error && changing === null && name in (save.variables ?? {}) ? (
      <RefusalNote>{changeRefusal(t, save.error, role)}</RefusalNote>
    ) : undefined;
  const switchFor = (name: "on_evidence" | "on_idle") => (
    <Switch
      checked={settings[name]}
      aria-disabled={busy || undefined}
      onCheckedChange={(on) => change({ [name]: on })}
    />
  );
  const changeButton = (name: JudgeNumber) => (
    <RowAction
      aria-label={t("limits.changeOf", { name: t(NUMBERS[name]) })}
      onClick={(event) => {
        save.reset();
        setChanging({ name, opener: event.currentTarget });
      }}
    >
      {t("limits.change")}
    </RowAction>
  );

  return (
    <SettingsSection
      {...sectionTarget(JUDGE_SECTION)}
      title={t("achievementRules.judge.title")}
      description={t("achievementRules.judge.description")}
      foot={
        today.readable && month.readable ? (
          <Text as="span" variant="meta">
            {t("achievementRules.judge.cost", {
              today: spent(today),
              budget: usd(settings.daily_budget_usd),
              month: spent(month),
            })}
            <EstimatedCalls count={month.data?.judge_estimated_call_count} />
          </Text>
        ) : null
      }
      rows={
        <>
          <SettingRow
            id="achievement_judge"
            title={t("achievementRules.judge.judge")}
            badge={
              <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
            }
            description={t("achievementRules.judge.judgeHint")}
            details={t("achievementRules.judge.judgeDetail")}
            locked={reason}
            warning={
              named === null ? t("achievementRules.judge.notJudged") : undefined
            }
            choice={{
              value: named ?? "",
              busy,
              options: [
                {
                  value: "",
                  label: t("achievementRules.judge.noConnection"),
                },
                ...connections.map((id) => ({ value: id, label: id })),
                // Named before it was disabled: shown as it is.
                ...(named === null || connections.includes(named)
                  ? []
                  : [
                      {
                        value: named,
                        label: t("achievementRules.judge.unavailable", {
                          id: named,
                        }),
                      },
                    ]),
              ],
              onChange: (id) => change({ connection_id: id || null }),
            }}
            result={resultOf("connection_id")}
          />
          <SettingRow
            title={t("achievementRules.judge.onEvidence")}
            description={t("achievementRules.judge.onEvidenceHint")}
            locked={reason}
            control={switchFor("on_evidence")}
            result={resultOf("on_evidence")}
          />
          <SettingRow
            title={t("achievementRules.judge.turns")}
            meta={
              turns === null
                ? undefined
                : t("achievementRules.judge.everyTurns", { count: turns })
            }
            locked={reason}
            control={
              <Switch
                checked={turns !== null}
                aria-disabled={busy || undefined}
                onCheckedChange={(on) =>
                  change({ every_n_turns: on ? FIRST_TURNS : null })
                }
              />
            }
            actions={
              turns === null || reason !== undefined
                ? undefined
                : changeButton("every_n_turns")
            }
            result={resultOf("every_n_turns")}
          />
          <SettingRow
            title={t("achievementRules.judge.onIdle")}
            description={t("achievementRules.judge.onIdleHint")}
            locked={reason}
            control={switchFor("on_idle")}
            result={resultOf("on_idle")}
          />
          <SettingRow
            title={t("achievementRules.judge.transcript")}
            description={t("achievementRules.judge.transcriptHint")}
            locked={reason}
            choice={{
              value: settings.transcript,
              busy,
              options: FIELDS.transcript.values.map((value) => ({
                value,
                label: t(`achievementRules.judge.transcript.${value}`),
              })),
              onChange: (transcript) =>
                change({
                  transcript: transcript as typeof settings.transcript,
                }),
            }}
            result={resultOf("transcript")}
          />
          <SettingRow
            title={t("achievementRules.judge.dailyBudget")}
            description={t("achievementRules.judge.dailyBudgetHint")}
            locked={reason}
            status={usd(settings.daily_budget_usd)}
            actions={changeButton("daily_budget_usd")}
            opensAll
          />
          <SettingRow
            title={t("achievementRules.judge.maxPerSession")}
            locked={reason}
            status={numberText(
              FIELDS.max_per_session,
              settings.max_per_session,
            )}
            actions={changeButton("max_per_session")}
          />
        </>
      }
    >
      {changing ? (
        <NumberDialog
          name={changing.name}
          opener={changing.opener}
          settings={settings}
          save={save}
          onClose={() => setChanging(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

function NumberDialog({
  name,
  opener,
  settings,
  save,
  onClose,
}: {
  readonly name: JudgeNumber;
  readonly opener: HTMLElement;
  readonly settings: AchievementJudgeSettings;
  readonly save: Save;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const role = useRole();
  const rangeText = useRangeText();
  const id = useId();
  const rule = FIELDS[name];
  const [draft, setDraft] = useState<Draft>(() =>
    draftOf(rule, settings[name]),
  );
  const [invalid, setInvalid] = useState(false);
  const title = t(NUMBERS[name]);
  return (
    <FormDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      opener={opener}
      pending={save.isPending}
      title={title}
      description={
        name === "daily_budget_usd"
          ? t("achievementRules.judge.dailyBudgetHint")
          : rangeText(rule)
      }
      error={save.error ? changeRefusal(t, save.error, role) : null}
      submitLabel={t("limits.save")}
      pendingLabel={t("limits.saving")}
      onSubmit={() => {
        const value = numberOf(rule, draft);
        if (value === null) setInvalid(true);
        else if (value === settings[name]) onClose();
        else save.mutate({ [name]: value }, { onSuccess: onClose });
      }}
    >
      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor={`${id}-value`} className="sr-only">
          {title}
        </FieldLabel>
        <SettingField
          value={rule}
          draft={draft}
          title={title}
          onChange={(next) => {
            setDraft(next);
            setInvalid(false);
          }}
          props={{
            id: `${id}-value`,
            name,
            "aria-invalid": invalid || undefined,
            "aria-describedby": invalid ? `${id}-error` : undefined,
          }}
        />
        <FieldError id={`${id}-error`}>
          {invalid ? rangeText(rule) : undefined}
        </FieldError>
      </div>
    </FormDialog>
  );
}
