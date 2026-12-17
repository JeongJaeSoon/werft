import {
  normalizeSessionTitle,
  SESSION_FORKS_SHOWN,
  SESSION_TITLE_MAX_GRAPHEMES,
  type SessionDetail as SessionDetailData,
  type SessionFork,
  titleGraphemes,
} from "@werft-ai/contracts";
import { Button, formatTimestamp, Input, Text } from "@werft-ai/ui";
import { ChevronRight, GitBranch, Pencil } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { StatusLabel, shortSessionId } from "../components/index.ts";
import type { ModuleMessageKey } from "../messages/index.ts";
import { useWerft } from "../provider.tsx";
import { useRenameSession } from "../sessions.ts";
import { useBlockText } from "./text.ts";

type ForkLinks = Pick<SessionDetailData, "forked_from" | "forks">;

/** The session came from another or others came from it, as the viewer may see. */
export function hasForkLinks(session: ForkLinks | undefined): boolean {
  return Boolean(session?.forked_from) || (session?.forks?.length ?? 0) > 0;
}

const LINK = "text-(color:--werft-color-link) underline underline-offset-2";

/** The message with a node where its `{title}` stands. */
function around(text: string, title: ReactNode): ReactNode {
  const at = text.indexOf("{title}");
  if (at === -1) return text;
  return (
    <>
      {text.slice(0, at)}
      {title}
      {text.slice(at + "{title}".length)}
    </>
  );
}

function SessionName({
  id,
  title,
}: {
  readonly id: string;
  readonly title: string | null;
}) {
  return title ? (
    <span className="[overflow-wrap:anywhere]">{title}</span>
  ) : (
    <span className="font-mono">{shortSessionId(id)}</span>
  );
}

/** At the most the detail lists, more may have been forked than it shows. */
function forkCount(forks: readonly SessionFork[]): {
  readonly key: ModuleMessageKey;
  readonly shown: string;
} {
  return forks.length >= SESSION_FORKS_SHOWN
    ? { key: "session.fork.kidsCountAtLeast", shown: `${forks.length}+` }
    : { key: "session.fork.kidsCount", shown: String(forks.length) };
}

/**
 * The line under the title: where the session was forked from and what was
 * forked from it. More than one fork opens the details tab's list.
 */
export function SessionForkLine({
  session,
  onShowForks,
}: {
  readonly session: ForkLinks;
  readonly onShowForks: () => void;
}) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const from = session.forked_from;
  const forks = session.forks ?? [];
  if (!hasForkLinks(session)) return null;
  const parts: { readonly key: string; readonly node: ReactNode }[] = [];
  if (from) {
    parts.push({
      key: "from",
      node:
        from.session_id && from.readable
          ? around(
              t("session.fork.headFrom"),
              renderLink({
                to: "session",
                id: from.session_id,
                className: LINK,
                children: (
                  <SessionName id={from.session_id} title={from.title} />
                ),
              }),
            )
          : t("session.fork.headFromHidden"),
    });
    parts.push({
      key: "checkpoint",
      node: (
        <span className="text-muted-foreground">
          {t("session.fork.checkpoint", { revision: from.revision })}
        </span>
      ),
    });
  }
  const only = forks.length === 1 ? forks[0] : undefined;
  if (only) {
    parts.push({
      key: "fork",
      node: around(
        t("session.fork.kidsOne"),
        renderLink({
          to: "session",
          id: only.id,
          className: LINK,
          children: <SessionName id={only.id} title={only.title} />,
        }),
      ),
    });
  } else if (forks.length > 1) {
    const many = forkCount(forks);
    parts.push({
      key: "forks",
      node: (
        <Button
          variant="link"
          // The line's own size and a link's look: it opens the list.
          className="h-auto p-0 font-normal text-control underline underline-offset-2 md:text-body"
          onClick={(event) => {
            onShowForks();
            focusForks(event.currentTarget.ownerDocument);
          }}
        >
          {t(many.key, { count: forks.length })}
        </Button>
      ),
    });
  }
  return (
    <p
      data-slot="session-fork-line"
      className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-control text-foreground leading-5 md:text-body"
    >
      {/* Each dot leads the part after it, and the icon the first part's
          text, so a wrap never strands either. */}
      {parts.map((part, at) => (
        <span key={part.key} className="min-w-0">
          {at > 0 ? (
            <span className="mr-2 text-muted-foreground" aria-hidden="true">
              ·
            </span>
          ) : (
            <GitBranch
              className="mr-2 inline size-4 align-[-3px]"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}
          {part.node}
        </span>
      ))}
    </p>
  );
}

