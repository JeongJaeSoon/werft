import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  CheckSkillRepositoryResponse,
  PutSkillRepositoryRefResponse,
  PutSkillRepositorySkillSwitchResponse,
  RemoveSkillRepositoryResponse,
  SetSkillRepositoryAccessResponse,
  SkillRepositoryDetail,
  SkillRepositoryPendingVersionView,
  SkillRepositorySkillView,
  SkillRepositoryUsage,
  SkillRepositoryView,
  SkillVersionChangeResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  Heading,
  Input,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RelativeTime,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useAppServices } from "../services.tsx";
import { formatBytes } from "./session-outputs.tsx";
import { FormDialog } from "./settings-entries.tsx";
import { skillRefusalText } from "./settings-skills.tsx";
import {
  ACCESS_LABEL,
  APPROVAL_REFUSAL,
  awaitingApproval,
  checkOfOtherVersion,
  discoveryText,
  gateRuleText,
  issueReasons,
  noticeFindingText,
  REPOSITORY_WAIT,
  refusedAsRemoved,
  repositoryRefusalText,
  type SkillRepositoryId,
  STATUS_BADGE,
  STATUS_LABEL,
  skillGroups,
  skillReasons,
  skillRepositoryKey,
  skillRepositoryQuery,
  skillRepositoryUsageKey,
  skillRepositoryUsageQuery,
  syncAlertOf,
  syncResultLabel,
  syncText,
  unanswered,
  updateHeld,
} from "./skill-repositories-data.ts";
import { RepositoryInstallHelp } from "./skill-repository-install-help.tsx";
import {
  digestShort,
  skillRepositoriesKey,
  skillRepositoriesQuery,
  skillsKey,
  skillsQuery,
} from "./skills-data.ts";

const SKILLS = "/settings/workspace/skills";

const TOP = `${PHONE_LINE} whitespace-normal py-2 align-top max-md:text-left`;

/**
 * How long the page keeps reading again, and for what. A first check shows
 * its skill as `checking`, and the page reads while a row says so. `left`
 * is for what no row shows: a check an answer left running (queued, taken
 * over, or no answer at all). The API does not say when that one ends, so
 * the page reads until `until` and says each newer `last_sync` it meets.
 */
type Waiting = {
  readonly until: number;
  readonly left: {
    /** `last_sync.at` as last said; from before the call at first. */
    readonly seen: string | null;
    readonly moved: boolean;
    /** The generation the call it waits on left the repository at. */
    readonly upTo?: number | undefined;
  } | null;
};

/** What the page says, and whether a removal said it. */
type Said = {
  readonly outcome: Outcome;
  readonly removal: boolean;
  /** The answer that said a removal, by the page's count of answers. */
  readonly answer?: number;
  /** A call the removal refused, not the removal itself. */
  readonly refused?: boolean;
  /** Shown while the page read the repository removed. */
  readonly shown?: boolean;
  /** Its write has read the page again since. */
  readonly settled?: boolean;
  /** A call refused by this page's own removal, said beside it. */
  readonly also?: Outcome;
  /** A removal of this page's that failed. */
  readonly failedRemoval?: boolean;
  /** The generation the call that said it left the repository at. */
  readonly upTo?: number | undefined;
  /** A refusal as removed: the generation its removal reached, at least. */
  readonly removedUpTo?: number | undefined;
};

/** That the repository moved on under a write, and which write said it. */
type Moved = {
  readonly outcome: Outcome;
  readonly upTo: number | undefined;
  /** The write whose 412 said it, by its start count. */
  readonly by: number | undefined;
};

/** What a section says, and the generation its call left the repository at. */
type Told = {
  readonly outcome: Outcome;
  readonly upTo?: number | undefined;
  /**
   * What it still says once the page reads past `upTo`, while the skill it
   * is about is still read switched on and in the repository: one registered
   * again has every switch off, and a ref without its directory leaves it.
   */
  readonly beyond?: { outcome: Outcome; skillId: string } | undefined;
};

/**
 * Whether the page has read the repository past `upTo`: removed and
 * registered again, or pointed at another ref, since. What a call said,
 * waited on or held for an earlier generation is not about the repository
 * shown now. A host that shows no generation outgrows nothing.
 */
const outgrown = (read: number | undefined, upTo: number | undefined) =>
  typeof read === "number" && typeof upTo === "number" && read > upTo;

/**
 * The generation a call's answer left the repository at. Read after the
 * repository moved on, an answer shows that later one; the call itself is
 * no further than it was sent at, or one past it for a ref change.
 */
const answeredUpTo = (
  answer: number | undefined,
  sent: number | undefined,
  moves = false,
): number | undefined => {
  const reached = typeof sent === "number" ? sent + (moves ? 1 : 0) : undefined;
  // An answer from a host that shows none is held to what was sent.
  return typeof answer === "number" && typeof reached === "number"
    ? Math.min(answer, reached)
    : (answer ?? reached);
};

/** The later of two generations, either of which a host may not show. */
const later = (a: number | undefined, b: number | undefined) =>
  typeof a === "number" && typeof b === "number" ? Math.max(a, b) : (a ?? b);

/** A call refused as removed saw the removal, one past what it was sent at. */
const removedUpTo = (sent: number | undefined) =>
  typeof sent === "number" ? sent + 1 : undefined;

/**
 * The generation a refused call left the repository at, as far as the page
 * can tell: the one it was sent at, or the one a mismatch names. An
 * unanswered call that `moves` the generation may have landed, one past it.
 */
const refusedUpTo = (
  error: ApiError,
  sent: number | undefined,
  moves = false,
): number | undefined => {
  if (error.code === "VERSION_MISMATCH") {
    const current = (error.details as { current_generation?: unknown } | null)
      ?.current_generation;
    return typeof current === "number" ? current : undefined;
  }
  return moves && unanswered(error) && typeof sent === "number"
    ? sent + 1
    : sent;
};

/**
 * The page's count of write answers, and what each write does once it has
 * read the page again: a removal it said is weighed against that read.
 */
const RepositoryWrites = createContext<{
  readonly answered: () => number;
  readonly reread: (answer: number) => void;
  /** The latest generation the page has read, for an answer as it lands. */
  readonly generation: () => number | undefined;
  /**
   * A write is sent: why the last one was refused is over. Counts the write,
   * for a refusal that lands after a later one was sent.
   */
  readonly started: () => number;
  /** The generation a write's answer speaks for, kept by the write's count. */
  readonly answeredFor: (
    started: number,
    generation: number | undefined,
  ) => void;
  /** The write whose refusal its handler is saying; none after. */
  readonly speaking: (started: number | undefined) => void;
  /** A write sent after the one counted `started` answered for `upTo` or later. */
  readonly overtaken: (started: number, upTo: number | undefined) => boolean;
}>({
  answered: () => 0,
  reread: () => {},
  generation: () => undefined,
  started: () => 0,
  answeredFor: () => {},
  speaking: () => {},
  overtaken: () => false,
});

/**
 * What a removal said, once a later read finds the repository back: over,
 * but a call it refused that the page never showed still says why.
 */
const removalOver = (now: Said, read: number | undefined): Said | null =>
  now.refused && !now.shown
    ? // Said for the registration read back, not for whatever follows it.
      { outcome: now.outcome, removal: false, refused: true, upTo: read }
    : null;

/** Reads on for the rows, keeping what was already left running. */
const reading =
  (waitMs: number) =>
  (now: Waiting | null): Waiting => ({
    until: Date.now() + waitMs,
    left: now?.left ?? null,
  });

/**
 * Reads on for a check left running by a call made when `seen` showed. Each
 * such call starts over: what an earlier one saw recorded says nothing of
 * this one.
 */
const leftRunning =
  (waitMs: number, seen: string | null, upTo: number | undefined) =>
  (): Waiting => ({
    until: Date.now() + waitMs,
    left: { seen, moved: false, upTo },
  });

/** A check an answer says has not written everything yet. */
const unwritten = (check: CheckSkillRepositoryResponse["outcome"] | null) =>
  check === "queued" || check === "lease_lost" || check === "running";

const lastSyncAt = (repository: SkillRepositoryView) =>
  repository.last_sync?.at ?? null;

const isChecking = (skill: SkillRepositorySkillView) =>
  skill.status === "checking";

export function SkillRepositoryScreen() {
  const manages = useHasPermission("workspace.manage");
  const { repositoryId } = useParams({
    from: "/authed/settings/workspace/skills/repositories/$repositoryId",
  });
  // Admins only, as the API answers; a member's request is not sent.
  if (!manages) return <StatusScreen kind="forbidden" />;
  // Another repository's page starts without this one's notices and waits.
  return <Repository key={repositoryId} repositoryId={repositoryId} />;
}

