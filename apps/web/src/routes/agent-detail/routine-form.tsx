import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  focusBack,
  Input,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import { useRole } from "../../auth/guard.tsx";
import {
  MESSAGE_MAX_BYTES,
  SESSION_TITLE_MAX_CHARS,
  SESSION_TITLE_MAX_GRAPHEMES,
} from "../../auth/limits.ts";
import { lookedUpText } from "../../components/channel-text.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { HiddenPartsHint, useRoutineSave } from "./routine-save.tsx";
import { type Routine, routineRefusal, weekdayName } from "./routines.tsx";
import { useSlackBindings, useSlackChannelNames } from "./slack/queries.ts";

type Schedule = components["schemas"]["CreateRoutineRequest"]["schedule"];
type Kind = Schedule["kind"];
type CreateBody = components["schemas"]["CreateRoutineRequest"];
type Written = Omit<CreateBody, "thread_ts" | "kind" | "sources">;

const KINDS = [
  "once",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "every_hours",
] as const satisfies readonly Kind[];

const KIND_LABEL = {
  once: "agent.routines.form.kind.once",
  daily: "agent.routines.form.kind.daily",
  weekdays: "agent.routines.form.kind.weekdays",
  weekly: "agent.routines.form.kind.weekly",
  monthly: "agent.routines.form.kind.monthly",
  every_hours: "agent.routines.form.kind.every_hours",
} as const satisfies Record<Kind, MessageKey>;

// Monday first, as a week reads; 0 is Sunday.
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

const utf8 = new TextEncoder();
const WHOLE = /^[1-9]\d*$/;

type Problem =
  | "name"
  | "instructions"
  | "date"
  | "past"
  | "time"
  | "days"
  | "day"
  | "hours"
  | "channel"
  | "tokenMax";

interface Values {
  readonly name: string;
  readonly instructions: string;
  readonly kind: Kind;
  readonly date: string;
  readonly time: string;
  readonly days: readonly number[];
  readonly day: string;
  readonly hours: string;
  readonly zone: string;
  readonly bindingId: string;
  readonly tokenMax: string;
}

export function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function zoneOptions(current: string): readonly string[] {
  const known = Intl.supportedValuesOf("timeZone");
  return known.includes(current) ? known : [current, ...known];
}

/** Today in the browser's own calendar, as an input of type date reads it. */
function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function scheduleOf(values: Values): Schedule | null {
  const { kind, date, time } = values;
  if (time === "") return null;
  switch (kind) {
    case "once":
      return date === "" ? null : { kind, date, time };
    case "daily":
    case "weekdays":
      return { kind, time };
    case "weekly":
      return values.days.length === 0
        ? null
        : { kind, days: [...values.days].sort((a, b) => a - b), time };
    case "monthly": {
      const day = Number(values.day);
      return WHOLE.test(values.day) && day <= 31 ? { kind, day, time } : null;
    }
    case "every_hours":
      return date === "" || !WHOLE.test(values.hours)
        ? null
        : { kind, hours: Number(values.hours), date, time };
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The server's title rule: raw length, then graphemes once whitespace collapses. */
const nameTooLong = (name: string) =>
  name.length > SESSION_TITLE_MAX_CHARS ||
  Array.from(graphemes.segment(name.replace(/\s+/gu, " ").trim())).length >
    SESSION_TITLE_MAX_GRAPHEMES;

const tokenMaxTooBig = (text: string) =>
  WHOLE.test(text) && !Number.isSafeInteger(Number(text));

/** Whether the one run's minute has come already, on the clock it names. */
function isPast({ date, time, zone }: Values): boolean {
  if (time === "") return false;
  // Swedish writes a date and a time as the two inputs hold them.
  const now = new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: zone,
  }).format(new Date());
  return `${date} ${time}` <= now;
}

function problemsOf(
  values: Values,
  editing: boolean,
  /** Marks may stand in the name, which the server alone measures without. */
  marked: boolean,
): ReadonlySet<Problem> {
  const found = new Set<Problem>();
  if (values.name.trim() === "" || (!marked && nameTooLong(values.name)))
    found.add("name");
  if (
    values.instructions.trim() === "" ||
    utf8.encode(values.instructions).length > MESSAGE_MAX_BYTES
  )
    found.add("instructions");
  if (values.time === "") found.add("time");
  if (
    (values.kind === "once" || values.kind === "every_hours") &&
    values.date === ""
  )
    found.add("date");
  else if (values.kind === "once" && isPast(values)) found.add("past");
  if (values.kind === "weekly" && values.days.length === 0) found.add("days");
  if (
    values.kind === "monthly" &&
    !(WHOLE.test(values.day) && Number(values.day) <= 31)
  )
    found.add("day");
  if (values.kind === "every_hours" && !WHOLE.test(values.hours))
    found.add("hours");
  if (values.bindingId === "" && !editing) found.add("channel");
  const tokenMax = values.tokenMax.trim();
  if (tokenMax !== "" && (!WHOLE.test(tokenMax) || tokenMaxTooBig(tokenMax)))
    found.add("tokenMax");
  return found;
}

