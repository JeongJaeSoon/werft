import { Link as RouterLink } from "@tanstack/react-router";
import type { MemoryChange } from "@werft-ai/contracts";
import {
  Avatar,
  Button,
  cn,
  Link,
  personInitials,
  RelativeTime,
  Text,
} from "@werft-ai/ui";
import {
  Check,
  CircleCheck,
  CircleMinus,
  type LucideIcon,
  MessageSquare,
  Pencil,
} from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import type { OpenedChange } from "./memory-change.tsx";
import type { Folder, MemoryFile, MemoryText } from "./memory-files-data.ts";
import {
  folderText,
  hearersOf,
  isAtRest,
  isChannelFolder,
  READ_IN,
} from "./memory-folder-words.ts";
import { shownPath } from "./memory-text.ts";

/** Faces that fit two lines of the column. */
const FACES = 11;
const CHANGES = 3;

export function MemoryAside({
  file,
  folders,
  teamId,
  changes,
  onOpen,
  ref,
}: {
  readonly file: MemoryFile;
  readonly folders: readonly Folder[];
  readonly teamId: string | null;
  readonly ref?: Ref<HTMLElement>;
} & Parameters<typeof MemoryChanges>[0]) {
  const { t } = useI18n();
  const { folder } = file;
  return (
    <aside
      ref={ref}
      aria-label={t("agent.memory.files.about")}
      className="grid min-w-0 scroll-mt-20 content-start gap-6 border-t pt-6 md:col-start-2 lg:grid-cols-2 talk-beside:col-start-3 talk-beside:grid-cols-1 talk-beside:border-t-0 talk-beside:pt-0"
    >
      <Part title={t("agent.memory.files.hearers")}>
        {folder === null ? (
          <>
            <Line Icon={CircleMinus}>
              {t("agent.memory.files.hearersNone")}
            </Line>
            <Text variant="meta">{t("agent.memory.files.unplacedSeenBy")}</Text>
          </>
        ) : (
          <Hearers folder={folder} folders={folders} teamId={teamId} />
        )}
      </Part>
      {folder === null ? null : (
        <Part title={t("agent.memory.files.readWhere")}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {READ_IN.map(([kind, reads]) => {
              const read =
                !isAtRest(folder, teamId) &&
                (reads as readonly string[]).includes(folder.kind);
              return (
                <li key={kind}>
                  <Line
                    Icon={read ? CircleCheck : CircleMinus}
                    on={read}
                    end={
                      read && isChannelFolder(folder)
                        ? t("agent.memory.files.where.onlyChannel")
                        : undefined
                    }
                    said={t(
                      read
                        ? "agent.memory.files.where.yes"
                        : "agent.memory.files.where.no",
                    )}
                  >
                    {t(`agent.memory.files.where.${kind}`)}
                  </Line>
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      <MemoryChanges changes={changes} folders={folders} onOpen={onOpen} />
    </aside>
  );
}

/** What became of the file, the latest first; nothing while there is none. */
export function MemoryChanges({
  changes,
  folders,
  onOpen,
}: {
  /** Null until they are read, and for a file with no folder. */
  readonly changes: MemoryText["changes"];
  readonly folders: readonly Folder[];
  /** Shows what a change made of the text. */
  readonly onOpen: (change: OpenedChange) => void;
}) {
  const { t } = useI18n();
  return changes === null || changes.length === 0 ? null : (
    <Part title={t("agent.memory.files.changes")}>
      <Changes changes={changes} folders={folders} onOpen={onOpen} />
    </Part>
  );
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3 talk-beside:not-first:border-t talk-beside:not-first:pt-6">
      <h3 className="m-0 font-medium text-control leading-5">{title}</h3>
      {children}
    </section>
  );
}

function Line({
  Icon,
  on = false,
  end,
  said,
  children,
}: {
  readonly Icon: LucideIcon;
  readonly on?: boolean;
  readonly end?: string | undefined;
  /** What the mark says, for a reader that does not see it. */
  readonly said?: string;
  readonly children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-start gap-2 text-control leading-5">
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          on ? "text-(color:--werft-tone-success-fg)" : "text-muted-foreground",
        )}
        strokeWidth={1.5}
      />
      <span className={cn("min-w-0 flex-1", !on && "text-muted-foreground")}>
        {children}
        {said && end === undefined ? (
          <span className="sr-only">, {said}</span>
        ) : null}
      </span>
      {end === undefined ? null : (
        <Text
          as="span"
          variant="meta"
          className={cn(
            "shrink-0",
            on && "text-(color:--werft-tone-success-fg)",
          )}
        >
          {end}
        </Text>
      )}
    </span>
  );
}

function Hearers({
  folder,
  folders,
  teamId,
}: {
  readonly folder: Folder;
  readonly folders: readonly Folder[];
  readonly teamId: string | null;
}) {
  const { t, locale } = useI18n();
  const { yes, no } = hearersOf(t, folder, folders, teamId);
  const people = folder.people.map(({ id, name, photo_url }) => ({
    id,
    name: name || t("teamChange.unnamedPerson"),
    photo: photo_url,
  }));
  const names = people
    .map(({ name }) => name)
    .join(locale === "ja" ? "、" : ", ");
  const total = folder.people_count ?? people.length;
  const faces = people.slice(0, FACES);
  return (
    <>
      {people.length === 0 || folder.kind === "everyone" ? null : (
        <div className="flex min-w-0 flex-col gap-2">
          <div aria-hidden="true" className="flex flex-wrap gap-1">
            {faces.map(({ id, name, photo }) => (
              <Avatar
                key={id}
                initials={personInitials(name)}
                photo={photo ?? undefined}
              />
            ))}
            {total > faces.length ? (
              <Avatar initials={`+${total - faces.length}`} />
            ) : null}
          </div>
          <Text variant="meta" className="wrap-anywhere">
            {total > people.length
              ? t("agent.memory.files.hearersMore", {
                  names,
                  count: total - people.length,
                })
              : names}
          </Text>
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {yes.map((who) => (
          <li key={who}>
            <Line Icon={Check} on>
              {who}
            </Line>
          </li>
        ))}
        {no.map((who) => (
          <li key={who}>
            <Line Icon={CircleMinus}>{who}</Line>
          </li>
        ))}
      </ul>
    </>
  );
}

function Changes({
  changes,
  folders,
  onOpen,
}: {
  readonly changes: readonly MemoryChange[];
  readonly folders: readonly Folder[];
  readonly onOpen: (change: OpenedChange) => void;
}) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const first = changes.at(-1);
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {(all ? changes : changes.slice(0, CHANGES)).map((change) => (
          <li
            key={`${change.at}/${change.change}/${change.revision}`}
            className="flex min-w-0 items-start gap-3"
          >
            <span
              aria-hidden="true"
              className="grid size-6 shrink-0 place-items-center rounded-full border text-muted-foreground"
            >
              {change.change === "written" ? (
                <MessageSquare className="size-3" strokeWidth={1.5} />
              ) : (
                <Pencil className="size-3" strokeWidth={1.5} />
              )}
            </span>
            <span className="flex min-w-0 flex-col text-control leading-5">
              <ChangeLine
                change={change}
                text={changeText(t, change, change === first, folders)}
                onOpen={onOpen}
              />
              <Text as="span" variant="meta" className="wrap-anywhere">
                <RelativeTime value={change.at} locale={locale} />
                {change.session === null ? null : (
                  <>
                    {" · "}
                    <Link asChild>
                      <RouterLink
                        to="/sessions/$id"
                        params={{ id: change.session.id }}
                      >
                        {t("agent.memory.files.changes.session", {
                          title: change.session.title
                            ? shownPath(change.session.title)
                            : t("agent.memory.files.changes.untitled"),
                        })}
                      </RouterLink>
                    </Link>
                  </>
                )}
              </Text>
            </span>
          </li>
        ))}
      </ol>
      {changes.length > CHANGES ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="w-fit px-0"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all
            ? t("agent.memory.files.changes.fewer")
            : t("agent.memory.files.changes.all", { count: changes.length })}
        </Button>
      ) : null}
    </>
  );
}

/** What was done; where its text can be read, a button that shows it. */
function ChangeLine({
  change: { revision, at, readable },
  text,
  onOpen,
}: {
  readonly change: MemoryChange;
  readonly text: string;
  readonly onOpen: (change: OpenedChange) => void;
}) {
  return readable && revision !== null ? (
    <Button
      type="button"
      variant="link"
      className="h-auto min-h-0 w-fit justify-start whitespace-normal px-0 text-left font-normal leading-5 wrap-anywhere"
      aria-haspopup="dialog"
      onClick={() => onOpen({ revision, at, text })}
    >
      {text}
    </Button>
  ) : (
    <span className="wrap-anywhere">{text}</span>
  );
}

function changeText(
  t: Translate,
  { change, by, parts, folder }: MemoryChange,
  first: boolean,
  folders: readonly Folder[],
): string {
  const name = by?.name || t("teamChange.unnamedPerson");
  switch (change) {
    case "written":
      return t(
        first
          ? "agent.memory.files.changes.first"
          : "agent.memory.files.changes.written",
      );
    case "lines_deleted":
      return t("agent.memory.files.changes.lines_deleted", {
        name,
        count: parts ?? 1,
      });
    case "moved":
      return folder === null
        ? t("agent.memory.files.changes.movedElsewhere", { name })
        : t("agent.memory.files.changes.moved", {
            name,
            folder: folderText(t, folder, folders),
          });
    default:
      return t(`agent.memory.files.changes.${change}`, { name });
  }
}