function Repository({
  repositoryId,
}: {
  readonly repositoryId: SkillRepositoryId;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const { pollMs, waitMs } = useAppServices().repositoryWait ?? REPOSITORY_WAIT;
  const titleRef = useRef<HTMLHeadingElement>(null);
  // A page opened while a check runs reads on as one that asked for it.
  const [waiting, setWaiting] = useState<Waiting | null>(() =>
    reading(waitMs)(null),
  );
  const [said, setSaid] = useState<Said | null>(null);
  // That the repository was removed stays said: a check or a ref change
  // that answers after it has nothing to add.
  // Read removed, an answer to a call from before has nothing to say over
  // it, nor once the repository is back.
  const readRemoved = useRef(false);
  // Generations only rise: a read that shows none, from a host before them,
  // does not bring back what a later one put away.
  const highest = useRef<number | undefined>(undefined);
  const readUpTo = (generation: number | undefined) => {
    highest.current = later(highest.current, generation);
    return highest.current;
  };
  // An answer for a generation the page has read past says nothing, nor
  // takes the place of what a later call said.
  const say = useCallback((outcome: Outcome | null, upTo?: number) => {
    if (outcome !== null && outgrown(highest.current, upTo)) return;
    setSaid((now) =>
      readRemoved.current ||
      // A removal stays said over what was sent before it, not over what
      // the repository registered again answered.
      (now?.removal && !outgrown(upTo, now.removedUpTo))
        ? now
        : outcome && { outcome, removal: false, upTo },
    );
  }, []);
  // That the repository moved on under a call, said in one place of its own:
  // until the next write starts, or a later write answers for as late a
  // generation, and shown while the page has not read past it.
  const [moved, setMoved] = useState<Moved | null>(null);
  // `overtaken`: a write sent after it has answered for as late a
  // generation, and that answer speaks for the page.
  const sayChanged = useCallback(
    (outcome: Outcome, upTo?: number, overtaken?: boolean) => {
      if (overtaken || outgrown(highest.current, upTo)) return;
      const by = speaking.current;
      // One for a later generation stays.
      setMoved((now) =>
        now && outgrown(now.upTo, upTo) ? now : { outcome, upTo, by },
      );
    },
    [],
  );
  const answers = useRef(0);
  const starts = useRef(0);
  const spoken = useRef<{ started: number; generation: number }[]>([]);
  // The write whose refusal is being said, while its handler runs.
  const speaking = useRef<number | undefined>(undefined);
  // A call refused because the repository went meanwhile is said with the
  // removal, which is all the page shows once it reads it gone.
  const sayRemoved = useCallback((outcome: Outcome, upTo?: number) => {
    // Read back active after it, the repository is another registration's;
    // read removed, this removal or a later one is what the page shows.
    if (!readRemoved.current && outgrown(highest.current, upTo)) return;
    // The answer that said it, counted now: by the time React runs the
    // update, another answer may have been counted.
    const answer = answers.current;
    setSaid((now) => {
      if (!now?.removal)
        return {
          outcome,
          removal: true,
          answer,
          refused: true,
          removedUpTo: upTo,
          // This page's removal that failed first is said beside it.
          ...(now?.failedRemoval ? { also: now.outcome } : {}),
        };
      // Beside this page's own removal, not lost under it.
      return now.refused || now.also ? now : { ...now, also: outcome };
    });
  }, []);
  const leave = useCallback(
    (seen: string | null, upTo: number | undefined) => {
      if (!outgrown(highest.current, upTo))
        setWaiting(leftRunning(waitMs, seen, upTo));
    },
    [waitMs],
  );
  const detail = useQuery({
    ...skillRepositoryQuery(client, repositoryId),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (waiting === null || data === undefined) return false;
      if (Date.now() >= waiting.until) return false;
      // Nothing of a removed repository is checked, and a refused reader
      // does not ask again.
      if (data.repository.state === "removed") return false;
      if (isApiError(query.state.error, "FORBIDDEN")) return false;
      const left =
        waiting.left !== null &&
        !outgrown(readUpTo(data.repository.generation), waiting.left.upTo);
      return left || data.skills.some(isChecking) ? pollMs : false;
    },
  });
  // The menus count from the list, which this page's later reads can leave
  // behind: a check that ends after its call's answer changes the count.
  // The list is only watched here; the menus are what read it.
  const attention = detail.data?.repository.attention_count;
  const listRead = useQuery({
    ...skillRepositoriesQuery(client, false),
    select: (list) =>
      list.items.find((item) => item.id === repositoryId)?.attention_count,
  });
  const listed = listRead.data;
  const listFetching = listRead.isFetching;
  const refused = isApiError(detail.error, "FORBIDDEN");
  const usage = useQuery({
    ...skillRepositoryUsageQuery(client, repositoryId),
    enabled: !refused,
  });
  const askedPair = useRef("");
  useEffect(() => {
    // After a read in flight, not over it: a write waits on that one.
    if (refused || listFetching) return;
    if (attention === undefined || listed === undefined) return;
    if (listed === attention) {
      askedPair.current = "";
      return;
    }
    // Once for a pair of numbers: a list that answers the same again is not
    // asked a third time.
    const pair = `${attention}/${listed}`;
    const queryKey = skillRepositoriesKey(client);
    // Out since this render: its answer is weighed when it lands.
    if (
      askedPair.current === pair ||
      cache.isFetching({ queryKey, exact: true })
    )
      return;
    askedPair.current = pair;
    void cache.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
  }, [refused, listFetching, attention, listed, cache, client]);
  const state = detail.data?.repository.state;
  // Read active after it was told, the removal this page told of is over:
  // what comes next speaks again.
  // A read in flight when it was answered may be from before; only once its
  // write has read again does an active read end it.
  const readAt = detail.dataUpdatedAt;
  // Read removed since the last active read: what a removal of this page's
  // that failed said is about that removal, over once it is back.
  const sawRemoved = useRef(false);
  // Read back active after a removed read: a removal sent before that has
  // nothing to say over the registration read since.
  const revivals = useRef(0);
  useEffect(() => {
    if (state !== "active" || readAt === 0) return;
    const back = sawRemoved.current;
    sawRemoved.current = false;
    if (back) revivals.current += 1;
    setSaid((now) =>
      back && now?.failedRemoval
        ? null
        : now?.removal && now.settled
          ? removalOver(now, highest.current)
          : now,
    );
  }, [state, readAt]);
  readRemoved.current = state === "removed";
  useEffect(() => {
    if (state === "removed") sawRemoved.current = true;
    // A failed removal of this page's stays for a removal refusal to come.
    if (state === "removed")
      setSaid((now) => (now?.removal || now?.failedRemoval ? now : null));
  }, [state]);
  // Removed, the page shows it as soon as it is said.
  const unshown = state === "removed" && said?.removal && !said.shown;
  useEffect(() => {
    if (unshown)
      setSaid((now) =>
        now?.removal && !now.shown ? { ...now, shown: true } : now,
      );
  }, [unshown]);
  const writes = useMemo(
    () => ({
      answered: () => ++answers.current,
      generation: () => highest.current,
      started: () => {
        setMoved(null);
        starts.current += 1;
        return starts.current;
      },
      answeredFor: (started: number, generation: number | undefined) => {
        if (generation === undefined) return;
        spoken.current.push({ started, generation });
        // What a write sent before it was refused for is over.
        setMoved((now) =>
          now?.by !== undefined &&
          now.by < started &&
          !outgrown(now.upTo, generation)
            ? null
            : now,
        );
      },
      speaking: (started: number | undefined) => {
        speaking.current = started;
      },
      overtaken: (started: number, upTo: number | undefined) =>
        upTo !== undefined &&
        spoken.current.some(
          (answer) => answer.started > started && answer.generation >= upTo,
        ),
      reread: (answer: number) => {
        const read = cache.getQueryState<SkillRepositoryDetail>(
          skillRepositoryKey(client, repositoryId),
        );
        setSaid((now) => {
          if (!now?.removal || now.answer !== answer) return now;
          const settled = { ...now, settled: true };
          // Not read: what the page shows is from before.
          if (
            read?.data === undefined ||
            read.errorUpdatedAt > read.dataUpdatedAt
          )
            return settled;
          return read.data.repository.state === "removed"
            ? { ...settled, shown: true }
            : removalOver(
                settled,
                later(highest.current, read.data.repository.generation),
              );
        });
      },
    }),
    [cache, client, repositoryId],
  );
  const sync = detail.data?.repository.last_sync ?? null;
  const syncAt = sync?.at ?? null;
  const syncResult = sync?.result ?? null;
  // `last_sync` is written before the skills are checked: the check has
  // ended only once nothing holds the repository.
  const holding = detail.data?.repository.checking === true;
  const generation = readUpTo(detail.data?.repository.generation);
  // A check left running before the repository was removed and registered
  // again is not waited on: what the page reads now is another's.
  const left =
    waiting?.left && !outgrown(generation, waiting.left.upTo)
      ? waiting.left
      : null;
  useEffect(() => {
    if (!left || waiting === null || state !== "active" || holding) return;
    if (syncAt === null || syncResult === null || syncAt === left.seen) return;
    // A read from before the call shows an older check: nothing new.
    if (left.seen !== null && Date.parse(syncAt) < Date.parse(left.seen))
      return;
    // Whose check wrote it the API does not say; the page says what it read.
    setWaiting({ ...waiting, left: { ...left, seen: syncAt, moved: true } });
    say(
      {
        kind: "notice",
        text: t("skills.repos.check.observed", {
          result: t(syncResultLabel(syncResult)),
        }),
      },
      generation,
    );
  }, [left, waiting, state, holding, syncAt, syncResult, generation, say, t]);
  // Reading ends with nothing to show for what it read for.
  const unsettled =
    waiting !== null &&
    ((left !== null && !left.moved) ||
      (detail.data?.skills.some(isChecking) ?? false));
  useEffect(() => {
    if (waiting === null || state !== "active") return;
    const timer = setTimeout(
      () => {
        setWaiting(null);
        if (unsettled)
          say(
            { kind: "notice", text: t("skills.repos.wait.expired") },
            generation,
          );
      },
      Math.max(0, waiting.until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [waiting, state, unsettled, generation, say, t]);
  // A removal takes away the controls that may have held the focus, whoever
  // removed it; the title is what stays.
  const wasActive = useRef(false);
  useEffect(() => {
    if (state === "active") wasActive.current = true;
    if (state !== "removed" || !wasActive.current) return;
    wasActive.current = false;
    // After the dialogs that went with it have let go of the focus.
    const timer = setTimeout(() => {
      const focused = document.activeElement;
      if (focused === null || focused === document.body || !focused.isConnected)
        titleRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [state]);
  // What a failed read left in the cache is not shown: a manager whose role
  // was taken away is refused here before the page learns of it.
  const name = detail.isError ? undefined : detail.data?.repository.repository;
  if (isApiError(detail.error, "FORBIDDEN"))
    return <StatusScreen kind="forbidden" />;
  const breadcrumb = (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        <Link to={SKILLS} search={{}} activeOptions={{ exact: true }}>
          {t("skills.title")}
        </Link>
      </PageBreadcrumbLink>
      <PageBreadcrumbLink asChild>
        <Link
          to={SKILLS}
          search={{ tab: "repositories" }}
          activeOptions={{ exact: true }}
        >
          {t("skills.repos.breadcrumb")}
        </Link>
      </PageBreadcrumbLink>
    </PageBreadcrumb>
  );
  const title = name ?? t("skills.repos.table");
  // Every state renders the same frame, so the title a keyboard focused
  // while the page loaded is not mounted again under it.
  if (detail.isPending)
    return (
      <RepositoryWrites.Provider value={writes}>
        <Page title={title} titleRef={titleRef} breadcrumb={breadcrumb}>
          <Skeleton width="60%" label={t("status.loading.title")} />
        </Page>
      </RepositoryWrites.Provider>
    );
  if (detail.isError)
    return (
      <RepositoryWrites.Provider value={writes}>
        <Page title={title} titleRef={titleRef} breadcrumb={breadcrumb}>
          {isApiError(detail.error, "NOT_FOUND") ? (
            <EmptyState framed title={t("skills.repos.notFound")} />
          ) : (
            <LoadFailure
              error={detail.error}
              onRetry={() => void detail.refetch()}
            />
          )}
        </Page>
      </RepositoryWrites.Provider>
    );
  const { repository, skills } = detail.data;
  const removed = repository.state === "removed";
  return (
    <RepositoryWrites.Provider value={writes}>
      <Page
        title={title}
        titleRef={titleRef}
        breadcrumb={breadcrumb}
        actions={
          <Badge variant={removed ? "gray" : "green"}>
            {t(
              removed
                ? "skills.repos.state.removed"
                : "skills.repos.state.active",
            )}
          </Badge>
        }
      >
        <RepositoryInfo
          repository={repository}
          readAt={detail.dataUpdatedAt}
          // Removed, only the removal still speaks: a check or a ref change
          // that answers late says nothing over it.
          outcome={
            said &&
            !outgrown(generation, said.upTo) &&
            (removed ? said.removal || said.failedRemoval : !said.removal)
              ? said.outcome
              : null
          }
          also={removed && said?.removal ? (said.also ?? null) : null}
          moved={
            moved && !removed && !outgrown(generation, moved.upTo)
              ? moved.outcome
              : null
          }
          onOutcome={say}
          onChanged={sayChanged}
          onRemoved={sayRemoved}
          onRead={() => setWaiting(reading(waitMs))}
          onLeft={leave}
          usage={usage}
          read={generation}
        />
        <RepositorySkills
          repository={repository}
          skills={skills}
          usage={usage}
          titleRef={titleRef}
          onRemoved={sayRemoved}
          onChanged={sayChanged}
          onRead={() => setWaiting(reading(waitMs))}
          onLeft={leave}
          read={generation}
        />
        {removed ? null : <RepositoryApprovals skills={skills} />}
        {removed ? null : (
          <RemoveRepository
            repository={repository}
            usage={usage}
            enabled={skills.filter((skill) => skill.enabled).length}
            read={generation}
            revived={() => revivals.current}
            onOutcome={(outcome, upTo, guessed, revived) => {
              if (
                outcome !== null &&
                revived !== undefined &&
                revivals.current !== revived
              )
                return;
              // Read back registered again since, this removal is over; read
              // removed, one that cannot say which it removed is what the
              // page shows.
              if (
                outcome !== null &&
                !(guessed && readRemoved.current) &&
                outgrown(highest.current, upTo)
              )
                return;
              setSaid((now) => {
                // A refusal for a registration the page has read past is
                // not said beside this one.
                const refused =
                  now?.refused && !outgrown(highest.current, now.upTo);
                // Starting, the removal keeps a refusal said for a removal
                // already made: its answer says it beside.
                if (outcome === null) return refused ? now : null;
                const removal = outcome.kind === "notice";
                // Failed, the removal is said beside that refusal, which
                // the page shows once it reads the repository gone.
                if (!removal && refused && now.removal)
                  return { ...now, also: outcome };
                // A refusal the removal answered after stays beside it.
                const also = removal && refused ? now.outcome : undefined;
                return {
                  outcome,
                  removal,
                  answer: answers.current,
                  // What the repository registered again answers is not
                  // held back by it.
                  ...(removal ? { removedUpTo: upTo } : {}),
                  ...(also ? { also } : {}),
                  ...(removal ? {} : { failedRemoval: true }),
                };
              });
            }}
          />
        )}
      </Page>
    </RepositoryWrites.Provider>
  );
}

/**
 * The generation the page read, sent with a write so that one made from an
 * older read is refused. A host that shows none is sent none.
 */
export const sentGeneration = (
  repository: Pick<SkillRepositoryView, "generation">,
) =>
  typeof repository.generation === "number"
    ? { "If-Match": String(repository.generation) }
    : {};

/**
 * A write on one repository: refusals in the screen's words, and the
 * repository, the list and the library read again before it counts as done.
 * A call that was refused or ran out of time may still have changed it.
 */
function useRepositoryWrite<V, A>(
  write: (variables: V) => Promise<A>,
  handlers: {
    readonly onStart?: (variables: V) => void;
    readonly onDone: (answer: A, variables: V) => void;
    /** `overtaken`: a write sent after this one answered for as late a generation. */
    readonly onRefused: (
      text: string,
      error: ApiError,
      variables: V,
      overtaken: boolean,
    ) => void;
    /** After the page has read again. */
    readonly onEnd?: (variables: V) => void;
    /** Applied, it leaves the repository a generation on. */
    readonly moves?: boolean;
  },
) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const writes = useContext(RepositoryWrites);
  // Which answer this run was, counted before its handlers say anything.
  return useMutation<
    A,
    ApiError,
    V,
    { answer: number; started: number; sent: number | undefined }
  >({
    mutationFn: write,
    onMutate: (variables) => {
      const started = writes.started();
      handlers.onStart?.(variables);
      return { answer: 0, started, sent: writes.generation() };
    },
    onSuccess: (answer, variables, run) => {
      if (run) {
        run.answer = writes.answered();
        const shown = (answer as { repository?: { generation?: unknown } })
          .repository?.generation;
        // Read after a later change, the answer speaks only for its own.
        writes.answeredFor(
          run.started,
          answeredUpTo(
            typeof shown === "number" ? shown : undefined,
            run.sent,
            handlers.moves,
          ),
        );
      }
      handlers.onDone(answer, variables);
    },
    onError: (error, variables, run) => {
      // A refusal for a generation it showed; none for others.
      const current = refusedUpTo(error, undefined);
      const overtaken =
        run !== undefined && writes.overtaken(run.started, current);
      if (run) {
        run.answer = writes.answered();
        writes.answeredFor(run.started, current);
      }
      writes.speaking(run?.started);
      handlers.onRefused(
        repositoryRefusalText(t, error, role, locale),
        error,
        variables,
        overtaken,
      );
      writes.speaking(undefined);
    },
    onSettled: async (_answer, _error, variables, run) => {
      // A read already out, another write's, is waited on rather than cut
      // short, which would end that write's wait early; it may predate this
      // answer, so the page reads again after it.
      const reread = async (queryKey: readonly unknown[]) => {
        if (cache.isFetching({ queryKey }) > 0)
          await cache.invalidateQueries({ queryKey }, { cancelRefetch: false });
        await cache.invalidateQueries({ queryKey }, { cancelRefetch: false });
      };
      await Promise.all([
        reread(skillRepositoriesKey(client)),
        reread(skillsKey(client)),
      ]);
      if (run) writes.reread(run.answer);
      handlers.onEnd?.(variables);
    },
  });
}

type Usage = UseQueryResult<SkillRepositoryUsage>;
type Use = Pick<SkillRepositoryUsage, "agents" | "sessions">;

/**
 * One skill's users; undefined while not known. A directory listed after the
 * count was read is not in it, and every write reads the count again.
 */
const usageOf = (
  usage: Usage,
  skill: SkillRepositorySkillView,
): Use | undefined =>
  usage.isError
    ? undefined
    : usage.data?.skills.find((item) => item.skill_id === skill.id);

/** One skill's users as they stand now: a count being read again is not. */
const usageNow = (usage: Usage, skill: SkillRepositorySkillView) =>
  usage.isFetching ? undefined : usageOf(usage, skill);

/** Who uses it, or why the page cannot say. */
function usageText(
  t: Translate,
  usage: Usage,
  use: Use | undefined,
  say: (use: Use) => string,
): string {
  // A failed read again keeps numbers that may no longer hold; a read that
  // ended without this skill's row did not count it either.
  if (
    usage.isError ||
    (use === undefined && !usage.isFetching && usage.isSuccess)
  )
    return t("skills.repos.usage.failed");
  return use === undefined ? t("skills.repos.usage.loading") : say(use);
}

function RepositoryInfo({
  repository,
  readAt,
  outcome,
  also,
  moved,
  onOutcome,
  onChanged,
  onRemoved,
  onRead,
  onLeft,
  usage,
  read,
}: {
  readonly repository: SkillRepositoryView;
  readonly readAt: number;
  readonly outcome: Outcome | null;
  /** A call the removal refused, said beside it. */
  readonly also: Outcome | null;
  /** That the repository moved on under a write, in one place for the page. */
  readonly moved: Outcome | null;
  readonly onOutcome: (outcome: Outcome | null, upTo?: number) => void;
  /** The repository moved on: said once for the page, whichever call saw it. */
  readonly onChanged: (
    outcome: Outcome,
    upTo?: number,
    overtaken?: boolean,
  ) => void;
  /** What the page says once it reads the repository removed. */
  readonly onRemoved: (outcome: Outcome, upTo?: number) => void;
  readonly onRead: () => void;
  readonly onLeft: (seen: string | null, upTo: number | undefined) => void;
  readonly usage: Usage;
  /** The latest generation the page has read. */
  readonly read: number | undefined;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [changing, setChanging] = useState(false);
  // The generation the dialog opened on, whatever the page reads meanwhile.
  const [refFrom, setRefFrom] = useState(repository.generation);
  const refFromNow = useRef(refFrom);
  refFromNow.current = refFrom;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [refError, setRefError] = useState<string | null>(null);
  const writes = useContext(RepositoryWrites);
  const path = { id: repository.id };
  // Each call carries the `last_sync` the page showed when it was made:
  // what a check it leaves running writes is newer than that.
  const check = useRepositoryWrite(
    ({
      generation,
    }: {
      readonly seen: string | null;
      readonly generation: SkillRepositoryView["generation"];
    }) =>
      unwrap(
        client.POST("/v1/workspace/skill-repositories/{id}/check", {
          params: { path, header: sentGeneration({ generation }) },
        }),
      ) as Promise<CheckSkillRepositoryResponse>,
    {
      onStart: () => onOutcome(null),
      onDone: (answer, { seen, generation }) => {
        const sync = answer.repository.last_sync;
        const upTo = answeredUpTo(answer.repository.generation, generation);
        if (unwritten(answer.outcome)) onLeft(seen, upTo);
        else onRead();
        onOutcome(
          {
            kind: "notice",
            text:
              answer.outcome === "checked" && sync !== null
                ? t("skills.repos.check.checked", {
                    result: t(syncResultLabel(sync.result)),
                  })
                : t(
                    answer.outcome === "lease_lost"
                      ? "skills.repos.check.lease_lost"
                      : answer.outcome === "running"
                        ? "skills.repos.check.running"
                        : "skills.repos.check.queued",
                  ),
          },
          upTo,
        );
      },
      onRefused: (text, error, { seen, generation }, overtaken) => {
        const upTo = refusedUpTo(error, generation);
        if (refusedAsRemoved(error))
          onRemoved({ kind: "error", text }, removedUpTo(generation));
        else if (error.code === "VERSION_MISMATCH") {
          onChanged({ kind: "error", text }, upTo, overtaken);
        } else onOutcome({ kind: "error", text }, upTo);
        if (unanswered(error)) onLeft(seen, upTo);
      },
    },
  );
  // "App 설치로 읽기": a repository read as public that the App now covers.
  const setAccess = useRepositoryWrite(
    ({
      generation,
    }: {
      readonly seen: string | null;
      readonly generation: SkillRepositoryView["generation"];
    }) =>
      unwrap(
        client.POST("/v1/workspace/skill-repositories/{id}/access", {
          params: { path, header: sentGeneration({ generation }) },
          body: { access: "installation" },
        }),
      ) as Promise<SetSkillRepositoryAccessResponse>,
    {
      moves: true,
      onStart: () => onOutcome(null),
      onDone: (answer, { seen, generation }) => {
        const upTo = answeredUpTo(
          answer.repository.generation,
          generation,
          true,
        );
        if (outgrown(writes.generation(), upTo)) return;
        if (unwritten(answer.check)) onLeft(seen, upTo);
        else onRead();
        onOutcome(
          { kind: "notice", text: t("skills.repos.access.changed") },
          upTo,
        );
      },
      onRefused: (text, error, { seen, generation }, overtaken) => {
        const upTo = refusedUpTo(error, generation, true);
        if (refusedAsRemoved(error))
          onRemoved({ kind: "error", text }, removedUpTo(generation));
        else if (error.code === "VERSION_MISMATCH") {
          onChanged({ kind: "error", text }, upTo, overtaken);
        } else onOutcome({ kind: "error", text }, upTo);
        if (unanswered(error)) onLeft(seen, upTo);
      },
    },
  );
  const setRef = useRepositoryWrite(
    ({
      ref,
      generation,
    }: {
      readonly ref: string;
      readonly seen: string | null;
      readonly generation: SkillRepositoryView["generation"];
    }) =>
      unwrap(
        client.PUT("/v1/workspace/skill-repositories/{id}/ref", {
          params: { path, header: sentGeneration({ generation }) },
          body: { ref },
        }),
      ) as Promise<PutSkillRepositoryRefResponse>,
    {
      moves: true,
      onStart: () => setRefError(null),
      onDone: (answer, { seen, generation }) => {
        const upTo = answeredUpTo(
          answer.repository.generation,
          generation,
          true,
        );
        // The dialog that sent it closes, whatever the page has read since.
        if (refFromNow.current === generation) setChanging(false);
        if (outgrown(writes.generation(), upTo)) return;
        if (unwritten(answer.check)) onLeft(seen, upTo);
        else onRead();
        onOutcome(
          {
            kind: "notice",
            text:
              answer.receipt_id === null
                ? t("skills.repos.refUnchanged")
                : t("skills.repos.refChanged", { ref: answer.repository.ref }),
          },
          upTo,
        );
      },
      onRefused: (text, error, { seen, generation }, overtaken) => {
        const upTo = refusedUpTo(error, generation, true);
        // Only the dialog that sent it closes or says why: one opened since,
        // on a later read, is left as it is.
        const sentHere = refFromNow.current === generation;
        // The removal closes the dialog, and what it said with it.
        if (refusedAsRemoved(error)) {
          if (sentHere) setChanging(false);
          onRemoved({ kind: "error", text }, removedUpTo(generation));
          return;
        }
        // Read before the repository moved on: said on the page, which reads
        // it again; opened again, the dialog starts from that read.
        if (error.code === "VERSION_MISMATCH") {
          if (sentHere) setChanging(false);
          onChanged({ kind: "error", text }, upTo, overtaken);
          return;
        }
        if (!unanswered(error)) {
          if (sentHere) setRefError(text);
          return;
        }
        // The ref may have changed: said on the page, where what the page
        // reads next shows, not in a form that could send it twice.
        if (sentHere) setChanging(false);
        onOutcome({ kind: "error", text }, upTo);
        onLeft(seen, upTo);
      },
    },
  );
  const removed = repository.state === "removed";
  // A call sent before the repository was removed and registered again, or
  // pointed elsewhere, holds nothing of the one shown now. A ref change may
  // itself have moved it on one.
  const checking =
    check.isPending && !outgrown(read, check.variables?.generation);
  const sentRefAt = setRef.variables?.generation;
  const changingRef =
    setRef.isPending &&
    !outgrown(read, typeof sentRefAt === "number" ? sentRefAt + 1 : sentRefAt);
  // A removal closes the dialog for good: brought back, the page does not
  // open it again by itself.
  useEffect(() => {
    if (removed) setChanging(false);
  }, [removed]);
  const sync = repository.last_sync;
  const sentAccessAt = setAccess.variables?.generation;
  const changingAccess =
    setAccess.isPending &&
    !outgrown(
      read,
      typeof sentAccessAt === "number" ? sentAccessAt + 1 : sentAccessAt,
    );
  const busy = checking || changingRef || changingAccess;
  return (
    <SettingsSection
      title={t("skills.repos.info.title")}
      rows={
        <>
          <SettingRow
            title={t("skills.repos.info.ref")}
            meta={<Code className="wrap-anywhere">{repository.ref}</Code>}
            actions={
              removed ? undefined : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={checking}
                  // While its own change is read again it stays in the tab
                  // order, for the dialog that just closed hands it the
                  // focus; it does not open on a ref the page has not
                  // read yet.
                  aria-disabled={changingRef || undefined}
                  onClick={(event) => {
                    if (changingRef) return;
                    setRefError(null);
                    setOpener(event.currentTarget);
                    setRefFrom(repository.generation);
                    setChanging(true);
                  }}
                >
                  {t("skills.repos.info.changeRef")}
                </Button>
              )
            }
          />
          <SettingRow
            title={t("skills.repos.info.commit")}
            meta={
              repository.last_commit === null ? (
                t("skills.repos.info.noCommit")
              ) : (
                <Code title={repository.last_commit}>
                  {digestShort(repository.last_commit)}
                </Code>
              )
            }
          />
          <SettingRow
            title={t("skills.repos.info.access")}
            meta={t(ACCESS_LABEL[repository.access])}
          />
          <SettingRow
            title={t("skills.repos.info.license")}
            meta={repository.license ?? t("skills.repos.info.noLicense")}
          />
          <SettingRow
            title={t("skills.repos.info.discovery")}
            meta={discoveryText(t, repository)}
          />
          <SettingRow
            title={t("skills.repos.info.usage")}
            meta={usageText(t, usage, usage.data, (use) =>
              t("skills.repos.usageValue", {
                agents: use.agents,
                sessions: use.sessions,
              }),
            )}
          />
          <SettingRow
            title={t("skills.repos.info.lastSync")}
            meta={
              sync === null ? (
                t("skills.repos.neverSynced")
              ) : (
                <Text as="span" variant="meta" className="wrap-anywhere">
                  <RelativeTime value={sync.at} locale={locale} now={readAt} />
                  {" · "}
                  {syncText(t, sync, locale)}
                </Text>
              )
            }
            actions={
              removed ? undefined : (
                <Button
                  type="button"
                  variant="outline"
                  // Held, not disabled: a disabled button drops the focus a
                  // keyboard press gave it, and nothing hands it back.
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy)
                      check.mutate({
                        seen: lastSyncAt(repository),
                        generation: repository.generation,
                      });
                  }}
                >
                  {checking
                    ? t("skills.repos.info.checking")
                    : t("skills.repos.info.checkNow")}
                </Button>
              )
            }
          />
        </>
      }
    >
      <OutcomeLine outcome={outcome} live />
      <OutcomeLine outcome={also} />
      <OutcomeLine outcome={moved} live />
      {removed ? (
        <Alert variant="amber" role="status">
          <AlertDescription>{t("skills.repos.removedNotice")}</AlertDescription>
        </Alert>
      ) : sync !== null && sync.result !== "listed" ? (
        <Alert variant={syncAlertOf(t, sync, locale).tone} role="status">
          <AlertDescription>
            {syncAlertOf(t, sync, locale).text}
            {sync.result === "access_lost" ? <RepositoryInstallHelp /> : null}
            {sync.result === "access_changed" ? (
              <div className="mt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy)
                      setAccess.mutate({
                        seen: lastSyncAt(repository),
                        generation: repository.generation,
                      });
                  }}
                >
                  {changingAccess
                    ? t("skills.repos.access.pending")
                    : t("skills.repos.access.read")}
                </Button>
              </div>
            ) : null}
            {issueReasons(t, sync.issues).map((reason) => (
              <Text
                key={[reason.text, ...reason.details].join("|")}
                as="span"
                variant="meta"
                className="wrap-anywhere block"
              >
                {[reason.text, ...reason.details].join(" ")}
              </Text>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}
      <FormDialog
        // A repository removed meanwhile has no ref to change.
        open={changing && !removed}
        opener={opener}
        onOpenChange={setChanging}
        pending={changingRef}
        title={t("skills.repos.refDialog.title")}
        description={t("skills.repos.refDialog.description")}
        error={refError}
        submitLabel={t("skills.repos.refDialog.submit")}
        pendingLabel={t("skills.repos.refDialog.pending")}
        onSubmit={(form) => {
          const ref = String(form.get("ref")).trim();
          // The field's pattern says so before this; the API refuses the
          // empty ref that spaces trim to.
          if (ref !== "")
            setRef.mutate({
              ref,
              seen: lastSyncAt(repository),
              generation: refFrom,
            });
        }}
      >
        <Field>
          <FieldLabel>{t("skills.repos.addDialog.ref")}</FieldLabel>
          <Input
            name="ref"
            required
            pattern="[\s\S]*\S[\s\S]*"
            maxLength={255}
            defaultValue={repository.ref}
            autoComplete="off"
            spellCheck={false}
          />
          <FieldDescription>
            {t("skills.repos.refDialog.refHint")}
          </FieldDescription>
        </Field>
      </FormDialog>
    </SettingsSection>
  );
}

/** Not read yet, or its last read failed: no name it gives can be told. */
const libraryUnread = (read: UseQueryResult<unknown>) =>
  read.data === undefined || read.isError;

/**
 * What a version is called: the name the library registered it by. Without
 * the library, a directory whose SKILL.md was renamed would go by its new
 * name, so the directory says which skill it is.
 */
function versionName(
  t: Translate,
  skill: SkillRepositorySkillView,
  versionId: string | null,
  names: ReadonlyMap<string, string>,
  unread: boolean,
): string {
  const path = skill.path === "" ? t("skills.repos.skills.root") : skill.path;
  if (versionId === null) return skill.name ?? path;
  return (
    names.get(versionId) ??
    (unread
      ? t("skills.repos.skills.unreadName", { path })
      : (skill.name ?? path))
  );
}

type Flip = {
  readonly skill: SkillRepositorySkillView;
  /** The name the switch was decided under, which what it says keeps. */
  readonly name: string;
  readonly enabled: boolean;
  readonly seen: string | null;
  /** The one the person decided on, kept while a dialog asks. */
  readonly generation: SkillRepositoryView["generation"];
};

/**
 * A dialog's skill as it stands, which its result is named by; once its
 * SKILL.md was renamed, as asked, which confirming refuses.
 */
const asStands = (
  asked: SkillRepositorySkillView,
  rows: readonly SkillRepositorySkillView[],
) =>
  rows.find((item) => item.id === asked.id && item.name === asked.name) ??
  asked;

function RepositorySkills({
  repository,
  skills,
  usage,
  titleRef,
  onRemoved,
  onChanged,
  onRead,
  onLeft,
  read,
}: {
  readonly repository: SkillRepositoryView;
  readonly skills: SkillRepositoryDetail["skills"];
  readonly usage: Usage;
  readonly titleRef: RefObject<HTMLHeadingElement | null>;
  /** What the page says once it reads the repository removed. */
  readonly onRemoved: (outcome: Outcome, upTo?: number) => void;
  /** The repository moved on: said once for the page, whichever call saw it. */
  readonly onChanged: (
    outcome: Outcome,
    upTo?: number,
    overtaken?: boolean,
  ) => void;
  readonly onRead: () => void;
  readonly onLeft: (seen: string | null, upTo: number | undefined) => void;
  /** The latest generation the page has read. */
  readonly read: number | undefined;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const writes = useContext(RepositoryWrites);
  const [outcome, setOutcome] = useState<Told | null>(null);
  // Each switch waits on its own call, by the generation it was sent at;
  // several can be in flight.
  const [busy, setBusy] = useState<
    ReadonlyMap<string, SkillRepositoryView["generation"]>
  >(() => new Map());
  const [asking, setAsking] = useState<{
    readonly skill: SkillRepositorySkillView;
    readonly enabled: boolean;
    readonly open: boolean;
    readonly generation: SkillRepositoryView["generation"];
  } | null>(null);
  const flip = useRepositoryWrite(
    ({ skill, enabled, generation }: Flip) =>
      unwrap(
        client.PUT(
          "/v1/workspace/skill-repositories/{id}/skills/{skill_id}/switch",
          {
            params: {
              path: { id: repository.id, skill_id: skill.id },
              header: sentGeneration({ generation }),
            },
            body: { enabled },
          },
        ),
      ) as Promise<PutSkillRepositorySkillSwitchResponse>,
    {
      onStart: ({ skill, generation }) => {
        setOutcome(null);
        setBusy((ids) => new Map(ids).set(skill.id, generation));
        onRead();
      },
      onDone: (answer, { skill, name, enabled, seen, generation }) => {
        const upTo = answeredUpTo(answer.repository.generation, generation);
        // A skill with a version shows `on` while its new check is still
        // to write: no row says that one is running.
        const row = answer.skills.find((item) => item.id === skill.id);
        if (unwritten(answer.check) && row && !isChecking(row))
          onLeft(seen, upTo);
        // Said with the removal: brought back, the repository is not
        // still called removed here.
        const said = flipOutcome(t, answer, skill, enabled, name);
        // The agents it was taken from lost it whatever the repository came
        // to since: that is said without the generation's words.
        const detached: Outcome | undefined =
          enabled && answer.detached_agents?.length
            ? {
                kind: "notice",
                text: t("skills.repos.switch.detached", {
                  count: answer.detached_agents.length,
                }),
              }
            : undefined;
        if (answer.repository.state === "removed")
          onRemoved(
            said,
            answer.repository.generation ?? removedUpTo(generation),
          );
        else if (!removedNow.current && !outgrown(writes.generation(), upTo))
          setOutcome({
            outcome: said,
            upTo,
            beyond: detached && { outcome: detached, skillId: skill.id },
          });
        else if (!removedNow.current && detached)
          setOutcome({ outcome: detached });
      },
      onRefused: (text, error, { enabled, seen, generation }, overtaken) => {
        const upTo = refusedUpTo(error, generation);
        if (refusedAsRemoved(error))
          onRemoved({ kind: "error", text }, removedUpTo(generation));
        else if (error.code === "VERSION_MISMATCH") {
          onChanged({ kind: "error", text }, upTo, overtaken);
        } else if (!removedNow.current && !outgrown(writes.generation(), upTo))
          setOutcome({ outcome: { kind: "error", text }, upTo });
        if (enabled && unanswered(error)) onLeft(seen, upTo);
      },
      onEnd: ({ skill, generation }) => {
        // Only its own hold: one sent since, at a later generation, stays.
        setBusy((ids) => {
          if (!ids.has(skill.id) || ids.get(skill.id) !== generation)
            return ids;
          const left = new Map(ids);
          left.delete(skill.id);
          return left;
        });
        // Only the dialog that sent it: one opened since on a later read
        // stays open.
        setAsking((asked) =>
          asked?.skill.id === skill.id && asked.generation === generation
            ? { ...asked, open: false }
            : asked,
        );
      },
    },
  );
  const removed = repository.state === "removed";
  // Brought back, what was said before the removal is not said again.
  const removedNow = useRef(removed);
  removedNow.current = removed;
  // A switch sent before the repository was removed and registered again
  // holds nothing of the one shown now.
  const held = (skill: SkillRepositorySkillView) =>
    busy.has(skill.id) && !outgrown(read, busy.get(skill.id));
  useEffect(() => {
    if (!removed) return;
    setAsking(null);
    setOutcome(null);
  }, [removed]);
  // The library's name for each version: a skill switched off or withdrawn
  // is not there, and a directory whose SKILL.md was renamed keeps its
  // versions under the name they were registered by.
  const libraryRead = useQuery(skillsQuery(client));
  const library = libraryRead.data;
  const libraryName = new Map<string, string>();
  for (const item of library?.items ?? [])
    for (const version of item.versions) libraryName.set(version.id, item.name);
  // A directory renamed after its version keeps that version's name, which
  // is what a switch withdraws.
  const registeredName = (skill: SkillRepositorySkillView) =>
    versionName(
      t,
      skill,
      skill.current_version_id,
      libraryName,
      libraryUnread(libraryRead),
    );
  const linkable = (skill: SkillRepositorySkillView) =>
    !removed && skill.enabled && skill.current_version_id !== null
      ? libraryName.get(skill.current_version_id)
      : undefined;
  // A version the page read after the library: the library is read again,
  // once for each set of them.
  const unseen =
    library === undefined
      ? ""
      : skills
          .filter(
            (skill) =>
              !removed &&
              skill.enabled &&
              skill.current_version_id !== null &&
              !libraryName.has(skill.current_version_id),
          )
          .map((skill) => skill.current_version_id)
          .sort()
          .join(",");
  const askedFor = useRef("");
  // After a read in flight, not over it: a write waits on that one.
  const libraryFetching = libraryRead.isFetching;
  useEffect(() => {
    // Once none is missing, a version missing again is asked about again.
    if (unseen === "") {
      askedFor.current = "";
      return;
    }
    if (libraryFetching || askedFor.current === unseen) return;
    const queryKey = skillsKey(client);
    // Out since this render: its answer is weighed when it lands.
    if (cache.isFetching({ queryKey, exact: true })) return;
    askedFor.current = unseen;
    void cache.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
  }, [libraryFetching, unseen, cache, client]);
  // Likewise a directory the last count did not have.
  const countRead = usage.isSuccess && !usage.isFetching;
  const uncounted = countRead
    ? skills
        .filter(
          (skill) =>
            !usage.data.skills.some((item) => item.skill_id === skill.id),
        )
        .map((skill) => skill.id)
        .sort()
        .join(",")
    : "";
  const countedFor = useRef("");
  useEffect(() => {
    if (uncounted === "") {
      if (countRead) countedFor.current = "";
      return;
    }
    if (countedFor.current === uncounted) return;
    const queryKey = skillRepositoryUsageKey(client, repository.id);
    if (cache.isFetching({ queryKey, exact: true })) return;
    countedFor.current = uncounted;
    void cache.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
  }, [uncounted, countRead, cache, client, repository.id]);
  const seen = lastSyncAt(repository);
  // A read the last render may not have shown yet can change the row under
  // a click or an open dialog: a SKILL.md renamed in the same directory
  // keeps the id, so the call would go to a skill the screen does not name.
  // `named`: what the dialog that asked showed, which its result keeps.
  const rowAtClick = (
    shown: SkillRepositorySkillView,
    enabled: boolean,
    generation: SkillRepositoryView["generation"],
    named?: string,
  ): Flip | null => {
    const read = cache.getQueryData<SkillRepositoryDetail>(
      skillRepositoryKey(client, repository.id),
    );
    const now = (read?.skills ?? skills).find((item) => item.id === shown.id);
    if (
      read?.repository.state === "removed" ||
      now === undefined ||
      now.name !== shown.name ||
      now.enabled === enabled ||
      (enabled && switchLocked(now))
    ) {
      setOutcome({
        outcome: {
          kind: "error",
          text: t("skills.repos.switch.changed", {
            name:
              named ?? registeredName(asStands(shown, read?.skills ?? skills)),
          }),
        },
        upTo: (read?.repository ?? repository).generation,
      });
      return null;
    }
    return {
      skill: now,
      name: named ?? registeredName(now),
      enabled,
      seen: read ? lastSyncAt(read.repository) : seen,
      generation,
    };
  };
  const sectionId = useId();
  // The count as the cache holds it at the click: one being read again
  // since the last render is not known.
  const usageAtClick = (skill: SkillRepositorySkillView) => {
    const read = cache.getQueryState<SkillRepositoryUsage>(
      skillRepositoryUsageKey(client, repository.id),
    );
    return read?.status === "success" && read.fetchStatus === "idle"
      ? read.data?.skills.find((item) => item.skill_id === skill.id)
      : undefined;
  };
  const askedName = asking
    ? registeredName(asStands(asking.skill, skills))
    : undefined;
  const grouped = skillGroups(repository, skills);
  // Rows that read one name, or none, are told apart by their directory.
  const named = new Map<string, number>();
  for (const { name } of skills)
    if (name !== null) named.set(name, (named.get(name) ?? 0) + 1);
  return (
    <SettingsSection
      id={sectionId}
      tabIndex={-1}
      title={t("skills.repos.skills.title")}
      description={t("skills.repos.skills.description")}
    >
      {/* Removed, the notice above says what became of every skill. */}
      <OutcomeLine
        outcome={
          removed || outcome === null
            ? null
            : outgrown(read, outcome.upTo)
              ? outcome.beyond &&
                skills.some(
                  (item) =>
                    item.id === outcome.beyond?.skillId &&
                    item.enabled &&
                    item.present,
                )
                ? outcome.beyond.outcome
                : null
              : outcome.outcome
        }
        live
      />
      {skills.length === 0 ? (
        <EmptyState framed title={t("skills.repos.skills.empty")} />
      ) : (
        grouped.groups.map((group, index) => {
          // A marketplace listing heads each plugin's skills; the ones its
          // file no longer names come last.
          const heading = !grouped.marketplace
            ? null
            : (group.plugin ?? t("skills.repos.plugins.unlisted"));
          return (
            <div
              // Two plugins may share a name.
              key={`${index}:${group.plugin ?? ""}`}
              className="flex flex-col gap-2"
            >
              {heading === null ? null : (
                <Heading level={3} className="wrap-anywhere">
                  {heading}
                </Heading>
              )}
              <TableContainer
                label={heading ?? t("skills.repos.skills.title")}
                framed
              >
                <Table
                  aria-label={heading ?? t("skills.repos.skills.title")}
                  stackOnPhone
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col" ratio={1.2}>
                        {t("skills.repos.skills.column.skill")}
                      </TableHead>
                      <TableHead scope="col" ratio={0.8}>
                        {t("skills.repos.skills.column.content")}
                      </TableHead>
                      <TableHead scope="col" ratio={1.3}>
                        {t("skills.repos.skills.column.status")}
                      </TableHead>
                      <TableHead scope="col" ratio={0} variant="switch">
                        {t("skills.repos.skills.column.use")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {group.skills.map((skill) => (
                      <SkillRow
                        key={skill.id}
                        skill={skill}
                        removed={removed}
                        busy={held(skill)}
                        ambiguous={
                          skill.name === null ||
                          (named.get(skill.name) ?? 0) > 1
                        }
                        libraryName={linkable(skill)}
                        onLockedFocus={() =>
                          document.getElementById(sectionId)?.focus()
                        }
                        onFlip={(enabled) => {
                          const flipping = rowAtClick(
                            skill,
                            enabled,
                            repository.generation,
                          );
                          if (flipping === null) return;
                          // Only a skill agents can have been given is confirmed: off,
                          // it leaves their new sessions; on, it comes back to the
                          // agents still attached to it. An agent's pin keeps one
                          // with no current version a new attachment takes, so
                          // its count asks too, and not knowing it does.
                          const use = usageAtClick(flipping.skill);
                          if (
                            use === undefined ||
                            use.agents > 0 ||
                            (!enabled &&
                              flipping.skill.current_version_id !== null)
                          )
                            setAsking({
                              skill: flipping.skill,
                              enabled,
                              open: true,
                              generation: flipping.generation,
                            });
                          else flip.mutate(flipping);
                        }}
                      />
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </div>
          );
        })
      )}
      {grouped.external.length === 0 ? null : (
        <Text variant="sub" className="wrap-anywhere">
          {t("skills.repos.plugins.external", {
            names: grouped.external.join(", "),
          })}
        </Text>
      )}
      <ConfirmDialog
        open={!removed && asking?.open === true}
        onOpenChange={(open) =>
          setAsking((asked) => (asked ? { ...asked, open } : asked))
        }
        title={t(
          asking?.enabled
            ? "skills.repos.onDialog.title"
            : "skills.repos.offDialog.title",
        )}
        consequence={
          asking === null ? null : asking.enabled ? (
            <OnConsequence use={usageNow(usage, asking.skill)} usage={usage} />
          ) : (
            <>
              {t("skills.repos.offDialog.consequence")}
              <span className="mt-2 block">
                {usageText(t, usage, usageOf(usage, asking.skill), (use) =>
                  t("skills.repos.usage.off", {
                    agents: use.agents,
                    sessions: use.sessions,
                  }),
                )}
              </span>
            </>
          )
        }
        target={askedName}
        confirmLabel={t(
          asking?.enabled
            ? "skills.repos.onDialog.confirm"
            : "skills.repos.offDialog.confirm",
        )}
        cancelLabel={t("common.cancel")}
        // A switch its write locked cannot take the keyboard back; a removal
        // that closed the dialog hands it to the title, as the page does.
        fallbackFocus={() =>
          removed ? titleRef.current : document.getElementById(sectionId)
        }
        // Its own call out, the dialog that sent it does not send again,
        // whatever the page has read since.
        busy={
          asking !== null &&
          (held(asking.skill) ||
            (busy.has(asking.skill.id) &&
              busy.get(asking.skill.id) === asking.generation))
        }
        onConfirm={() => {
          if (!asking) return;
          const flipping = rowAtClick(
            asking.skill,
            asking.enabled,
            asking.generation,
            askedName,
          );
          if (flipping === null) setAsking({ ...asking, open: false });
          else flip.mutate(flipping);
        }}
      />
    </SettingsSection>
  );
}

// Off stays possible whatever keeps a skill from being switched on.
const switchLocked = (skill: SkillRepositorySkillView) =>
  !skill.enabled &&
  (skill.status === "unavailable" ||
    skill.status === "conflict" ||
    !skill.present);

/**
 * What a switch came to, in no more words than the answer bears out. A skill
 * with a version from before shows `on` whatever its new check found, or
 * before that check has written: the answer's `check` and the row's last
 * check say which.
 */
function flipOutcome(
  t: Translate,
  answer: PutSkillRepositorySkillSwitchResponse,
  asked: SkillRepositorySkillView,
  enabled: boolean,
  name: string,
): Outcome {
  const skill = answer.skills.find((item) => item.id === asked.id) ?? asked;
  // Turning it on moved the skill here: the agents it was taken from need it
  // given again, whatever the check said.
  const detached = answer.detached_agents?.length ?? 0;
  const moved =
    enabled && detached > 0
      ? ` ${t("skills.repos.switch.detached", { count: detached })}`
      : "";
  const notice = (key: MessageKey): Outcome => ({
    kind: "notice",
    text: t(key, { name }) + moved,
  });
  const error = (key: MessageKey): Outcome => ({
    kind: "error",
    text: t(key, { name }) + moved,
  });
  // Switched on again by another call before the answer read the row.
  if (!enabled)
    return notice(
      answer.repository.state !== "removed" &&
        answer.skills.find((item) => item.id === asked.id)?.enabled === true
        ? "skills.repos.switch.offTurnedOn"
        : "skills.repos.switch.off",
    );
  if (answer.repository.state === "removed")
    return error("skills.repos.refused.repository_removed");
  // Off again: by its check, whose reason the row keeps, or by someone else.
  if (!skill.enabled) {
    // A name SKILL.md changed to may be taken too; what turned the switch
    // off is still the change.
    const renamed = skill.last_check?.issues.some(
      (issue) => issue.code === "name_changed",
    );
    return error(
      !renamed &&
        (skill.status === "conflict" ||
          skill.last_check?.result === "name_conflict")
        ? "skills.repos.switch.onConflict"
        : "skills.repos.switch.onTurnedOff",
    );
  }
  if (answer.check === "running")
    return notice("skills.repos.switch.onRunning");
  switch (skill.status) {
    case "on":
      // Queued or taken over, the check has not written for this skill yet.
      if (unwritten(answer.check) || skill.last_check === null)
        return notice("skills.repos.switch.onKept");
      return notice(
        skill.last_check.result !== "passed"
          ? "skills.repos.switch.onHeld"
          : skill.pending_version !== null
            ? "skills.repos.switch.onWithPending"
            : "skills.repos.switch.on",
      );
    case "awaiting_approval":
      // A refused one shows no Review button: the card says why.
      return notice(
        skill.pending_version?.refusal
          ? "skills.repos.switch.onAwaitingRefused"
          : "skills.repos.switch.onAwaiting",
      );
    case "failed":
      return error("skills.repos.switch.onFailed");
    case "checking":
      // A check that ended without one for this skill did not read the
      // repository; the last check says why.
      return answer.check === "checked"
        ? error("skills.repos.switch.onUnchecked")
        : notice("skills.repos.switch.onChecking");
    default:
      return error("skills.repos.switch.onTurnedOff");
  }
}

function OnConsequence({
  use,
  usage,
}: {
  readonly use: Use | undefined;
  readonly usage: Usage;
}) {
  const { t } = useI18n();
  if (use !== undefined)
    return t("skills.repos.onDialog.consequence", { count: use.agents });
  return (
    <>
      {t("skills.repos.onDialog.unknown")}
      <span className="mt-2 block">{usageText(t, usage, use, () => "")}</span>
    </>
  );
}

function SkillRow({
  skill,
  removed,
  busy,
  ambiguous,
  libraryName,
  onFlip,
  onLockedFocus,
}: {
  readonly skill: SkillRepositorySkillView;
  readonly removed: boolean;
  readonly busy: boolean;
  readonly ambiguous: boolean;
  /** The library's name of its current version; undefined when not there. */
  readonly libraryName: string | undefined;
  readonly onFlip: (enabled: boolean) => void;
  /** Where the keyboard goes when this switch locks under it. */
  readonly onLockedFocus: () => void;
}) {
  const { t, locale } = useI18n();
  const reasonsId = useId();
  const name = skill.name ?? t("skills.repos.skills.unnamed");
  const path = skill.path === "" ? t("skills.repos.skills.root") : skill.path;
  // Removed, the repository's skills are withdrawn whatever their switches
  // say; bringing it back starts every one off.
  const reasons = removed ? [] : skillReasons(t, skill);
  const warnings =
    !removed && skill.enabled && skill.last_check && !checkOfOtherVersion(skill)
      ? skill.last_check.warnings
      : [];
  const locked = removed || switchLocked(skill);
  // Locked by what a read brought, the switch lets go of the keyboard; a
  // removal hands it to the title instead.
  const switchRef = useRef<HTMLButtonElement>(null);
  // The name link holding the focus, when a read takes the link away: the
  // row's switch takes it, or the section when that is locked too.
  const linkFocused = useRef(false);
  const linked = libraryName !== undefined;
  const wasLinked = useRef(linked);
  useEffect(() => {
    const before = wasLinked.current;
    wasLinked.current = linked;
    if (!before || linked || !linkFocused.current) return;
    linkFocused.current = false;
    // Taken by a removal, the page hands it to the title.
    if (removed) return;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused.isConnected)
      return;
    const own = switchRef.current;
    if (own && !own.disabled) own.focus();
    else onLockedFocus();
  }, [linked, removed, onLockedFocus]);
  const lockedHere = locked && !removed;
  const switchHeld = useRef(false);
  const wasLocked = useRef(lockedHere);
  useEffect(() => {
    const before = wasLocked.current;
    wasLocked.current = lockedHere;
    if (before || !lockedHere || !switchHeld.current) return;
    switchHeld.current = false;
    // Only the keyboard this switch held: focus another control took, or
    // one another effect handed on, stays.
    const focused = document.activeElement;
    if (
      focused === switchRef.current ||
      focused === null ||
      focused === document.body ||
      !focused.isConnected
    )
      onLockedFocus();
  }, [lockedHere, onLockedFocus]);
  return (
    <TableRow className={PHONE_ROW}>
      <TableCell className={TOP}>
        <div className="flex min-w-0 flex-col items-start gap-[var(--werft-row-line-gap)]">
          {libraryName !== undefined ? (
            <TextLink asChild variant="table" className="wrap-anywhere">
              <Link
                to="/settings/workspace/skills/$name"
                params={{ name: libraryName }}
                onFocus={() => {
                  linkFocused.current = true;
                }}
                onBlur={(event) => {
                  // Taken away, the link may blur with nowhere to go.
                  if (event.relatedTarget !== null) linkFocused.current = false;
                }}
              >
                {libraryName}
              </Link>
            </TextLink>
          ) : (
            <Text as="span" weight="medium" className="wrap-anywhere">
              {name}
            </Text>
          )}
          {libraryName === undefined || libraryName === name ? null : (
            <Text as="span" variant="meta" className="wrap-anywhere">
              {t("skills.repos.skills.listedAs", { name })}
            </Text>
          )}
          <Code className="wrap-anywhere">{path}</Code>
          {skill.description ? (
            <Text
              as="span"
              variant="meta"
              className="line-clamp-2 wrap-anywhere"
              title={skill.description}
            >
              {skill.description}
            </Text>
          ) : null}
        </div>
      </TableCell>
      <TableCell
        keepOnPhone
        className={TOP}
        data-label={t("skills.repos.skills.column.content")}
      >
        <div className="flex min-w-0 flex-col items-start gap-[var(--werft-row-line-gap)]">
          <Text as="span" variant="meta" className="wrap-anywhere">
            {skill.license
              ? t("skills.repos.skills.license", { license: skill.license })
              : t("skills.repos.skills.noLicense")}
          </Text>
          <Text as="span" variant="meta">
            {t("skills.repos.skills.files", {
              count: skill.file_count,
              size: formatBytes(skill.size_bytes, locale),
            })}
          </Text>
          {skill.has_scripts ? (
            <Text as="span" variant="meta">
              {t("skills.repos.skills.scripts")}
            </Text>
          ) : null}
        </div>
      </TableCell>
      <TableCell
        keepOnPhone
        className={TOP}
        data-label={t("skills.repos.skills.column.status")}
      >
        <div className="flex min-w-0 flex-col items-start gap-[var(--werft-row-line-gap)]">
          {removed ? (
            <Badge variant="gray">{t("skills.repos.status.withdrawn")}</Badge>
          ) : (
            <div className="flex flex-wrap gap-1">
              <Badge variant={STATUS_BADGE[skill.status]}>
                {t(STATUS_LABEL[skill.status])}
              </Badge>
              {updateHeld(skill) ? (
                <Badge variant="amber">
                  {t("skills.repos.tag.updateHeld")}
                </Badge>
              ) : null}
              {skill.present ? null : (
                <Badge variant="amber">{t("skills.repos.tag.gone")}</Badge>
              )}
            </div>
          )}
          {reasons.length > 0 ? (
            <ul
              id={reasonsId}
              className="m-0 flex list-none flex-col gap-[var(--werft-row-line-gap)] p-0"
            >
              {reasons.map((reason) => (
                <li key={[reason.text, ...reason.details].join("|")}>
                  <Text as="span" variant="meta" className="wrap-anywhere">
                    {reason.text}
                  </Text>
                  {reason.details.map((detail) => (
                    <Code key={detail} className="wrap-anywhere block">
                      {detail}
                    </Code>
                  ))}
                </li>
              ))}
            </ul>
          ) : null}
          {warnings.length > 0 ? (
            <Text as="span" variant="meta" className="wrap-anywhere">
              {t("skills.repos.skills.warnings", {
                count: warnings.length,
                rules: warnings
                  .map((finding) => gateRuleText(t, finding.rule))
                  .join(", "),
              })}
            </Text>
          ) : null}
        </div>
      </TableCell>
      <TableCell
        keepOnPhone
        variant="switch"
        className={TOP}
        data-label={t("skills.repos.skills.column.use")}
      >
        <Switch
          ref={switchRef}
          aria-label={ambiguous ? `${name} (${path})` : name}
          aria-describedby={reasons.length > 0 ? reasonsId : undefined}
          aria-disabled={busy || undefined}
          checked={skill.enabled && !removed}
          disabled={locked}
          onFocus={() => {
            switchHeld.current = true;
          }}
          onBlur={(event) => {
            // Disabled under the focus, a switch may blur with nowhere to go;
            // one still enabled was left for the page.
            if (event.relatedTarget !== null || !event.currentTarget.disabled)
              switchHeld.current = false;
          }}
          onCheckedChange={(next) => {
            // A click that leaves the focus where it was (Safari's, a
            // script's) still makes this the switch a dialog hands it back to.
            switchRef.current?.focus();
            if (!busy) onFlip(next);
          }}
        />
      </TableCell>
    </TableRow>
  );
}

type Approving = {
  readonly skill: SkillRepositorySkillView;
  readonly pending: SkillRepositoryPendingVersionView;
  /** The name the version was shown under. */
  readonly name: string;
};

// GitHub's own address only; a link that runs script never reaches the page.
const compareUrl = (url: string | null) =>
  url?.startsWith("https://github.com/") ? url : null;

/**
 * What the check measured the version from, and the current version it
 * replaces when that is not the same one: a lower version waiting again
 * replaces a higher current.
 */
function ApprovalBaseline({
  pending,
}: {
  readonly pending: SkillRepositoryPendingVersionView;
}) {
  const { t } = useI18n();
  // An api from before the field answers without it.
  const current = pending.current ?? null;
  const replaces =
    current !== null && current.version_id !== pending.baseline?.version_id;
  return (
    <>
      <Text as="span" variant="meta">
        {pending.baseline !== null
          ? t("skills.repos.approval.since", {
              version: pending.baseline.version,
            })
          : replaces
            ? t("skills.repos.approval.whole")
            : t("skills.repos.approval.first")}
      </Text>
      {replaces ? (
        <Text as="span" variant="meta">
          {t("skills.repos.approval.replaces", { version: current.version })}
        </Text>
      ) : null}
    </>
  );
}

/** What the automatic check found in what changed, as the manager reads it. */
function ApprovalFindings({
  pending,
}: {
  readonly pending: SkillRepositoryPendingVersionView;
}) {
  const { t } = useI18n();
  const findings = [...pending.notices, ...pending.warnings];
  if (findings.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("skills.repos.approval.noFindings")}
      </Text>
    );
  return (
    <ul className="m-0 flex list-none flex-col gap-[var(--werft-row-line-gap)] p-0">
      {findings.map((finding, index) => (
        <li key={`${finding.rule}-${index}`}>
          <Text as="span" variant="meta" className="wrap-anywhere">
            {noticeFindingText(t, finding)}
          </Text>
        </li>
      ))}
    </ul>
  );
}

/**
 * Versions the automatic check passed that wait for a manager's approval;
 * held-back updates and failures stay in the skills table.
 */
function RepositoryApprovals({
  skills,
}: {
  readonly skills: SkillRepositoryDetail["skills"];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const sectionId = useId();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirming, setConfirming] = useState<Approving | null>(null);
  const pathOf = (skill: SkillRepositorySkillView) =>
    skill.path === "" ? t("skills.repos.skills.root") : skill.path;
  const named = skills.flatMap((skill) => {
    const pending = awaitingApproval(skill);
    return pending
      ? [{ skill, pending, name: skill.name ?? pathOf(skill) }]
      : [];
  });
  // Two directories under one name tell themselves apart by their paths.
  const open = named.map((row) =>
    named.filter((other) => other.name === row.name).length > 1
      ? { ...row, name: `${row.name} (${pathOf(row.skill)})` }
      : row,
  );
  const approve = useMutation<SkillVersionChangeResponse, ApiError, Approving>({
    mutationFn: ({ pending }) =>
      unwrap(
        client.POST("/v1/workspace/skills/versions/{id}/review", {
          params: { path: { id: pending.version_id } },
          // The check shown: one run since refuses, instead of approving
          // what nobody saw.
          body: {
            decision: "approved",
            ...(pending.checked_at === null
              ? {}
              : { checked_at: pending.checked_at }),
          },
        }),
      ) as Promise<SkillVersionChangeResponse>,
    onMutate: () => setOutcome(null),
    onSuccess: (_answer, { name, pending }) =>
      setOutcome({
        kind: "notice",
        text: t("skills.repos.approval.approved", {
          name,
          version: pending.version,
        }),
      }),
    onError: (error) =>
      setOutcome({ kind: "error", text: skillRefusalText(t, error, role) }),
    // The repository says what waits now, and the library's count with it.
    onSettled: () =>
      Promise.all([
        cache.invalidateQueries({ queryKey: skillRepositoriesKey(client) }),
        cache.invalidateQueries({ queryKey: skillsKey(client) }),
      ]).then(() => setConfirming(null)),
  });
  if (open.length === 0 && outcome === null) return null;
  const shown = confirming?.pending;
  const shownCompare = shown ? compareUrl(shown.compare_url) : null;
  return (
    <SettingsSection
      id={sectionId}
      tabIndex={-1}
      title={t("skills.repos.approvals.title")}
      description={t("skills.repos.approvals.description")}
    >
      <OutcomeLine outcome={outcome} live />
      {open.length === 0 ? null : (
        <ul
          className="m-0 flex list-none flex-col gap-3 p-0"
          aria-label={t("skills.repos.approvals.title")}
        >
          {open.map((row) => {
            const { skill, pending, name } = row;
            const compare = compareUrl(pending.compare_url);
            return (
              <li
                key={skill.id}
                className="flex flex-col items-start gap-2 rounded-card border bg-card p-4"
              >
                <Text as="span" weight="medium" className="wrap-anywhere">
                  {t("skills.repos.approval.title", {
                    name,
                    version: pending.version,
                  })}
                </Text>
                <ApprovalBaseline pending={pending} />
                <ApprovalFindings pending={pending} />
                {pending.refusal === null ? null : (
                  <Alert variant="amber" role="status">
                    <AlertDescription>
                      {t(APPROVAL_REFUSAL[pending.refusal])}
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  {pending.refusal === null ? (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={t("skills.repos.approval.reviewFor", {
                        name,
                        version: pending.version,
                      })}
                      disabled={approve.isPending}
                      onClick={() => setConfirming(row)}
                    >
                      {t("skills.repos.approval.review")}
                    </Button>
                  ) : null}
                  {compare === null ? null : (
                    <TextLink
                      href={compare}
                      target="_blank"
                      newTabLabel={t("github.newTab")}
                    >
                      {t("skills.repos.approval.compare")}
                    </TextLink>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next && !approve.isPending) setConfirming(null);
        }}
        title={
          confirming
            ? t("skills.repos.approval.dialogTitle", {
                name: confirming.name,
                version: confirming.pending.version,
              })
            : ""
        }
        consequence={t("skills.repos.approval.dialogConsequence")}
        confirmLabel={
          approve.isPending
            ? t("skills.repos.approval.approving")
            : t("skills.repos.approval.confirm")
        }
        cancelLabel={t("common.cancel")}
        busy={approve.isPending}
        // Approved, the row and its button go; the section takes the focus.
        fallbackFocus={() => document.getElementById(sectionId)}
        onConfirm={() => {
          if (confirming) approve.mutate(confirming);
        }}
      >
        {shown ? (
          <div className="flex flex-col gap-2">
            <ApprovalBaseline pending={shown} />
            <ApprovalFindings pending={shown} />
            {shownCompare === null ? null : (
              <TextLink
                href={shownCompare}
                target="_blank"
                newTabLabel={t("github.newTab")}
              >
                {t("skills.repos.approval.compare")}
              </TextLink>
            )}
          </div>
        ) : null}
      </ConfirmDialog>
    </SettingsSection>
  );
}

function RemoveRepository({
  repository,
  usage,
  enabled,
  onOutcome,
  read,
  revived,
}: {
  readonly repository: SkillRepositoryView;
  readonly usage: Usage;
  readonly enabled: number;
  /**
   * `guessed`: an answer that shows no generation, taken as one past, or
   * none at all: which generation it removed is not known.
   */
  readonly onOutcome: (
    outcome: Outcome | null,
    upTo?: number,
    guessed?: boolean,
    revived?: number,
  ) => void;
  /** The latest generation the page has read. */
  readonly read: number | undefined;
  /** How often the page has read the repository back after reading it removed. */
  readonly revived: () => number;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [confirming, setConfirming] = useState(false);
  const id: SkillRepositoryId = repository.id;
  const remove = useRepositoryWrite(
    (_: {
      readonly generation: number | undefined;
      readonly revived: number;
    }) =>
      unwrap(
        client.DELETE("/v1/workspace/skill-repositories/{id}", {
          params: { path: { id } },
        }),
      ) as Promise<RemoveSkillRepositoryResponse>,
    {
      moves: true,
      onStart: () => onOutcome(null),
      onDone: (answer, { generation, revived }) =>
        onOutcome(
          {
            kind: "notice",
            text: t("skills.repos.removed", {
              repository: answer.repository.repository,
            }),
          },
          // Sent without If-Match, it removes whatever generation is there
          // by then.
          answer.repository.generation ?? removedUpTo(generation),
          answer.repository.generation === undefined,
          revived,
        ),
      onRefused: (text, error, { generation, revived }) =>
        onOutcome(
          { kind: "error", text },
          refusedUpTo(error, generation, true),
          unanswered(error),
          revived,
        ),
      // Refused or done, the answer is on the page behind the dialog.
      onEnd: () => setConfirming(false),
    },
  );
  return (
    <>
      <DangerZone title={t("workspace.danger")}>
        <DangerZoneRow
          title={t("skills.repos.remove.row")}
          description={t("skills.repos.remove.rowDescription")}
          actionLabel={t("skills.repos.remove.action")}
          onAction={() => setConfirming(true)}
        />
      </DangerZone>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("skills.repos.remove.row")}
        consequence={
          <>
            {t("skills.repos.remove.consequence", { count: enabled })}
            <span className="mt-2 block">
              {usageText(t, usage, usage.data, (use) =>
                t("skills.repos.usage.remove", {
                  agents: use.agents,
                  sessions: use.sessions,
                }),
              )}
            </span>
          </>
        }
        target={repository.repository}
        confirmLabel={t("skills.repos.remove.action")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() =>
          remove.mutate({ generation: read, revived: revived() })
        }
      />
    </>
  );
}
