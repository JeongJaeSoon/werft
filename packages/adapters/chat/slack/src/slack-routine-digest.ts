import {
  noticeUsd,
  ROUTINE_DIGEST_MESSAGES,
  type RoutineSchedule,
  slackLineText,
  slackMessageUrl,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ChannelReadAudience,
  firstSentence,
  localDateTimeAt,
  type RoutineDigest,
  type RoutineDigestPlace,
  type RoutineDigestRow,
  type RoutineDigestRun,
  type RoutineDigestStore,
  type RoutineDigestWindow,
  routineDigestDue,
  routineDigestOf,
  type SurfaceOutboxWriter,
  workLeftUndone,
} from "@werft-ai/platform";
import {
  checkedAside,
  maskForReader,
  SecretFilterError,
} from "@werft-ai/system";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import { escapeMrkdwn } from "./slack-prompts.ts";
import { routineUrl } from "./slack-routine-notice.ts";

/** What Slack takes in one message's data tables, and in each. */
const TABLES_MAX = { characters: 20_000, rows: 100 };
/** Two blocks each, so that with the rest they stay under a message's 50. */
const CHECKS_MAX = 15;
const HEADER_MAX = 150;
const RESULT_MAX = 300;
const DETAIL_MAX = 1_000;

const MENTION = /<@([A-Z0-9]+)(?:\|[^<>]*)?>/g;

const clipped = (text: string, max: number) => {
  const letters = [...text];
  return letters.length > max
    ? `${letters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : text;
};

/** The Slack user ids an answer mentions. */
export const mentionedIn = (texts: readonly (string | null)[]): string[] => [
  ...new Set(
    texts.flatMap((text) =>
      [...(text ?? "").matchAll(MENTION)].map((found) => found[1] as string),
    ),
  ),
];

/** An answer's Slack markup as the letters it shows, so that it calls no one. */
export function slackPlainWords(
  text: string,
  names: ReadonlyMap<string, string>,
  someone: string,
): string {
  return text
    .replace(MENTION, (_, id: string) => `@${names.get(id) ?? someone}`)
    .replace(
      /<(!|#)([^<>|]*)(?:\|([^<>]*))?>/g,
      (_, mark: string, id: string, label?: string) =>
        mark === "#"
          ? `#${(label ?? id).replace(/^#/, "")}`
          : (label ?? `@${id}`),
    )
    .replace(
      /<(https?:\/\/[^<>|\s]+)(?:\|([^<>]*))?>/g,
      (_, url: string, label?: string) => label || url,
    );
}

type Words = (typeof ROUTINE_DIGEST_MESSAGES)[UserLocale];

function cadenceWords(schedule: RoutineSchedule, words: Words): string {
  switch (schedule.kind) {
    case "every_hours":
      return words.everyHours(schedule.hours);
    default:
      return words[schedule.kind];
  }
}

type Cell = unknown;
const raw = (text: string): Cell => ({ type: "raw_text", text });
const figure = (value: number, text: string): Cell => ({
  type: "raw_number",
  value,
  text,
});
const rich = (elements: unknown[]): Cell => ({
  type: "rich_text",
  elements: [{ type: "rich_text_section", elements }],
});
const link = (url: string, text: string, bold = false) => ({
  type: "link",
  url,
  text,
  ...(bold && { style: { bold: true } }),
});
const letters = (text: string) => ({ type: "text", text });

/** The characters the cells show, as Slack counts them. */
function shown(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce((sum: number, item) => sum + shown(item), 0);
  }
  if (typeof value !== "object" || value === null) return 0;
  return Object.entries(value).reduce(
    (sum, [key, item]) =>
      sum +
      (key === "text" && typeof item === "string" ? item.length : shown(item)),
    0,
  );
}

export type SlackRoutineDigestInput = {
  digest: RoutineDigest;
  window: Pick<RoutineDigestWindow, "start" | "end">;
  timeZone: string;
  place: Pick<RoutineDigestPlace, "agentId" | "channelId" | "locale">;
  names: ReadonlyMap<string, string>;
  consoleOrigin: string | null;
};

/**
 * The digest as its one post: what to check, the results and the costs in a
 * table each, their total, and the hours it covers. It holds no mention and no
 * button. `text` is the notification.
 */
