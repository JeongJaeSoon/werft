import {
  type SlackNoticeName,
  slackEveryoneSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  type SurfaceOutboxBody,
  type SurfaceOutboxKind,
  type SurfaceOutboxRow,
} from "./surface-outbox-store.ts";

export type SurfaceOutboxFrom = "agent" | "werft" | "person";

/** One thing Werft says of a turn under its answer. */
export type SurfaceOutboxFact = {
  /** Its sign is this notice's; null for a fact no notice is, without one. */
  tells: SlackNoticeName | null;
  /** Empty where only the members are told. */
  text: string;
  /** In place of `text`, as `SurfaceOutboxBody.for_members`. */
  for_members?: string;
};

/** Whose name and face a row goes out under. */
export function surfaceOutboxFrom(row: {
  kind: SurfaceOutboxKind;
  body: Pick<SurfaceOutboxBody, "look" | "from">;
}): SurfaceOutboxFrom {
  if (row.body.from !== undefined) return row.body.from;
  if (row.body.look === "notice") return "werft";
  const kind = SURFACE_OUTBOX_KIND_TABLE[row.kind];
  return kind.look === "answer" ? kind.from : "werft";
}

/** The kinds that are Werft's unless a row of theirs says otherwise. */
export type SurfaceOutboxWerftKind = {
  [K in SurfaceOutboxKind]: (typeof SURFACE_OUTBOX_KIND_TABLE)[K] extends
    | { look: "notice" }
    | { from: "werft" }
    ? K
    : never;
}[SurfaceOutboxKind];

/** The body of a line Werft itself says, shown as a notice whatever its kind. */
export function asWerftNotice<
  B extends SurfaceOutboxBody & { tells: SlackNoticeName },
>(body: B): B & { look: "notice" } {
  return { ...body, look: "notice" };
}

/**
 * What a new row may say: one of Werft's names the notice it is, and so who
 * sees it and how it looks (`SLACK_NOTICE_KINDS`); one of the agent's or a
 * person's names none.
 */
export type SurfaceOutboxSaid =
  | {
      kind: SurfaceOutboxKind;
      body: SurfaceOutboxBody & { tells: SlackNoticeName; look: "notice" };
    }
  | {
      kind: SurfaceOutboxWerftKind;
      body: SurfaceOutboxBody &
        (
          | { tells: SlackNoticeName; from?: undefined }
          | { from: "agent"; tells?: undefined }
        );
    }
  | {
      kind: Exclude<SurfaceOutboxKind, SurfaceOutboxWerftKind>;
      body: SurfaceOutboxBody & { tells?: undefined; look?: undefined };
    };

/** The `kind` and `body` of a row written past `enqueue`, held to the same. */
export const surfaceOutboxSaid = <S extends SurfaceOutboxSaid>(said: S): S =>
  said;

/**
 * The thread's own line beside one a person alone reads: that something was
 * not done, never the rest. Null where the notice leaves the thread out, and
 * where no one else is: a direct message, or no thread.
 */
export function surfaceEveryoneRow(
  row: Omit<SurfaceOutboxRow, "kind" | "body" | "surfaceUserId"> & {
    body: Pick<SurfaceOutboxBody, "under_stop"> & {
      tells: SlackNoticeName;
      locale: UserLocale;
    };
  },
): SurfaceOutboxEntry | null {
  const { tells, locale, under_stop } = row.body;
  const said = slackEveryoneSaid(locale, tells);
  if (said === null || row.channelId.startsWith("D") || row.threadTs === "") {
    return null;
  }
  return {
    ...row,
    kind: "failure_notice",
    surfaceUserId: null,
    body: {
      ...said,
      locale,
      ...(under_stop === undefined ? {} : { under_stop }),
    },
    dedupeKey: `everyone:${row.dedupeKey}`,
  };
}

/** How long a question one person alone sees stands before it goes by DM too. */
export const SURFACE_ASK_DM_AFTER_MS = 5 * 60_000;

/** The key of the DM of the question keyed `dedupeKey`. */
export const surfaceDmKey = (dedupeKey: string) => `dm:${dedupeKey}`;

/**
 * A question only its person can answer, by direct message: what is shown to
 * one person alone is gone once Slack is opened again. After a while, or at
 * once when it could not be shown; an answer before then closes the row.
 */
export function surfaceDmRow<
  R extends Omit<SurfaceOutboxRow, "kind" | "body"> & {
    kind: "notice";
    body: SurfaceOutboxBody & { tells: SlackNoticeName; from?: undefined };
  },
>(row: R, shown: boolean) {
  return {
    ...row,
    body: { ...row.body, by_dm: true as const },
    dedupeKey: surfaceDmKey(row.dedupeKey),
    ...(shown ? { dueInMs: SURFACE_ASK_DM_AFTER_MS } : {}),
  };
}

/** A row to write; one given up on goes nowhere, so it says nothing. */
export type SurfaceOutboxEntry =
  | (Omit<SurfaceOutboxRow, "kind" | "body"> & SurfaceOutboxSaid)
  | (SurfaceOutboxRow & { givenUp: true });
