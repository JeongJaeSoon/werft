import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import type { SessionShareAccess, TeamView } from "@werft-ai/contracts";
import {
  memberPagesQuery,
  memberSummariesQuery,
  sessionShareAccessQuery,
  teamQuery,
  teamsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Avatar,
  Checkbox,
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  NativeSelect,
  NativeSelectOption,
  personInitials,
  RemoveButton,
  SearchInput,
  Text,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { useI18n } from "../i18n/i18n.tsx";

export interface ManagingTeam {
  readonly id: string;
  readonly name: string;
}

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly photo: string | null;
  /** The teams they are in, by name. */
  readonly teams: readonly string[];
}

const ROW =
  "flex min-h-10 min-w-0 items-center gap-2 border-b py-1 text-control max-lg:min-h-11";
const LIST = "ms-6 min-w-0 gap-0 border-t";

/** What each of those chosen could do in the session, once it is theirs. */
export function useShareAccess(
  sessionId: string,
  named: { userIds: readonly string[]; teamIds: readonly string[] },
  enabled: boolean,
): { access: SessionShareAccess | undefined; failed: boolean } {
  const { client } = useWerft();
  const read = useQuery({
    ...sessionShareAccessQuery(client, sessionId, named),
    enabled: enabled && named.userIds.length + named.teamIds.length > 0,
    // One more tick keeps the others' words until the new answer comes.
    placeholderData: keepPreviousData,
  });
  return { access: read.data, failed: read.isError };
}

/** Which of those chosen only view the session, and how that changes. */
export interface ViewOnlyChoice {
  readonly ids: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}

/**
 * What one of those chosen may do there. Nobody picks it for whoever could not
 * go on with the session anyway.
 */