/** Names the details tab's list of forks, where the line's count lands. */
const FORK_KIDS_ID = "session-fork-kids";

/** Focus moves to the list once the tab that holds it is showing. */
function focusForks(page: Document, framesLeft = 10) {
  requestAnimationFrame(() => {
    const heading = page.getElementById(FORK_KIDS_ID);
    if (heading && !heading.closest("[hidden]")) {
      heading.focus({ preventScroll: true });
      heading.scrollIntoView?.({ block: "nearest" });
    } else if (framesLeft > 0) focusForks(page, framesLeft - 1);
  });
}

/** What stands under the session's title: its fork line and its rename. */
export function SessionUnderTitle({
  session,
  onShowForks,
}: {
  readonly session: ForkLinks &
    Pick<SessionDetailData, "id" | "title" | "renamable">;
  readonly onShowForks: () => void;
}) {
  if (!hasForkLinks(session) && session.renamable !== true) return null;
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <SessionForkLine session={session} onShowForks={onShowForks} />
      <SessionRename session={session} />
    </div>
  );
}

const ROW =
  "flex min-h-[var(--werft-row-min-height)] min-w-0 items-center gap-3 border-b py-2.5 text-control text-foreground";

/**
 * The top of the details tab: the session it was forked from and the ones
 * forked from it, a row each.
 */
