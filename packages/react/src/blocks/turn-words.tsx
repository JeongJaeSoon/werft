import {
  type FilesWithheld,
  MESSAGE_FILES_MAX,
  TURN_FILE_MAX_BYTES,
  type TurnSummary,
} from "@werft-ai/contracts";
import { KeyValueList } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { type BlockText, useBlockText } from "./text.ts";

type Brief = NonNullable<TurnSummary["brief"]>;

/** No person wrote any of the instruction: its agent proposed the work. */
export const isProposed = (turn: TurnSummary): boolean =>
  turn.person_message === null && turn.brief !== undefined;

/**
 * What stands for the turn where its instruction is one text: a person's own
 * words, or its goal when they wrote none. An older server tells no part
 * apart, so its whole message is shown.
 */
export const instructionOf = (turn: TurnSummary, t: BlockText): string =>
  namesTold(
    turn.person_message ??
      (isProposed(turn) ? turn.brief?.goal : undefined) ??
      turn.message,
    t,
  );

/** The text, with words for each Slack name the server did not tell. */
const namesTold = (text: string, t: BlockText): string =>
  text.replace(/<([@#])[A-Z][A-Z0-9]+>/g, (_, sign: string) =>
    t(
      sign === "#" ? "session.slack.channelUntold" : "session.slack.nameUntold",
    ),
  );

/** The goal the agent made of a request, and when it is done. */
export function BriefText({ brief }: { readonly brief: Brief }) {
  const { t } = useBlockText();
  const words = (text: string) => (
    <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {namesTold(text, t)}
    </span>
  );
  return (
    <KeyValueList
      variant="grid"
      data-slot="session-brief"
      className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
      items={[
        { label: t("session.brief.goal"), value: words(brief.goal) },
        ...(brief.done_when === null
          ? []
          : [
              {
                label: t("session.brief.doneWhen"),
                value: words(brief.done_when),
              },
            ]),
      ]}
    />
  );
}

/** That some files of a message or its answer are given to nobody, and why. */
export function WithheldFiles({ why }: { readonly why: FilesWithheld }) {
  const { t } = useBlockText();
  return (
    <p
      data-slot="session-withheld-files"
      className="min-w-0 text-caption text-muted-foreground"
    >
      {t(
        why === "source_emptied"
          ? "session.withheldFiles.sourceEmptied"
          : "session.withheldFiles",
      )}
    </p>
  );
}

/** The files of the turn's message its agent could not read, and that some are not shown. */
export function UnreadFiles({ turn }: { readonly turn: TurnSummary }) {
  // The words of a turn whose own message was deleted say so already.
  const withheld = turn.source_deleted_at ? undefined : turn.files_withheld;
  const unread = turn.unread_files;
  if (withheld === undefined && unread === undefined) return null;
  return (
    <>
      {withheld === undefined ? null : <WithheldFiles why={withheld} />}
      {unread === undefined ? null : <Unread files={unread} />}
    </>
  );
}

function Unread({
  files,
}: {
  readonly files: NonNullable<TurnSummary["unread_files"]>;
}) {
  const { t } = useBlockText();
  return (
    <FileReasons
      slot="session-unread-files"
      title={t("session.unreadFiles.title")}
      files={files.map(({ name, reason }) => [
        name ?? t("session.unreadFiles.unnamed"),
        t(`session.unreadFile.${reason}`, {
          max: TURN_FILE_MAX_BYTES / (1024 * 1024),
          count: MESSAGE_FILES_MAX,
        }),
      ])}
    />
  );
}

/** The files the agent picked to go under its answer that are not in Slack. */
export function UnsentFiles({
  files,
}: {
  readonly files: NonNullable<TurnSummary["unsent_files"]>;
}) {
  const { t } = useBlockText();
  return (
    <FileReasons
      slot="session-unsent-files"
      title={t("session.unsentFiles.title")}
      files={files.map(({ path, reason, unchecked_why: why }) => [
        path,
        t(
          reason === "unchecked" && why !== undefined
            ? `session.unsentFile.unchecked.${why}`
            : `session.unsentFile.${reason}`,
        ),
      ])}
    />
  );
}

/** Files, each by its name and why it is here. */
function FileReasons({
  slot,
  title,
  files,
}: {
  readonly slot: string;
  readonly title: string;
  readonly files: readonly (readonly [name: string, why: string])[];
}) {
  return (
    <div
      data-slot={slot}
      className="min-w-0 text-caption text-muted-foreground [overflow-wrap:anywhere]"
    >
      <p className="font-medium text-foreground">{title}</p>
      <ul>
        {files.map(([name, why], index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two files may share a name and a reason, and the list is only read.
          <li key={index}>
            {name} · {why}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The goals of the session's turns in the details tab, folded. */
export function SessionBriefs({
  turns,
}: {
  readonly turns: readonly TurnSummary[] | undefined;
}) {
  const { t } = useBlockText();
  const briefs = (turns ?? []).flatMap(({ turn_id, brief }) =>
    brief === undefined ? [] : [{ turn_id, brief }],
  );
  if (briefs.length === 0) return null;
  return (
    <details data-slot="session-briefs" className="group/briefs min-w-0">
      <summary className="flex w-fit cursor-pointer max-lg:min-h-11 list-none items-center gap-1 rounded-control font-medium text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-4 text-muted-foreground transition-transform group-open/briefs:rotate-90 motion-reduce:transition-none"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        {t("session.brief.title")}
      </summary>
      <div className="mt-3 flex min-w-0 flex-col gap-4">
        {briefs.map(({ turn_id, brief }) => (
          <BriefText key={turn_id} brief={brief} />
        ))}
      </div>
    </details>
  );
}