export function slackRoutineDigest(input: SlackRoutineDigestInput): {
  text: string;
  blocks: unknown[];
} {
  const { digest, window, timeZone, place, consoleOrigin } = input;
  const { locale } = place;
  const words = ROUTINE_DIGEST_MESSAGES[locale];
  const plainWords = (text: string) =>
    slackPlainWords(text, input.names, words.someone);
  const compact = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const clock = (at: Date) =>
    new Intl.DateTimeFormat(locale, {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .format(at)
      // ICU puts a narrow no-break space before AM and PM.
      .replace(/\u202f/g, " ");
  const lasted = ({ minutes }: RoutineDigestRow) =>
    words.duration(Math.floor(minutes / 60), minutes % 60);
  const urlOf = ({ post, routineId }: RoutineDigestRow) =>
    post !== null
      ? slackMessageUrl(place.channelId, post.ts, post.threadTs)
      : consoleOrigin === null
        ? null
        : routineUrl(consoleOrigin, place.agentId, routineId);
  const named = (row: RoutineDigestRow): Cell => {
    const url = urlOf(row);
    return rich([
      url === null
        ? { ...letters(row.name), style: { bold: true } }
        : link(url, row.name, true),
    ]);
  };

  const [of, some] =
    digest.check.length > 0
      ? (["check", digest.check.length] as const)
      : digest.running.length > 0
        ? (["running", digest.running.length] as const)
        : (["done", 0] as const);
  const title = clipped(
    slackLineText(
      locale,
      "routine.digest",
      { count: String(digest.routines), some: String(some) },
      of,
    ),
    HEADER_MAX,
  );
  const grey = (...texts: string[]) => ({
    type: "context",
    elements: texts.map((text) => ({ type: "mrkdwn", text, verbatim: true })),
  });

  const checks = digest.check.slice(0, CHECKS_MAX).flatMap((row) => {
    const url = urlOf(row);
    const name = escapeMrkdwn(row.name);
    const detail =
      "work" in row.detail
        ? clipped(plainWords(row.detail.work), DETAIL_MAX)
        : words.reason[row.detail.reason];
    return [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${row.check === "not_done" ? "🙋" : "⚠️"} *${url === null ? name : `<${url}|${name}>`}* · ${words.state[row.check]}\n${escapeMrkdwn(detail)}`,
          verbatim: true,
        },
      },
      grey(
        `${cadenceWords(row.schedule, words)} · ${row.ran === 0 ? clock(row.lastAt) : lasted(row)}`,
      ),
    ];
  });

  const resultOf = (row: RoutineDigestRow): Cell => {
    if (row.state !== "done") return rich([letters(words.running)]);
    const made = [
      ...row.pullRequests.map(({ number, url }) => link(url, `PR #${number}`)),
      ...(row.proposals > 0 && row.post !== null
        ? [
            link(
              slackMessageUrl(place.channelId, row.post.ts, row.post.threadTs),
              words.openProposals,
            ),
          ]
        : []),
    ].flatMap((item) => [item, letters(" ")]);
    const said =
      row.answer === null ? null : firstSentence(plainWords(row.answer));
    const sentence =
      said ??
      (row.proposals > 0
        ? words.proposals(row.proposals)
        : row.foundNothing
          ? words.foundNothing
          : words.finished);
    return rich([
      ...made,
      letters(
        `${clipped(sentence, RESULT_MAX)}${row.notRun === 0 ? "" : ` (${words.notRun(row.notRun)})`}`,
      ),
    ]);
  };
  const resultRow = (row: RoutineDigestRow): Cell[] => [
    named(row),
    resultOf(row),
    raw(cadenceWords(row.schedule, words)),
    figure(
      row.minutes,
      row.ran > 1 ? words.runs(row.ran, lasted(row)) : lasted(row),
    ),
  ];
  const costRows = (rows: readonly RoutineDigestRow[]): Cell[][] =>
    rows
      .flatMap((row) => (row.usage === null ? [] : [{ row, ...row.usage }]))
      .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1))
      .map(({ row, tokens, costUsd }) => [
        named(row),
        figure(tokens, compact.format(tokens)),
        costUsd === null
          ? raw(words.unknownAmount)
          : figure(costUsd, noticeUsd(costUsd)),
      ]);
  const head = (...texts: string[]) => texts.map(raw);
  const tablesOf = (finished: number) => {
    const done = digest.done.slice(0, finished);
    const results = [
      head(words.routine, words.result, words.cadence, words.time),
      ...[...digest.running, ...done].map(resultRow),
    ];
    const costs = [
      head(words.routine, words.tokens, words.dollars),
      ...costRows([...digest.check, ...digest.running, ...done]),
    ];
    return { results, costs };
  };
  // Finished routines leave first; whatever is still too long is cut short.
  let finished = digest.done.length;
  let tables = tablesOf(finished);
  const fits = () =>
    tables.results.length <= TABLES_MAX.rows &&
    tables.costs.length <= TABLES_MAX.rows &&
    shown([tables.results, tables.costs]) <= TABLES_MAX.characters;
  while (finished > 0 && !fits()) {
    finished -= 1;
    tables = tablesOf(finished);
  }
  const table = (caption: string, rows: Cell[][]) =>
    rows.length === 1
      ? []
      : [
          {
            type: "data_table",
            caption,
            page_size: 10,
            rows: rows.slice(0, TABLES_MAX.rows),
          },
        ];
  const leftOut = digest.done.length - finished;
  const moreChecks = digest.check.length - CHECKS_MAX;

  const dayOf = (at: Date) => {
    const { year, month, day } = localDateTimeAt(timeZone, at.getTime());
    return `${year}-${month}-${day}`;
  };
  const said = (at: Date) =>
    dayOf(at) === dayOf(window.end)
      ? words.today(clock(at))
      : words.yesterday(clock(at));
  const { total } = digest;
  const blocks = [
    grey(words.label),
    { type: "header", text: { type: "plain_text", text: title } },
    ...checks,
    ...(moreChecks > 0 ? [grey(words.moreToCheck(moreChecks))] : []),
    ...table(words.results, tables.results),
    ...(leftOut === 0 ? [] : [grey(words.leftOut(leftOut))]),
    ...table(words.costs, tables.costs),
    ...(total.costUsd === null && total.unknown === 0
      ? []
      : [
          grey(
            words.total(
              compact.format(total.tokens),
              total.costUsd === null ? null : noticeUsd(total.costUsd),
              total.unknown,
            ),
          ),
        ]),
    grey(
      `${said(window.start)} ~ ${said(window.end)}`,
      ...(consoleOrigin === null
        ? []
        : [
            `<${new URL(`/agents/${place.agentId}?tab=routines`, consoleOrigin)}|${words.runList}>`,
          ]),
    ),
  ];
  return { text: title, blocks };
}

/**
 * A kept answer as its channel was shown it, before anything reads it further.
 * Null for one that could not be checked: nothing is told of it.
 */
async function asShown(
  { teamId, channelId }: RoutineDigestPlace,
  answer: string | null,
): Promise<string | null> {
  if (answer === null) return null;
  const { guard } = slackOutboxGuard({
    kind: "reply",
    channelId,
    conversationScope: { kind: "channel", teamId, channelId },
  });
  try {
    return guard(await checkedAside(() => maskForReader(answer)));
  } catch (error) {
    if (error instanceof SecretFilterError) return null;
    throw error;
  }
}

/**
 * The pass's step that posts what routines left to be told once their runs are
 * over: under each run that left work undone, that work and its button; and,
 * as an agent's hours end, one digest in each channel its routines report to.
 * Neither goes where a guest or another organization reads. Every row is
 * keyed, so asking again writes nothing twice.
 */
export function createSlackRoutineDigests(deps: {
  store: RoutineDigestStore;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  outsidersIn(
    channel: Pick<
      RoutineDigestPlace,
      "workspaceId" | "agentId" | "installationId" | "channelId"
    >,
  ): ReturnType<ChannelReadAudience["outsidersIn"]>;
  continueKey(runId: string): string;
  /** Of the digest in the place on the day, `YYYY-MM-DD`, its hours end. */
  digestKey(place: RoutineDigestPlace, day: string): string;
  consoleOrigin: string | null;
  now?: () => Date;
}): (limit: number) => Promise<void> {
  const { store, outbox } = deps;
  const rowOf = (place: RoutineDigestPlace) => ({
    workspaceId: place.workspaceId,
    agentId: place.agentId.toLowerCase(),
    appId: place.slackAppId,
    installationId: place.installationId,
    channelId: place.channelId,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    kind: "routine_notice" as const,
  });
  return async (limit) => {
    const now = deps.now?.() ?? new Date();
    for (const left of await store.leftUndone(limit)) {
      const { place } = left;
      const work = workLeftUndone({
        answer: await asShown(place, left.answer),
        refused: true,
      });
      if (work === null) continue;
      const words = ROUTINE_DIGEST_MESSAGES[place.locale];
      const names = await store.namesOf(place, mentionedIn([work]));
      await outbox.enqueue({
        ...rowOf(place),
        threadTs: left.threadTs,
        body: {
          tells: "routine.not_done",
          text: slackLineText(place.locale, "routine.not_done", {
            work: clipped(
              slackPlainWords(work, names, words.someone),
              DETAIL_MAX,
            ),
          }),
          locale: place.locale,
          continue_run_id: left.runId,
          ...(left.membersOnly && { members_only: true as const }),
        },
        dedupeKey: deps.continueKey(left.runId),
      });
    }
    for (const hours of await store.on()) {
      const window = routineDigestDue(hours, hours.handledAt, now);
      if (window === null) continue;
      for (const { place, runs: kept } of await store.runsIn(hours, window)) {
        const runs: RoutineDigestRun[] = [];
        for (const run of kept) {
          runs.push({ ...run, answer: await asShown(place, run.answer) });
        }
        const digest = routineDigestOf(runs, now);
        // One that cannot be told now is asked again as the row is sent.
        if (digest === null || (await deps.outsidersIn(place)) === "present") {
          continue;
        }
        const names = await store.namesOf(
          place,
          mentionedIn(runs.map(({ answer }) => answer)),
        );
        await outbox.enqueue({
          ...rowOf(place),
          threadTs: "",
          body: {
            tells: "routine.digest",
            ...slackRoutineDigest({
              digest,
              window,
              timeZone: hours.timeZone,
              place,
              names,
              consoleOrigin: deps.consoleOrigin,
            }),
            locale: place.locale,
            members_only: true,
            run_ids: runs.map(({ runId }) => runId),
          },
          dedupeKey: deps.digestKey(place, window.day),
        });
      }
      await store.handled(hours.agentId, window.end);
    }
  };
}