const blank = (): Values => ({
  name: "",
  instructions: "",
  kind: "weekdays",
  date: today(),
  time: "09:00",
  days: [1],
  day: "1",
  hours: "6",
  zone: browserZone(),
  bindingId: "",
  tokenMax: "",
});

function valuesOf(routine: Routine): Values {
  const { schedule } = routine;
  return {
    ...blank(),
    ...schedule,
    ...("day" in schedule ? { day: String(schedule.day) } : {}),
    ...("hours" in schedule ? { hours: String(schedule.hours) } : {}),
    name: routine.name,
    instructions: routine.instructions ?? "",
    zone: routine.time_zone,
  } as Values;
}

/** Making a routine in a channel of the agent's. */
export function RoutineFormDialog({
  agentId,
  onClose,
  onCreated,
}: {
  readonly agentId: string;
  readonly onClose: () => void;
  readonly onCreated: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  // An answer that never came may still have made the routine: the same key
  // with the same body gets it back instead of making a second.
  const attempt = useRef<{ key: string; json: string } | null>(null);
  const create = useMutation<unknown, ApiError, Written>({
    mutationFn: (written) => {
      const body: CreateBody = {
        ...written,
        thread_ts: null,
        kind: "task",
        sources: null,
      };
      const json = JSON.stringify(body);
      if (attempt.current?.json !== json)
        attempt.current = { key: crypto.randomUUID(), json };
      return unwrap(
        client.POST("/v1/agents/{id}/routines", {
          params: {
            path: { id: agentId },
            header: { "Idempotency-Key": attempt.current.key },
          },
          body,
        }),
      );
    },
    onSuccess: () => onCreated(),
  });
  return (
    <RoutineForm
      agentId={agentId}
      pending={create.isPending}
      refusal={
        create.error ? (
          <RefusalNote>{routineRefusal(t, create.error, role)}</RefusalNote>
        ) : null
      }
      onWritten={create.mutate}
      onClose={onClose}
    />
  );
}

/** Editing one: its channel, kind and token maximum stay as they were made. */
export function RoutineEditDialog({
  routine,
  onClose,
  onSaved,
}: {
  readonly routine: Routine;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const { client } = useWerft();
  const { save, pending, refusal, edited } = useRoutineSave(
    routine,
    (read, written: Written) => {
      const { name, instructions, schedule, time_zone } = written;
      return unwrap(
        client.PUT("/v1/routines/{id}", {
          params: { path: { id: routine.id } },
          body: {
            name,
            instructions,
            schedule,
            time_zone,
            ...read,
            revision: read.revision ?? 0,
          },
        }),
      );
    },
    onSaved,
  );
  return (
    <RoutineForm
      agentId={routine.agent_id}
      routine={routine}
      pending={pending}
      refusal={refusal}
      onEdited={edited}
      onWritten={save}
      onClose={onClose}
    />
  );
}

/**
 * What a routine says and when it runs and, on a new one, where: channel mode
 * only, since a thread is chosen where someone asks in Slack. The count line
 * above [Start] is counted again by the server whenever the schedule, zone or
 * channel changes; however high it is, [Start] stays on.
 */
function RoutineForm({
  agentId,
  routine,
  pending,
  refusal,
  onEdited,
  onWritten,
  onClose,
}: {
  readonly agentId: string;
  /** The one edited; none for a new one. */
  readonly routine?: Routine;
  readonly pending: boolean;
  readonly refusal: ReactNode;
  readonly onEdited?: () => void;
  readonly onWritten: (written: Written) => void;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const id = useId();
  const editing = routine !== undefined;
  // The button that opened it, still focused as it first draws.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [values, setValues] = useState<Values>(() =>
    routine ? valuesOf(routine) : blank(),
  );
  const [shown, setShown] = useState<ReadonlySet<Problem>>(new Set());
  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((was) => ({ ...was, [key]: value }));
    onEdited?.();
  };
  const bindings = useSlackBindings(agentId, !editing);
  const channels = (bindings.data?.items ?? []).filter(
    (binding) =>
      binding.surface_kind !== "dm" &&
      binding.external_surface_id !== null &&
      binding.status === "ready" &&
      binding.revoked_at === null,
  );
  const names = useSlackChannelNames(
    agentId,
    channels.flatMap((one) =>
      one.external_surface_id === null ? [] : [one.external_surface_id],
    ),
  );
  const channelName = (channelId: string) =>
    lookedUpText(t, names.data?.items, channelId) ?? channelId;

  const schedule = scheduleOf(values);
  const place =
    schedule !== null && values.bindingId !== ""
      ? {
          schedule,
          time_zone: values.zone,
          binding_id: values.bindingId,
        }
      : null;
  const preview = useQuery({
    queryKey: ["routine-preview", agentId, place],
    queryFn: () =>
      unwrap(
        client.POST("/v1/agents/{id}/routines/preview", {
          params: { path: { id: agentId } },
          body: place as NonNullable<typeof place>,
        }),
      ),
    enabled: place !== null,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const submit = () => {
    const problems = problemsOf(
      values,
      editing,
      routine?.hidden_digest !== undefined,
    );
    setShown(problems);
    if (problems.size > 0 || schedule === null || pending) return;
    const tokenMax = values.tokenMax.trim();
    onWritten({
      schedule,
      time_zone: values.zone,
      binding_id: values.bindingId,
      name: values.name.trim(),
      instructions: values.instructions,
      run_token_max: tokenMax === "" ? null : Number(tokenMax),
    });
  };
  const problem = (
    key: Problem,
    text: MessageKey,
    vars?: Record<string, string | number>,
  ) => (shown.has(key) ? <FieldError>{t(text, vars)}</FieldError> : null);
  const invalid = (key: Problem) => shown.has(key) || undefined;
  const needsDate = values.kind === "once" || values.kind === "every_hours";
  const tooLong = utf8.encode(values.instructions).length > MESSAGE_MAX_BYTES;

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-[var(--werft-layout-reading-width)]"
        onCloseAutoFocus={focusBack(opener)}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              editing
                ? "agent.routines.form.editTitle"
                : "agent.routines.form.title",
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              editing
                ? "agent.routines.form.editHint"
                : "agent.routines.form.hint",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field>
            <FieldLabel>{t("agent.routines.form.name")}</FieldLabel>
            <Input
              value={values.name}
              aria-invalid={invalid("name")}
              onChange={(event) => set("name", event.target.value)}
            />
            {problem(
              "name",
              nameTooLong(values.name)
                ? "agent.routines.form.nameTooLong"
                : "agent.routines.form.needName",
              { max: SESSION_TITLE_MAX_GRAPHEMES },
            )}
          </Field>
          <Field>
            <FieldLabel>{t("agent.routines.form.instructions")}</FieldLabel>
            <Textarea
              rows={4}
              value={values.instructions}
              aria-invalid={invalid("instructions")}
              onChange={(event) => set("instructions", event.target.value)}
            />
            <FieldDescription>
              {t("agent.routines.form.instructionsHint")}
            </FieldDescription>
            {routine ? <HiddenPartsHint routine={routine} /> : null}
            {problem(
              "instructions",
              tooLong
                ? "agent.routines.form.instructionsTooLong"
                : "agent.routines.form.needInstructions",
              { max: MESSAGE_MAX_BYTES / 1024 },
            )}
          </Field>
          <Field>
            <FieldLabel>{t("agent.routines.form.kind")}</FieldLabel>
            <NativeSelect
              value={values.kind}
              onChange={(event) => set("kind", event.target.value as Kind)}
            >
              {KINDS.map((kind) => (
                <NativeSelectOption key={kind} value={kind}>
                  {t(KIND_LABEL[kind])}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {values.kind === "weekly" ? (
            <FieldSet
              className="gap-3"
              aria-describedby={shown.has("days") ? `${id}-days` : undefined}
            >
              <FieldLegend variant="label" className="mb-0">
                {t("agent.routines.form.days")}
              </FieldLegend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {WEEK.map((day) => (
                  <Field key={day} orientation="horizontal" className="w-auto">
                    <Checkbox
                      checked={values.days.includes(day)}
                      aria-invalid={invalid("days")}
                      onCheckedChange={(checked) =>
                        set(
                          "days",
                          checked === true
                            ? [...values.days, day]
                            : values.days.filter((one) => one !== day),
                        )
                      }
                    />
                    <FieldLabel>{weekdayName(locale, day, "long")}</FieldLabel>
                  </Field>
                ))}
              </div>
              {shown.has("days") ? (
                <FieldError id={`${id}-days`}>
                  {t("agent.routines.form.needDays")}
                </FieldError>
              ) : null}
            </FieldSet>
          ) : null}
          {values.kind === "monthly" ? (
            <Field>
              <FieldLabel>{t("agent.routines.form.day")}</FieldLabel>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                value={values.day}
                aria-invalid={invalid("day")}
                onChange={(event) => set("day", event.target.value)}
              />
              {problem("day", "agent.routines.form.badDay")}
            </Field>
          ) : null}
          {values.kind === "every_hours" ? (
            <Field>
              <FieldLabel>{t("agent.routines.form.hours")}</FieldLabel>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                value={values.hours}
                aria-invalid={invalid("hours")}
                onChange={(event) => set("hours", event.target.value)}
              />
              {problem("hours", "agent.routines.form.badHours")}
            </Field>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            {needsDate ? (
              <Field>
                <FieldLabel>
                  {t(
                    values.kind === "once"
                      ? "agent.routines.form.date"
                      : "agent.routines.form.startDate",
                  )}
                </FieldLabel>
                <Input
                  type="date"
                  value={values.date}
                  aria-invalid={invalid("date") || invalid("past")}
                  onChange={(event) => set("date", event.target.value)}
                />
                {problem("date", "agent.routines.form.needDate") ??
                  problem("past", "agent.routines.refused.no_run_left")}
              </Field>
            ) : null}
            <Field>
              <FieldLabel>{t("agent.routines.form.time")}</FieldLabel>
              <Input
                type="time"
                value={values.time}
                aria-invalid={invalid("time")}
                onChange={(event) => set("time", event.target.value)}
              />
              {problem("time", "agent.routines.form.needTime")}
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("agent.routines.form.zone")}</FieldLabel>
            <NativeSelect
              value={values.zone}
              onChange={(event) => set("zone", event.target.value)}
            >
              {zoneOptions(values.zone).map((zone) => (
                <NativeSelectOption key={zone} value={zone}>
                  {zone}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>
              {t("agent.routines.form.zoneHint")}
            </FieldDescription>
          </Field>
          {editing ? null : (
            <>
              <Field>
                <FieldLabel>{t("agent.routines.form.channel")}</FieldLabel>
                <NativeSelect
                  value={values.bindingId}
                  aria-invalid={invalid("channel")}
                  onChange={(event) => set("bindingId", event.target.value)}
                >
                  <NativeSelectOption value="">
                    {t("agent.routines.form.channelPick")}
                  </NativeSelectOption>
                  {channels.map((binding) => (
                    <NativeSelectOption key={binding.id} value={binding.id}>
                      {channelName(binding.external_surface_id ?? "")}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {bindings.data && channels.length === 0 ? (
                  <FieldDescription>
                    {t("agent.routines.form.noChannels")}
                  </FieldDescription>
                ) : null}
                {problem("channel", "agent.routines.form.needChannel")}
              </Field>
              <Field>
                <FieldLabel>{t("agent.routines.form.tokenMax")}</FieldLabel>
                <Input
                  type="text"
                  inputMode="numeric"
                  value={values.tokenMax}
                  aria-invalid={invalid("tokenMax")}
                  onChange={(event) => set("tokenMax", event.target.value)}
                />
                <FieldDescription>
                  {t("agent.routines.form.tokenMaxHint")}
                </FieldDescription>
                {problem(
                  "tokenMax",
                  tokenMaxTooBig(values.tokenMax.trim())
                    ? "agent.routines.form.tokenMaxTooBig"
                    : "agent.routines.form.badTokenMax",
                  { max: Number.MAX_SAFE_INTEGER.toLocaleString(locale) },
                )}
              </Field>
            </>
          )}
        </form>
        {preview.data && place !== null ? (
          <Text variant="sub" data-slot="routine-preview-counts">
            {t("agent.routines.counts", {
              on: preview.data.on_count,
              runs: preview.data.runs_within_day,
            })}
          </Text>
        ) : null}
        {refusal}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={`${id}-form`}
            aria-disabled={pending || undefined}
          >
            {t(
              editing
                ? "agent.routines.held.save"
                : "agent.routines.form.start",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
