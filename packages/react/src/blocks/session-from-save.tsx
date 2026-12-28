import {
  CHECK_ON_GITHUB,
  continuedFromSaveOf,
  type SessionDetail,
  saveBlockOf,
  type UnconfirmedWork,
} from "@werft-ai/contracts";
import {
  formatClockTime,
  formatTableDateTime,
  Link,
  Text,
  type TimestampLocale,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { SessionEventFrame } from "../sessions.ts";
import { cutTurnNotes } from "./session-steps.ts";
import { useBlockText } from "./text.ts";

/** The clock alone for a time of today, else with its date. */
export function dayClock(iso: string, locale: TimestampLocale): string {
  const sameDay =
    formatTableDateTime(iso, locale, { dateAlone: true }) ===
    formatTableDateTime(new Date(), locale, { dateAlone: true });
  return formatClockTime(iso, locale, !sameDay);
}

/** What was cut off with nobody to say how it ended. */
function CutOffWork({ work }: { readonly work: UnconfirmedWork }) {
  const { t, locale } = useBlockText();
  if (work.kind !== "push") {
    return work.kind === "tool"
      ? t("session.fromSave.tool", { server: work.server, tool: work.tool })
      : t("session.fromSave.other");
  }
  const [before, after] = t("session.fromSave.push").split("{branch}");
  return (
    <>
      {before}
      <code className="font-mono">{work.branch}</code>
      {after}
      {work.url === null ? null : (
        <>
          {" "}
          <Link href={work.url} target="_blank" rel="noreferrer">
            {CHECK_ON_GITHUB[locale]}
            <ExternalLink aria-hidden="true" className="ms-1 inline size-3" />
          </Link>
        </>
      )}
    </>
  );
}

/**
 * Over the composer of a session cut off after its last save: where the next
 * turn goes on from, and, while it waits for a person's message, what nobody
 * could confirm. `reader` may not write the message, and in a session
 * `handedOver` by another agent no person may.
 */
export function FromSaveNote({
  from,
  reader,
  handedOver,
}: {
  readonly from: NonNullable<SessionDetail["continues_from_save"]>;
  readonly reader: boolean;
  readonly handedOver: boolean;
}) {
  const { t, locale } = useBlockText();
  const savedAt = dayClock(from.saved_at, locale);
  return (
    <Text
      as="div"
      variant="meta"
      role="status"
      data-slot="session-from-save"
      className="px-1 pb-3 [overflow-wrap:anywhere]"
    >
      {from.waits
        ? from.unconfirmed_work.map((work) => (
            <p key={JSON.stringify(work)} className="m-0">
              <CutOffWork work={work} />
            </p>
          ))
        : null}
      {handedOver ? null : (
        <p className="m-0">
          {t(
            !from.waits
              ? "session.fromSave.goesOn"
              : reader
                ? "session.fromSave.waits.reader"
                : "session.fromSave.waits",
            { savedAt },
          )}
        </p>
      )}
    </Text>
  );
}

/**
 * A running session whose workspace the worker could not checkpoint keeps
 * its worker until a checkpoint lands (the Slack thread is told once). While
 * a message waits for that, the agent takes no word on what to do about it:
 * `WaitsForSaveNote` says so instead.
 */
export function CheckpointHeld({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t } = useBlockText();
  const {
    checkpoint_pending_reason: reason,
    checkpoint_pending_cause: cause,
    next_turn_waits_for_save: waited,
  } = session.durability;
  const block =
    session.admission_state === "active" && waited !== true
      ? saveBlockOf(reason, cause ?? null)
      : null;
  if (block === null) return null;
  const { kind, path } = block;
  const [named, unnamed] = kind.startsWith("submodule_")
    ? ([
        "session.saveBlock.it.submodule",
        "session.saveBlock.it.submodule.unnamed",
      ] as const)
    : kind === "nested_repository"
      ? ([
          "session.saveBlock.it.repository",
          "session.saveBlock.it.repository.unnamed",
        ] as const)
      : ([
          "session.saveBlock.it.file",
          "session.saveBlock.it.file.unnamed",
        ] as const);
  return (
    <output
      data-slot="session-checkpoint-held"
      className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body"
    >
      {kind === "too_large"
        ? t("session.checkpointHeld.tooLarge")
        : `${t("session.checkpointHeld.failed")} ${t(
            `session.saveBlock.${kind}`,
            { it: path === null ? t(unnamed) : t(named, { name: path }) },
          )}`}
    </output>
  );
}

/**
 * Over the composer while a message waits until the work before it is saved.
 * `restarts`: the viewer has the button that starts over without waiting.
 */
export function WaitsForSaveNote({ restarts }: { readonly restarts: boolean }) {
  const { t, locale } = useBlockText();
  return (
    <Text
      as="div"
      variant="meta"
      role="status"
      data-slot="session-waits-for-save"
      className="px-1 pb-3 [overflow-wrap:anywhere]"
    >
      {[
        t("session.waitsForSave"),
        ...(restarts
          ? [
              t("session.waitsForSave.restart", {
                restart: t("session.control.restart"),
              }),
            ]
          : []),
      ].join(locale === "ja" ? "" : " ")}
    </Text>
  );
}

/** The button that goes on from a cut-off turn, and what to know of it. */
export function CutTurnGoOn({
  workerGone,
  outside,
  action,
}: {
  readonly workerGone: boolean | undefined;
  readonly outside: boolean | undefined;
  readonly action: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const goesOn = Boolean(action);
  const notes = cutTurnNotes({ workerGone, outside, goesOn }, t, locale);
  return (
    <>
      {action}
      {notes ? <span className="text-muted-foreground">{notes}</span> : null}
    </>
  );
}

/** Where a session went on from its last save, over the first message after. */
export function WentOnLine({ savedAt }: { readonly savedAt: string }) {
  const { t, locale } = useBlockText();
  return (
    <p
      data-slot="session-went-on"
      className="m-0 flex items-center gap-3 text-control before:flex-1 before:border-t after:flex-1 after:border-t"
    >
      <span className="min-w-0 text-center [overflow-wrap:anywhere]">
        {t("session.event.continuedFromSave", {
          savedAt: dayClock(savedAt, locale),
        })}
      </span>
    </p>
  );
}

/** A save the session went on from, by the turn it left behind, and when. */
export interface SaveGoneOnFrom {
  readonly after: number;
  readonly savedAt: string;
  readonly at: string;
}

export function savesGoneOnFrom(
  events: readonly SessionEventFrame[],
): readonly SaveGoneOnFrom[] {
  return events
    .flatMap(({ payload, occurredAt: at }) => {
      const from =
        payload.event === "system" ? continuedFromSaveOf(payload.data) : null;
      return from === null
        ? []
        : [{ after: Number(from.afterTurnId), savedAt: from.savedAt, at }];
    })
    .sort((a, b) => a.after - b.after);
}
