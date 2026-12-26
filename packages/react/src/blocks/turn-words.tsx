import {
  MESSAGE_FILES_MAX,
  TURN_FILE_MAX_BYTES,
  type TurnSummary,
} from "@werft-ai/contracts";
import { KeyValueList } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useBlockText } from "./text.ts";

type Brief = NonNullable<TurnSummary["brief"]>;

/** No person wrote any of the instruction: its agent proposed the work. */
export const isProposed = (turn: TurnSummary): boolean =>
  turn.person_message === null && turn.brief !== undefined;

/**
 * What stands for the turn where its instruction is one text: a person's own
 * words, or its goal when they wrote none. An older server tells no part
 * apart, so its whole message is shown.
 */
export const instructionOf = (turn: TurnSummary): string =>
  turn.person_message ??
  (isProposed(turn) ? turn.brief?.goal : undefined) ??
  turn.message;

/** The goal the agent made of a request, and when it is done. */
export function BriefText({ brief }: { readonly brief: Brief }) {
  const { t } = useBlockText();
  const words = (text: string) => (
    <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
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

/** The files that came with the turn's message and its agent could not read. */
export function UnreadFiles({
  files,
}: {
  readonly files: TurnSummary["unread_files"];
}) {
  const { t } = useBlockText();
  if (files === undefined) return null;
  return (
    <div
      data-slot="session-unread-files"
      className="min-w-0 text-caption text-muted-foreground [overflow-wrap:anywhere]"
    >
      <p className="font-medium text-foreground">
        {t("session.unreadFiles.title")}
      </p>
      <ul>
        {files.map(({ name, reason }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two files may share a name and a reason, and the list is only read.
          <li key={index}>
            {name ?? t("session.unreadFiles.unnamed")} ·{" "}
            {t(`session.unreadFile.${reason}`, {
              max: TURN_FILE_MAX_BYTES / (1024 * 1024),
              count: MESSAGE_FILES_MAX,
            })}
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
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-control font-medium text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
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