function AccessPick({
  id,
  name,
  access,
  failed,
  viewOnly,
  disabled,
}: {
  readonly id: string;
  readonly name: string;
  /** Undefined until read, and when it could not be (`failed`). */
  readonly access: "continue" | "view" | undefined;
  readonly failed: boolean;
  readonly viewOnly: ViewOnlyChoice | undefined;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  if (access === undefined && !failed) return null;
  if (access === "view" || viewOnly === undefined) {
    return access === undefined ? null : (
      <Text as="span" variant="sub" className="flex-none">
        {t(`session.shareChange.${access}`)}
      </Text>
    );
  }
  const others = viewOnly.ids.filter((one) => one !== id);
  return (
    // A dropdown in a window fills its line; this one leaves it to the name.
    <div className="flex-none">
      <NativeSelect
        size="sm"
        aria-label={t("session.shareChange.access", { name })}
        value={viewOnly.ids.includes(id) ? "view" : "continue"}
        disabled={disabled}
        onChange={(event) =>
          viewOnly.onChange(
            event.target.value === "view" ? [...others, id] : others,
          )
        }
      >
        <NativeSelectOption value="continue">
          {t("session.shareChange.continue")}
        </NativeSelectOption>
        <NativeSelectOption value="view">
          {t("session.shareChange.view")}
        </NativeSelectOption>
      </NativeSelect>
    </div>
  );
}

export function TeamPicks({
  managing,
  chosen,
  onChange,
  viewOnly,
  access,
  failed,
  disabled,
}: {
  readonly managing: ManagingTeam | undefined;
  readonly chosen: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly viewOnly: ViewOnlyChoice | undefined;
  readonly access: SessionShareAccess | undefined;
  readonly failed: boolean;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const itemId = useId();
  const teams = useQuery(teamsQuery(client));
  const listed: readonly TeamView[] = [...(teams.data?.items ?? [])].sort(
    (a, b) => Number(b.id === managing?.id) - Number(a.id === managing?.id),
  );
  // Named over the API, or archived since: kept as named.
  const others = chosen.filter((id) => !listed.some((team) => team.id === id));
  return (
    <FieldSet className={LIST} disabled={disabled}>
      <FieldLegend variant="label" className="sr-only">
        {t("session.shareChange.teams")}
      </FieldLegend>
      {teams.isPending ? (
        <Text variant="meta" className="py-2">
          {t("session.shareChange.teamsLoading")}
        </Text>
      ) : teams.data === undefined ? (
        <Text variant="meta" role="alert" className="py-2">
          {t("session.shareChange.teamsFailed")}
        </Text>
      ) : listed.length === 0 ? (
        <Text variant="meta" className="py-2">
          {t("session.shareChange.teamsNone")}
        </Text>
      ) : (
        listed.map((team) => {
          const on = chosen.includes(team.id);
          return (
            <Field key={team.id} orientation="horizontal" className={ROW}>
              <Checkbox
                id={`${itemId}-${team.id}`}
                checked={on}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange(
                    checked === true
                      ? [...chosen, team.id]
                      : chosen.filter((id) => id !== team.id),
                  )
                }
              />
              <FieldLabel
                htmlFor={`${itemId}-${team.id}`}
                className="min-w-0 flex-1 wrap-anywhere"
              >
                {team.name}
              </FieldLabel>
              {team.id === managing?.id ? (
                <Text as="span" variant="meta" className="flex-none">
                  {t("session.shareChange.teamsManaging")}
                </Text>
              ) : null}
              {on ? (
                <AccessPick
                  id={team.id}
                  name={team.name}
                  access={
                    access?.teams.find((row) => row.team_id === team.id)?.access
                  }
                  failed={failed}
                  viewOnly={viewOnly}
                  disabled={disabled}
                />
              ) : null}
            </Field>
          );
        })
      )}
      {teams.data && others.length > 0 ? (
        <FieldDescription className="pt-2">
          {t(
            others.length === 1
              ? "session.shareChange.teamsOther.one"
              : "session.shareChange.teamsOther",
            { count: others.length },
          )}
        </FieldDescription>
      ) : null}
    </FieldSet>
  );
}

interface Found {
  /** Undefined until read. */
  readonly people: readonly Person[] | undefined;
  readonly more: boolean;
  readonly failed: boolean;
}

/**
 * The people to choose from. Whoever may list the members searches them all;
 * anyone else, those in some team, whom every member may read.
 */
function usePeople(q: string | undefined, named: readonly string[]) {
  const { client } = useWerft();
  const lists = useHasPermission("member.manage");
  const members = useInfiniteQuery({
    ...memberPagesQuery(client, q),
    enabled: lists && q !== undefined,
  });
  const summaries = useQuery({
    ...memberSummariesQuery(client, named),
    enabled: lists && named.length > 0,
  });
  const teams = useQuery({ ...teamsQuery(client), enabled: !lists });
  const details = useQueries({
    queries: (lists ? [] : (teams.data?.items ?? [])).map((team) =>
      teamQuery(client, team.id),
    ),
  });
  if (lists) {
    const personOf = (
      row: NonNullable<typeof summaries.data>["items"][number],
    ): Person => ({
      id: row.user_id,
      name: row.display_name,
      photo: row.photo_url ?? null,
      teams: (row.teams ?? []).map((team) => team.name),
    });
    const found: Found = {
      people: members.data?.pages
        .flatMap((page) => page.items)
        .filter((row) => row.disabled_at === null)
        .map(personOf),
      more: members.hasNextPage,
      failed: members.isError,
    };
    return { found, known: (summaries.data?.items ?? []).map(personOf) };
  }
  const byId = new Map<string, Person>();
  for (const { data } of details) {
    for (const member of data?.members ?? []) {
      // Of one's own team the disabled are read too.
      if ("disabled_at" in member && member.disabled_at !== null) continue;
      if (member.display_name === null) continue;
      const before = byId.get(member.user_id);
      byId.set(member.user_id, {
        id: member.user_id,
        name: member.display_name,
        photo: member.photo_url ?? null,
        teams: [...(before?.teams ?? []), data?.name ?? ""],
      });
    }
  }
  const known = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  const read = teams.isSuccess && details.every((team) => !team.isPending);
  const found: Found = {
    people: read
      ? known.filter(
          ({ name }) =>
            q !== undefined && name.toLowerCase().includes(q.toLowerCase()),
        )
      : undefined,
    more: false,
    failed: teams.isError || details.some((team) => team.isError),
  };
  return { found, known };
}

function PersonText({
  name,
  teams,
}: {
  readonly name: string;
  readonly teams: readonly string[];
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-start wrap-anywhere">
      <span>{name}</span>
      {teams.length === 0 ? null : (
        <Text as="span" variant="meta">
          {teams.join(", ")}
        </Text>
      )}
    </span>
  );
}

const Face = ({
  person,
}: {
  readonly person: Pick<Person, "name" | "photo">;
}) => (
  <Avatar
    initials={personInitials(person.name)}
    photo={person.photo ?? undefined}
  />
);

export function PeoplePicks({
  starterId,
  named,
  added,
  onAdd,
  chosen,
  onChange,
  viewOnly,
  access,
  failed,
  disabled,
}: {
  /** Sees it whoever is chosen, so is not offered. */
  readonly starterId: string;
  /** Those the session is shared with now, read by name once. */
  readonly named: readonly string[];
  /** Those found and chosen here: the search that found them is gone. */
  readonly added: readonly Person[];
  readonly onAdd: (person: Person) => void;
  readonly chosen: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly viewOnly: ViewOnlyChoice | undefined;
  readonly access: SessionShareAccess | undefined;
  readonly failed: boolean;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const search = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const q = useSearchTerm(typed);
  const { found, known } = usePeople(q, named);
  const byId = new Map([...known, ...added].map((one) => [one.id, one]));
  const hits = found.people?.filter(
    ({ id }) => id !== starterId && !chosen.includes(id),
  );
  const said =
    q === undefined
      ? ""
      : hits === undefined
        ? found.failed
          ? t("session.shareChange.peopleFailed")
          : t("session.shareChange.finding")
        : found.more
          ? t("session.shareChange.hitsMore", { count: hits.length })
          : hits.length === 0
            ? t(
                found.failed
                  ? "session.shareChange.peopleFailed"
                  : "session.shareChange.hitsNone",
              )
            : t(
                hits.length === 1
                  ? "session.shareChange.hits.one"
                  : "session.shareChange.hits",
                { count: hits.length },
              );
  // The button pressed goes with its row; the search box keeps the keyboard.
  const change = (next: readonly string[]) => {
    onChange(next);
    search.current?.focus();
  };
  return (
    <FieldSet className={LIST} disabled={disabled}>
      <FieldLegend variant="label" className="sr-only">
        {t("session.shareChange.people")}
      </FieldLegend>
      <SearchInput
        ref={search}
        type="search"
        autoComplete="off"
        wrapperClassName="my-2 max-w-none flex-none"
        aria-label={t("session.shareChange.find")}
        placeholder={t("session.shareChange.find")}
        maxLength={SEARCH_MAX}
        value={typed}
        disabled={disabled}
        onChange={(event) => setTyped(event.target.value)}
        // Enter in a search box is not the window's save.
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      <Text
        as="p"
        variant="meta"
        role="status"
        className={said === "" ? "sr-only" : "m-0 pb-1"}
      >
        {said}
      </Text>
      {q !== undefined && hits && hits.length > 0 ? (
        <ul className="m-0 mb-2 max-h-60 list-none overflow-y-auto p-0">
          {hits.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("session.shareChange.add", { name: person.name })}
                className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-control border-0 bg-transparent px-2 text-control hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 max-lg:min-h-11"
                onClick={() => {
                  onAdd(person);
                  setTyped("");
                  change([...chosen, person.id]);
                }}
              >
                <Face person={person} />
                <PersonText {...person} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {chosen.length === 0 ? null : (
        <ul
          aria-label={t("session.shareChange.peopleChosen")}
          className="m-0 list-none border-t p-0"
        >
          {chosen.map((id) => {
            const person = byId.get(id);
            const name = person?.name ?? t("session.shareChange.peopleUnknown");
            return (
              <li key={id} className={ROW}>
                <Face person={{ name, photo: person?.photo ?? null }} />
                <PersonText name={name} teams={person?.teams ?? []} />
                <AccessPick
                  id={id}
                  name={name}
                  access={
                    access?.users.find((row) => row.user_id === id)?.access
                  }
                  failed={failed}
                  viewOnly={viewOnly}
                  disabled={disabled}
                />
                <RemoveButton
                  aria-label={t("session.shareChange.remove", { name })}
                  disabled={disabled}
                  onClick={() => change(chosen.filter((one) => one !== id))}
                />
              </li>
            );
          })}
        </ul>
      )}
    </FieldSet>
  );
}

/** What sharing with those chosen changes, said before it is saved. */
export function ShareNotes({
  choice,
  managing,
  teamIds,
  viewOnly,
  access,
  failed,
}: {
  readonly choice: "team" | "people" | null;
  readonly managing: ManagingTeam | undefined;
  readonly teamIds: readonly string[];
  /** Those of `choice` picked to only view it. */
  readonly viewOnly: readonly string[];
  readonly access: SessionShareAccess | undefined;
  /** Who could go on could not be read: they are said to read only. */
  readonly failed: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const teams = useQuery({ ...teamsQuery(client), enabled: choice !== null });
  const rows =
    choice === "team"
      ? access?.teams
      : choice === "people"
        ? access?.users
        : [];
  const beyond = choice === "team" && teamIds.some((id) => id !== managing?.id);
  const views =
    rows?.some((row) => row.access === "view") === true ||
    (failed && (beyond || choice === "people"));
  const outside = views || beyond || viewOnly.length > 0;
  const names = (access?.memory_team_ids ?? []).flatMap(
    (id) => teams.data?.items.find((team) => team.id === id)?.name ?? [],
  );
  const notes = [
    ...(views && names.length > 0
      ? [
          t("session.shareChange.noteWhy", {
            team: new Intl.ListFormat(locale).format(names),
          }),
        ]
      : []),
    ...((views && names.length === 0) || viewOnly.length > 0
      ? [t("session.shareChange.noteWhyUnnamed")]
      : []),
    ...(choice === "team" &&
    viewOnly.length > 0 &&
    viewOnly.length < teamIds.length
      ? [t("session.shareChange.noteSeveral")]
      : []),
    ...(outside ? [t("session.shareChange.noteStays")] : []),
    ...(outside || choice === "people"
      ? [t("session.shareChange.noteMemory")]
      : []),
  ];
  return (
    <div aria-live="polite">
      {notes.length === 0 ? null : (
        <ul
          data-slot="share-notes"
          className="m-0 flex list-none flex-col gap-1 rounded-card bg-surface-sunken px-3 py-2 text-control text-muted-foreground wrap-anywhere"
        >
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
