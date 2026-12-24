import {
  CHECK_ON_GITHUB,
  type SessionDetail,
  type UnconfirmedWork,
} from "@werft-ai/contracts";
import { Button, Link, Text } from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { useId } from "react";
import {
  type SessionActionProps,
  SessionControls,
} from "./session-actions.tsx";
import { useBlockText } from "./text.ts";

/**
 * Whether a message would start the session over now: from `stopped` the
 * start_fresh decision opens the new context first, which only who controls
 * the session makes.
 */
export function startsOver(session: SessionDetail): boolean {
  const decided = session.admission_state === "stopped";
  return (
    session.stopped_before_answer != null &&
    !(decided && session.controllable === false) &&
    session.available_actions?.includes(decided ? "start_fresh" : "message") ===
      true
  );
}

/**
 * Why a session stopped before its first answer, and the two ways on: its
 * request put in the composer to be sent again, or the session ended.
 */
export function StoppedBeforeAnswer({
  session,
  stopped,
  filled,
  onStart,
  unavailable,
  refusal,
}: SessionActionProps & {
  readonly session: SessionDetail;
  readonly stopped: NonNullable<SessionDetail["stopped_before_answer"]>;
  /** The request is in the composer; nothing has started. */
  readonly filled: boolean;
  readonly onStart: () => void;
}) {
  const { t, locale } = useBlockText();
  const titleId = useId();
  const reader = unavailable?.send !== undefined;
  const offered = !reader && startsOver(session);
  const { reason, outside_unknown } = stopped;
  const lines = filled
    ? [
        ...(outside_unknown ? [t("session.stopped.filled.outside")] : []),
        t("session.stopped.filled"),
      ]
    : [
        ...(reason === "interrupted"
          ? []
          : [t(`session.stopped.reason.${reason}`)]),
        ...(outside_unknown ? [t("session.stopped.outside")] : []),
        ...(reader
          ? [t("session.stopped.reader")]
          : offered
            ? [t("session.stopped.how")]
            : []),
      ];
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-stopped"
      className="mt-4 flex max-w-[90%] flex-col gap-3 rounded-card border bg-card px-4 py-4 max-md:max-w-full"
    >
      <h2 id={titleId} className="m-0 font-medium text-control">
        {t("session.stopped.title")}
      </h2>
      <output className="text-control">
        {lines.join(locale === "ja" ? "" : " ")}
      </output>
      {reader ? null : (
        <SessionControls
          session={session}
          unavailable={unavailable}
          refusal={refusal}
          lead={
            offered && !filled ? (
              <Button type="button" size="sm" onClick={onStart}>
                {t("session.stopped.start")}
              </Button>
            ) : null
          }
        />
      )}
    </section>
  );
}

/** In the composer's place once a session is closed. */
export function ClosedComposer({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t } = useBlockText();
  return (
    <Text
      variant="meta"
      data-slot="session-closed"
      className="rounded-card border border-input bg-surface-sunken px-3 py-3"
    >
      {t(
        session.admin_termination
          ? "session.composer.adminStopped"
          : "session.composer.closed",
      )}
    </Text>
  );
}

/** What a closed session was doing outside that nobody could confirm. */
export function UnconfirmedWorkLine({
  work,
}: {
  readonly work: UnconfirmedWork;
}) {
  const { t, locale } = useBlockText();
  const named =
    work.kind === "other"
      ? null
      : work.kind === "tool"
        ? t("session.unconfirmed.tool", work)
        : t(`session.unconfirmed.${work.kind}`, {
            repo: work.repository,
            branch: work.branch,
          });
  return (
    <Text
      variant="meta"
      data-slot="session-unconfirmed"
      className="text-center [overflow-wrap:anywhere]"
    >
      {named === null
        ? t("session.unconfirmed.unnamed")
        : t("session.unconfirmed", { work: named })}
      {"url" in work && work.url !== null ? (
        <>
          {" "}
          <Link href={work.url} target="_blank" rel="noreferrer">
            {CHECK_ON_GITHUB[locale]}
            <ExternalLink aria-hidden="true" className="ms-1 inline size-3" />
          </Link>
        </>
      ) : null}
    </Text>
  );
}
