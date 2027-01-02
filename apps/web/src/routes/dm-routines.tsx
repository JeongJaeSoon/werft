import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { PersonRoutine } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  formatTableDateTime,
  Heading,
  Link,
  RefusalNote,
  RowList,
  RowListItem,
  Skeleton,
  StatusText,
  Text,
  useTimeFormat,
  VisibleText,
} from "@werft-ai/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import { personRoutinesQuery } from "../api/assistant.ts";
import { resendHeaders } from "../api/retry.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  type ScreenWriteRules,
  useScreenWrite,
} from "../components/screen-write.ts";
import { useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { RUN_REASON } from "./agent-detail/routine-run-reasons.ts";
import { routineRefusal, scheduleText } from "./agent-detail/routines.tsx";

const PAUSED_WHY = {
  person: "assistant.routines.pausedWhy.person",
  misses: "assistant.routines.pausedWhy.misses",
  unable: "assistant.routines.pausedWhy.unable",
} as const satisfies Record<
  NonNullable<PersonRoutine["paused_reason"]>,
  MessageKey
>;

const RUN_STATE = {
  open: "agent.routines.run.state.open",
  ended: "agent.routines.run.state.ended",
  skipped: "agent.routines.run.state.skipped",
  failed: "agent.routines.run.state.failed",
} as const satisfies Record<
  NonNullable<PersonRoutine["last_run"]>["state"],
  MessageKey
>;

const WRITES: ScreenWriteRules = {
  refusal: (t, error: ApiError, role) =>
    error.code === "REVISION_CONFLICT"
      ? t("assistant.routines.changed")
      : error.code === "FORBIDDEN"
        ? t(errorKey(error.code))
        : routineRefusal(t, error, role),
  reread: (client) => [personRoutinesQuery(client).queryKey],
  after: "settled",
};

type Change = {
  readonly routine: PersonRoutine;
  readonly to: "start" | "pause" | "delete";
};

const DONE = {
  start: "assistant.routines.started",
  pause: "assistant.routines.paused",
  delete: "assistant.routines.deleted",
} as const satisfies Record<Change["to"], MessageKey>;

/** The person's own routines with their assistant, which the talk makes and changes. */
export function DmRoutines(): ReactNode {
  const { t } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const read = useQuery(personRoutinesQuery(client));
  const top = useRef<HTMLParagraphElement>(null);
  const [deleting, setDeleting] = useState<PersonRoutine | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const change = useScreenWrite(
    async (api, { routine: { id, revision }, to }: Change) => {
      const params = { path: { id } };
      if (to === "start")
        await unwrap(
          api.POST("/v1/assistant/routines/{id}/start", {
            params,
            body: { revision },
          }),
        );
      else if (to === "pause")
        await unwrap(
          api.POST("/v1/assistant/routines/{id}/pause", {
            params,
            headers: resendHeaders(),
          }),
        );
      else await unwrap(api.DELETE("/v1/assistant/routines/{id}", { params }));
    },
    WRITES,
    {
      onDone: (_answer, { to }) => {
        setDeleting(null);
        notify(t(DONE[to]));
      },
      onRefused: (text) => {
        setDeleting(null);
        setRefused(text);
      },
    },
  );
  const send = (next: Change) => {
    setRefused(null);
    change.mutate(next);
  };
  const routines = read.data?.routines;
  if (routines === undefined)
    return read.isPending ? (
      <Skeleton lines={4} label={t("assistant.routines.loading")} />
    ) : (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  const drafts = routines.filter(({ state }) => state === "draft");
  const rest = routines.filter(({ state }) => state !== "draft");
  const nameOf = (id: string | null) =>
    routines.find((routine) => routine.id === id)?.name;
  const parts = {
    busy: change.isPending,
    onStart: (routine: PersonRoutine) => send({ routine, to: "start" }),
    onPause: (routine: PersonRoutine) => send({ routine, to: "pause" }),
    onDelete: setDeleting,
  };
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("assistant.routines.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <Text as="p" variant="sub" ref={top} tabIndex={-1} className="m-0">
        {t("assistant.routines.note")}
      </Text>
      {routines.length === 0 ? (
        <EmptyState
          size="sm"
          framed
          title={t("assistant.routines.none")}
          description={t("assistant.routines.noneHow")}
        />
      ) : null}
      {drafts.length > 0 ? (
        <Group
          title={t("assistant.routines.drafts")}
          hint={t("assistant.routines.draftsHow")}
        >
          <div className="flex min-w-0 flex-col gap-3">
            {drafts.map((routine) => (
              <Draft
                key={routine.id}
                routine={routine}
                replaced={nameOf(routine.replaces_id)}
                {...parts}
              />
            ))}
          </div>
        </Group>
      ) : null}
      {rest.length > 0 ? (
        <Group title={t("assistant.routines.mine")}>
          <RowList variant="joined">
            {rest.map((routine) => (
              <Row key={routine.id} routine={routine} {...parts} />
            ))}
          </RowList>
        </Group>
      ) : null}
      <RefusalNote>{refused}</RefusalNote>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t("agent.routines.deleteTitle", { name: deleting?.name ?? "" })}
        consequence={t("assistant.routines.deleteWhy")}
        confirmLabel={t("agent.routines.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={change.isPending}
        onConfirm={() => {
          if (deleting) send({ routine: deleting, to: "delete" });
        }}
        fallbackFocus={() => top.current}
      />
    </div>
  );
}

function Group({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Heading level={2} id={id} className="text-control">
          {title}
        </Heading>
        {hint ? <Text variant="sub">{hint}</Text> : null}
      </div>
      {children}
    </section>
  );
}

interface RoutineParts {
  readonly routine: PersonRoutine;
  readonly busy: boolean;
  readonly onStart: (routine: PersonRoutine) => void;
  readonly onPause: (routine: PersonRoutine) => void;
  readonly onDelete: (routine: PersonRoutine) => void;
}

/** Every word a run is asked, marks that show nothing included. */
function Instructions({ text }: { readonly text: string }) {
  return (
    <Text
      as="p"
      dir="auto"
      data-slot="routine-instructions"
      className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      <VisibleText text={text} />
    </Text>
  );
}

function When({ routine }: { readonly routine: PersonRoutine }) {
  const { t, locale } = useI18n();
  return (
    <Text as="span" variant="sub" className="wrap-anywhere">
      {scheduleText(t, locale, routine.schedule, routine.time_zone)}
      {routine.state === "on" && routine.next_run_at !== null ? (
        <>
          {" · "}
          <time dateTime={routine.next_run_at}>
            {t("assistant.routines.next", {
              time: formatTableDateTime(routine.next_run_at, locale, {
                now: Date.now(),
                inSentence: true,
              }),
            })}
          </time>
        </>
      ) : null}
    </Text>
  );
}

function Delete({ routine, busy, onDelete }: RoutineParts) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={t("assistant.routines.deleteNamed", { name: routine.name })}
      disabled={busy}
      onClick={() => onDelete(routine)}
    >
      {t("agent.routines.delete")}
    </Button>
  );
}

function Draft({
  replaced,
  ...parts
}: RoutineParts & { readonly replaced: string | undefined }) {
  const { t } = useI18n();
  const { routine, busy, onStart } = parts;
  return (
    <Card
      variant="framed"
      data-slot="routine-draft"
      className="w-full gap-3 px-4 py-4"
    >
      <span className="flex min-w-0 flex-col gap-1">
        <Text as="span" weight="medium" dir="auto" className="wrap-anywhere">
          {routine.name}
        </Text>
        <When routine={routine} />
      </span>
      <Instructions text={routine.instructions} />
      {replaced === undefined ? null : (
        <Text variant="sub" className="wrap-anywhere">
          {t("assistant.routines.replaces", { name: replaced })}
        </Text>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          aria-label={t("assistant.routines.startNamed", {
            name: routine.name,
          })}
          disabled={busy}
          onClick={() => onStart(routine)}
        >
          {t("assistant.routines.start")}
        </Button>
        <Delete {...parts} />
      </div>
    </Card>
  );
}

function Row(parts: RoutineParts) {
  const { t } = useI18n();
  const { routine, busy, onStart, onPause } = parts;
  const { name, state } = routine;
  return (
    <RowListItem className="items-start">
      <span className="flex min-w-0 grow basis-60 flex-col gap-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <Text as="span" weight="medium" dir="auto" className="wrap-anywhere">
            {name}
          </Text>
          <StatusText status={state === "on" ? "done" : "idle"}>
            {t(
              state === "on"
                ? "agent.routines.state.on"
                : state === "paused"
                  ? "assistant.routines.stopped"
                  : "agent.routines.state.ended",
            )}
          </StatusText>
        </span>
        <When routine={routine} />
        {state === "paused" && routine.paused_reason !== null ? (
          <Text variant="sub">{t(PAUSED_WHY[routine.paused_reason])}</Text>
        ) : null}
        <LastRun run={routine.last_run} />
        {/* Started again only with every word in sight. */}
        {state === "paused" ? (
          <Instructions text={routine.instructions} />
        ) : (
          <details>
            <summary className="w-fit cursor-pointer text-control text-muted-foreground hover:text-foreground">
              {t("assistant.routines.read")}
            </summary>
            <div className="pt-1">
              <Instructions text={routine.instructions} />
            </div>
          </details>
        )}
      </span>
      <span className="flex flex-none items-center gap-2">
        {state === "on" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("assistant.routines.pauseNamed", { name })}
            disabled={busy}
            onClick={() => onPause(routine)}
          >
            {t("assistant.routines.pause")}
          </Button>
        ) : state === "paused" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("assistant.routines.restartNamed", { name })}
            disabled={busy}
            onClick={() => onStart(routine)}
          >
            {t("assistant.routines.restart")}
          </Button>
        ) : null}
        <Delete {...parts} />
      </span>
    </RowListItem>
  );
}

function LastRun({ run }: { readonly run: PersonRoutine["last_run"] }) {
  const { t, locale } = useI18n();
  const formatTime = useTimeFormat();
  if (run === null) return null;
  const words = t("assistant.routines.last", {
    time: formatTime(run.scheduled_at, locale, undefined, { tableForm: true }),
    result:
      run.reason === null
        ? t(
            run.answer_not_saved === true
              ? "agent.routines.run.answerNotSaved"
              : RUN_STATE[run.state],
          )
        : t(RUN_REASON[run.reason], { count: run.missed_count }),
  });
  return (
    <Text variant="sub">
      {run.session_id === null ? (
        words
      ) : (
        <Link asChild>
          <RouterLink to="/sessions/$id" params={{ id: run.session_id }}>
            {words}
          </RouterLink>
        </Link>
      )}
    </Text>
  );
}