export function SessionForkGroup({
  session,
}: {
  readonly session: ForkLinks &
    Pick<SessionDetailData, "private_channels_pending">;
}) {
  const { t, locale } = useBlockText();
  const { renderLink } = useWerft();
  const fromHeading = useId();
  const from = session.forked_from;
  const forks = session.forks ?? [];
  const heading = "m-0 font-medium text-body";
  return (
    <div data-slot="session-forks" className="flex min-w-0 flex-col gap-6">
      {from ? (
        <section aria-labelledby={fromHeading} className="flex flex-col gap-2">
          <h2 id={fromHeading} className={heading}>
            {t("session.fork.from")}
          </h2>
          {from.session_id && from.readable ? (
            renderLink({
              to: "session",
              id: from.session_id,
              className: `${ROW} hover:bg-hover`,
              children: (
                <>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-medium">
                      <SessionName id={from.session_id} title={from.title} />
                    </span>
                    <Text variant="meta">
                      {t("session.fork.fromCheckpoint", {
                        revision: from.revision,
                      })}
                    </Text>
                  </span>
                  <ChevronRight
                    className="size-4 shrink-0 text-subtle-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </>
              ),
            })
          ) : (
            <div className={ROW}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium text-muted-foreground">
                  {t("session.fork.hidden")}
                </span>
                <Text variant="meta">
                  {t("session.fork.fromCheckpoint", {
                    revision: from.revision,
                  })}
                </Text>
                <Text variant="meta">{t("session.fork.hiddenWhy")}</Text>
              </span>
            </div>
          )}
        </section>
      ) : null}
      {forks.length > 0 ? (
        <section aria-labelledby={FORK_KIDS_ID} className="flex flex-col gap-2">
          <h2
            id={FORK_KIDS_ID}
            tabIndex={-1}
            className={`${heading} flex items-center gap-2`}
          >
            {t("session.fork.kids")}
            <span className="font-normal text-caption text-subtle-foreground">
              {forkCount(forks).shown}
            </span>
          </h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {forks.map((fork) => (
              <li key={fork.id}>
                {renderLink({
                  to: "session",
                  id: fork.id,
                  className: `${ROW} hover:bg-hover`,
                  children: (
                    <>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium">
                          <SessionName id={fork.id} title={fork.title} />
                        </span>
                        <Text variant="meta">
                          {t("session.fork.kidMeta", {
                            time: formatTimestamp(fork.created_at, locale),
                            revision: fork.revision,
                          })}
                        </Text>
                      </span>
                      <StatusLabel
                        axis="session"
                        state={fork.status}
                        axisLabel={t("sessions.column.status")}
                        appearance="dot"
                        className="shrink-0 whitespace-nowrap"
                      />
                    </>
                  ),
                })}
              </li>
            ))}
          </ul>
          {session.private_channels_pending ? (
            <Text variant="meta">{t("session.fork.pending")}</Text>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

type TitleProblem = "form.error.required" | "form.error.tooLong";

function titleProblem(draft: string): TitleProblem | null {
  const title = normalizeSessionTitle(draft);
  if (title === "") return "form.error.required";
  return titleGraphemes(title).length > SESSION_TITLE_MAX_GRAPHEMES
    ? "form.error.tooLong"
    : null;
}

/**
 * The rename button under the title, for a viewer the server says may rename
 * the session. The title changes at once and goes back if the server
 * refuses.
 */
export function SessionRename({
  session,
}: {
  readonly session: Pick<SessionDetailData, "id" | "title" | "renamable">;
}) {
  const { t } = useBlockText();
  const rename = useRenameSession(session.id);
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<TitleProblem | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const returning = useRef(false);
  const inputId = useId();
  const problemId = useId();
  const editing = draft !== null;
  useEffect(() => {
    if (editing) {
      field.current?.focus();
      return;
    }
    if (!returning.current) return;
    returning.current = false;
    opener.current?.focus();
  }, [editing]);
  if (session.renamable !== true) return null;

  const close = () => {
    returning.current = true;
    setDraft(null);
    setProblem(null);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (draft === null) return;
    const found = titleProblem(draft);
    if (found) {
      setProblem(found);
      // Back in the field, its reason is read out with it.
      field.current?.focus();
      return;
    }
    const title = normalizeSessionTitle(draft);
    close();
    if (title !== session.title) rename.mutate({ title });
  };

  if (editing) {
    return (
      <form
        data-slot="session-rename"
        onSubmit={save}
        onKeyDown={(event) => {
          // Escape that ends a Korean or Japanese composition keeps the form.
          if (event.key === "Escape" && !event.nativeEvent.isComposing) close();
        }}
        className="flex w-full min-w-0 flex-col gap-1"
      >
        <label htmlFor={inputId} className="sr-only">
          {t("session.rename.label")}
        </label>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            ref={field}
            id={inputId}
            value={draft}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setProblem(null);
            }}
            // A narrow screen gives the title the whole line, the buttons
            // the next one together.
            className="min-w-0 flex-1 basis-full sm:basis-60"
          />
          <Button type="submit">{t("session.rename.save")}</Button>
          <Button type="button" variant="outline" onClick={close}>
            {t("session.rename.cancel")}
          </Button>
        </div>
        {problem ? (
          <p id={problemId} className="m-0 text-caption text-destructive">
            {t(problem, { max: SESSION_TITLE_MAX_GRAPHEMES })}
          </p>
        ) : null}
      </form>
    );
  }
  return (
    <span
      data-slot="session-rename"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
    >
      <Button
        ref={opener}
        variant="ghost"
        size="sm"
        // Its icon lines up with the line's, and it adds no height to it.
        className="-my-1 -ml-2 text-muted-foreground"
        onClick={() => {
          rename.reset();
          setDraft(session.title ?? "");
        }}
      >
        <Pencil className="size-4" strokeWidth={1.5} aria-hidden="true" />
        {t("session.rename")}
      </Button>
      {rename.isError ? (
        <span role="alert" className="text-caption text-destructive">
          {t("session.rename.failed")}
        </span>
      ) : null}
    </span>
  );
}
