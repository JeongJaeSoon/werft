import {
  currentProgressStep,
  isChannelThread,
  type ProgressNoteText,
  type ProgressStep,
  progressSteps,
  SLACK_INTERACTION_ACTIONS,
  type SlackWerftWord,
  slackClock,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  readProgressState,
  type SurfaceOutboxBody,
  type SurfaceProgressDue,
} from "@werft-ai/platform";
import { button, escapeMrkdwn } from "./slack-prompts.ts";
import {
  slackContextLine,
  slackOneLine,
  slackTextSections,
} from "./slack-sections.ts";

// A thread's one progress message: the agent's own note in its own words, and
// under it the grey line that is Werft's, with [Stop] while work goes on.

type NotePart = "changed" | "learned" | "stop" | "move";

const WORDS: Readonly<Record<UserLocale, Readonly<Record<NotePart, string>>>> =
  {
    ko: {
      changed: "바꾼 것",
      learned: "알아낸 것",
      stop: "멈추기",
      move: "코드 채널로 옮기기",
    },
    ja: {
      changed: "変えたこと",
      learned: "わかったこと",
      stop: "停止",
      move: "コードチャンネルに移す",
    },
    en: {
      changed: "What changed",
      learned: "What I found",
      stop: "Stop",
      move: "Move to a code channel",
    },
  };

type StepWords = {
  /** Before the title of the current step. */
  at(step: number, of: number): string;
  /** Over the steps done, while the work waits. */
  past(count: number): string;
  /** Once nothing is under way. */
  done(count: number, of: number): string;
  /** Over work that finished with steps its note never said were done. */
  finished: string;
};

const STEP_WORDS: Readonly<Record<UserLocale, StepWords>> = {
  ko: {
    at: (step, of) => `${of}단계 중 ${step}번째`,
    past: (count) => `끝난 단계 ${count}개`,
    done: (count, of) =>
      count === of ? `${of}단계를 모두 끝냄` : `${of}단계 중 ${count}개 끝냄`,
    finished: "끝난 단계",
  },
  ja: {
    at: (step, of) => `手順 ${of}件中 ${step}件目`,
    past: (count) => `終わった手順 ${count}件`,
    done: (count, of) =>
      count === of
        ? `手順 ${of}件をすべて終えました`
        : `手順 ${of}件中 ${count}件を終えました`,
    finished: "終わった手順",
  },
  en: {
    at: (step, of) => `Step ${step} of ${of}`,
    past: (count) => `Steps done: ${count}`,
    done: (count, of) =>
      count === of ? `All ${of} steps done` : `${count} of ${of} steps done`,
    finished: "Steps done",
  },
};

/**
 * Where an update's state has the work: its first words, what it names, and
 * how many of its files could not be read.
 */
export function slackProgressState(state: string): {
  stage: string;
  detail: string | undefined;
  unreadFiles: number;
} {
  const { mark, unreadFiles } = readProgressState(state);
  const [stage = "", , detail] = mark.split(":");
  // A last turn that did not complete finished nothing.
  return stage === "idle" && detail === "cut"
    ? { stage: "halted", detail: undefined, unreadFiles }
    : { stage, detail, unreadFiles };
}

// The stages a person can stop: something runs, will, or is waited for.
const STOPPABLE = new Set([
  "running",
  "background",
  "queued",
  "reconnecting",
  "fresh",
  "capacity_wait",
  "start_late",
  "history_fetch",
  "provider_wait",
  "needs_input",
  "waiting",
]);

const OUTSIDE_WAITS: Readonly<
  Record<string, readonly [SlackWerftWord, SlackWerftWord?]>
> = {
  pr_checks: ["checksWait"],
  pr_review: ["reviewWait", "reviewWaitOf"],
  pr_merged: ["mergeWait"],
  slack_reply: ["replyWait"],
  time: ["timeWait"],
};

/**
 * What Werft's line says of an update: a word for where the work stands,
 * with the person it names, and when.
 */
function progressLine(
  row: Pick<
    SurfaceProgressDue,
    | "state"
    | "note"
    | "startedAt"
    | "since"
    | "personName"
    | "channelId"
    | "threadTs"
  >,
  locale: UserLocale,
  linkUrl: string | undefined,
  nowSeconds: number,
): { text: string; named?: string } {
  const { stage, detail } = slackProgressState(row.state);
  const say = (
    word: SlackWerftWord,
    values?: Parameters<typeof slackWerftWord>[2],
  ) => slackWerftWord(locale, word, values);
  const updated = say("updated", { at: slackClock(nowSeconds) });
  const line = (...parts: string[]) => parts.join(" · ");
  const link = (word: SlackWerftWord) =>
    linkUrl === undefined ? [] : [`<${linkUrl}|${say(word)}>`];
  // A DM and a code channel take any message as one to the agent.
  const toGoOn =
    row.channelId.startsWith("D") || isChannelThread(row.threadTs)
      ? []
      : [say("mentionToGoOn")];
  // The word with a person's name where one is known, and without it.
  const of = (
    unnamed: SlackWerftWord,
    named: SlackWerftWord | undefined,
    values: { at?: string },
    ...rest: string[]
  ) => ({
    text: line(say(unnamed, values), ...rest),
    ...(row.personName === null || named === undefined
      ? {}
      : {
          named: line(
            say(named, { ...values, name: escapeMrkdwn(row.personName) }),
            ...rest,
          ),
        }),
  });
  switch (stage) {
    case "queued":
      return { text: say("queued") };
    case "capacity_wait":
      return { text: say("capacityWait") };
    case "start_late":
      return { text: say("startLate") };
    case "history_fetch":
      return { text: say("historyFetch") };
    case "provider_wait":
      return { text: say("providerWait") };
    case "reconnecting":
      return { text: line(say("reconnecting"), updated) };
    case "fresh":
      return { text: line(say("fresh"), updated) };
    case "running": {
      const blocked = row.note?.blockedOn;
      if (blocked != null) {
        const thing = escapeMrkdwn(blocked);
        return { text: line(say("blocked", { thing }), updated) };
      }
      const begun = row.startedAt !== null && row.note?.now == null;
      return {
        text: line(
          say("running"),
          begun
            ? say("started", { at: slackClock(row.startedAt ?? nowSeconds) })
            : updated,
        ),
      };
    }
    case "background":
      return { text: line(say("running"), say("background"), updated) };
    case "needs_input":
      return detail === "permission"
        ? of("approvalWait", "approvalWaitOf", {}, updated)
        : of("answerWait", "answerWaitOf", {}, updated);
    case "waiting": {
      const [unnamed, named] = OUTSIDE_WAITS[detail ?? ""] ?? ["replyWait"];
      return of(unnamed, named, {}, updated);
    }
    case "stopped":
      return of(
        "stopped",
        "stoppedBy",
        { at: slackClock(row.since ?? nowSeconds) },
        ...toGoOn,
      );
    case "denied":
      return of(
        "denied",
        "deniedBy",
        {},
        slackClock(row.since ?? nowSeconds),
        ...toGoOn,
      );
    case "pausing":
      return { text: line(say("pausing"), updated) };
    case "paused":
      return { text: line(say("paused"), ...link("resumeOnWeb")) };
    case "recovery":
      return { text: line(say("recovery"), ...link("decideOnWeb")) };
    case "halted":
      return { text: line(say("halted"), updated) };
    case "source_deleted":
      return { text: line(say("sourceDeleted"), slackClock(nowSeconds)) };
    case "idle":
      return {
        text: line(
          say("done"),
          ...(detail === "left_on" ? [say("leftOnStopped")] : []),
          updated,
        ),
      };
    case "closed":
      return {
        text:
          detail === "cancelled"
            ? line(say("cancelled"), slackClock(nowSeconds))
            : // Closed by the server: why is said on the web alone.
              detail === "abandoned"
              ? line(say("closed"), slackClock(nowSeconds))
              : line(say("done"), updated),
      };
    default:
      throw new Error(`Unknown progress state: ${row.state}`);
  }
}

/**
 * How many files the work could not read, to end Werft's line with; empty for
 * none. Which and why are said by the agent and on the web, never here.
 */
export const slackUnreadFilesNote = (count: number, locale: UserLocale) =>
  count === 0
    ? ""
    : ` · ${slackWerftWord(locale, "unreadFiles", { count: String(count) })}`;

/**
 * The note's steps on one line, and those under it. `current` is the step the
 * work is at, absent once it ended or every step is done. Null when there is
 * nothing to say of them: a job of one step says so only while it goes on.
 */
function stepsShown(
  note: ProgressNoteText,
  stage: string,
  locale: UserLocale,
): {
  line: string;
  current?: ProgressStep;
  steps: readonly ProgressStep[];
  done: readonly ProgressStep[];
} | null {
  const steps = progressSteps(note);
  const done = steps.filter(({ state }) => state === "done");
  const current = ENDED.has(stage) ? undefined : currentProgressStep(steps);
  const words = STEP_WORDS[locale];
  if (current !== undefined) {
    const at = words.at(steps.indexOf(current) + 1, steps.length);
    return {
      line: steps.length === 1 ? current.title : `${at} · ${current.title}`,
      current,
      steps,
      done,
    };
  }
  return steps.length === 1 || done.length === 0
    ? null
    : {
        line:
          stage === "background"
            ? words.past(done.length)
            : FINISHED.has(stage) && done.length < steps.length
              ? words.finished
              : words.done(done.length, steps.length),
        steps,
        done,
      };
}

/** What stands under the steps, each part under its heading. */
const notedParts = (note: ProgressNoteText, locale: UserLocale) =>
  (["changed", "learned"] as const).flatMap((part) => {
    const words = note[part];
    return words === null ? [] : [{ heading: WORDS[locale][part], words }];
  });

/**
 * The stage as the row keeps it: a close reads as the stop it is, or as the
 * end of finished work.
 */
function shownStage(state: string): string {
  const { stage, detail } = slackProgressState(state);
  if (stage !== "closed") return stage;
  return detail === undefined ? "done" : "ended";
}

const FINISHED = new Set(["idle", "done"]);
const ENDED = new Set([
  ...FINISHED,
  "stopped",
  "denied",
  "halted",
  "source_deleted",
  "ended",
]);
const AT_WORK = new Set([
  "running",
  "background",
  "queued",
  "provider_wait",
  "capacity_wait",
  "start_late",
  "history_fetch",
  "reconnecting",
  "fresh",
]);

/** An update as its outbox row holds it, drawn when it is sent. */
export function slackProgressBody(input: {
  row: Pick<
    SurfaceProgressDue,
    | "state"
    | "note"
    | "startedAt"
    | "since"
    | "personName"
    | "sessionId"
    | "sessionLinkId"
    | "channelId"
    | "threadTs"
    | "movable"
  >;
  locale: UserLocale;
  linkUrl?: string | undefined;
  nowSeconds: number;
}): Omit<SurfaceOutboxBody, "tells" | "look"> {
  const { row, locale } = input;
  const { unreadFiles } = slackProgressState(row.state);
  const unread = slackUnreadFilesNote(unreadFiles, locale);
  const { text, named } = progressLine(
    row,
    locale,
    input.linkUrl,
    input.nowSeconds,
  );
  const said = {
    text: `${text}${unread}`,
    named: named === undefined ? undefined : `${named}${unread}`,
  };
  const stage = shownStage(row.state);
  const { note } = row;
  const steps = note && stepsShown(note, stage, locale);
  const direct = row.channelId.startsWith("D");
  const acts = { s: row.sessionId, r: row.sessionLinkId };
  return {
    // All of the note, for a reader or a client the blocks do not reach.
    text:
      [
        ...(steps === null ? [] : [steps.line]),
        ...(note === null ? [] : notedParts(note, locale)).map(
          ({ heading, words }) => `**${heading}**\n${words}`,
        ),
      ].join("\n\n") || firstWords(stage, said.text, locale),
    locale,
    foot:
      said.named === undefined
        ? { text: said.text }
        : direct
          ? { text: said.named }
          : { text: said.text, for_members: said.named },
    progress: {
      stage,
      note,
      ...(STOPPABLE.has(stage)
        ? { stop: acts, ...(row.movable ? { move: acts } : {}) }
        : {}),
    },
  };
}

/**
 * The words a message with no note is told by where only its text shows: the
 * line's own first words, a stop's without its time.
 */
const firstWords = (stage: string, line: string, locale: UserLocale) =>
  stage === "stopped"
    ? slackWerftWord(locale, "halted")
    : (line.split(" · ")[0] ?? line);

/** The longest line shown beside a status mark, which holds plain text. */
const CARD_TITLE_MAX = 150;
// Formatting, a link, a mention or a line break a plain title would show raw.
const NOT_PLAIN = /[`*_~<>[\]\n]|https?:\/\//;

/** The most of a part shown on its one line, once the work is past it. */
const PAST_PART_MAX = 100;

/**
 * The note as blocks, `said` turning an agent's words into what Slack reads:
 * the steps on a line that opens, the parts after them on one line each. All
 * of them stand in the call that wrote the note, in the session on the web.
 * With `plain`, no block a workspace may refuse. Null when a part cannot be
 * shown in sections.
 */
export function slackProgressNoteBlocks(
  progress: NonNullable<SurfaceOutboxBody["progress"]>,
  locale: UserLocale,
  said: (words: string) => string,
  // The same words where Slack reads no mrkdwn.
  title: (words: string) => string,
  plain: boolean,
): unknown[] | null {
  const { note } = progress;
  if (note === null) return [];
  const blocks = stepBlocks(progress.stage, note, locale, said, title, plain);
  if (blocks === null) return null;
  for (const { heading, words } of notedParts(note, locale)) {
    const sections = slackTextSections(
      `*${heading}*\n${slackOneLine(said(words), PAST_PART_MAX)}`,
      false,
    );
    if (sections === null) return null;
    blocks.push(...sections);
  }
  return blocks;
}

/**
 * The steps as a line that opens into all of them. Slack keeps its star moving
 * while any task of a plan is unfinished, so only work under way shows the
 * steps left: a line that waits stands grey over the steps done.
 */
function stepBlocks(
  stage: string,
  note: ProgressNoteText,
  locale: UserLocale,
  said: (words: string) => string,
  title: (words: string) => string,
  plain: boolean,
): unknown[] | null {
  const shown = stepsShown(note, stage, locale);
  if (shown === null) return [];
  const { line, current, steps, done } = shown;
  const task = (step: ProgressStep) => ({
    task_id: `s${steps.indexOf(step)}`,
    title: title(step.title),
    status:
      step.state === "done"
        ? "complete"
        : step.state === "left" && step !== current
          ? "pending"
          : note.blockedOn === null
            ? "in_progress"
            : "error",
  });
  const plan = (head: string, tasks: readonly ProgressStep[]) => ({
    type: "plan",
    // The same in every update, so a list a reader opened stays open.
    block_id: "steps",
    title: title(head),
    tasks: tasks.map(task),
  });
  if (current !== undefined && !AT_WORK.has(stage)) {
    return [
      slackContextLine(said(line)),
      ...(plain || done.length === 0
        ? []
        : [plan(STEP_WORDS[locale].past(done.length), done)]),
    ];
  }
  if (steps.length > 1 && !plain) {
    const under =
      current === undefined
        ? done
        : note.blockedOn === null
          ? steps
          : [...done, current];
    return [plan(line, under)];
  }
  if (
    current !== undefined &&
    !plain &&
    line.length <= CARD_TITLE_MAX &&
    !NOT_PLAIN.test(line)
  ) {
    return [{ type: "task_card", ...task(current), task_id: "now" }];
  }
  return slackTextSections(said(line), true);
}

/** The buttons under Werft's line; none once there is nothing to stop. */
export function slackProgressActions(
  progress: NonNullable<SurfaceOutboxBody["progress"]>,
  locale: UserLocale,
): unknown[] {
  if (progress.stop === undefined) return [];
  return [
    {
      type: "actions",
      elements: [
        button(
          WORDS[locale].stop,
          SLACK_INTERACTION_ACTIONS.workStop,
          JSON.stringify(progress.stop),
        ),
        ...(progress.move === undefined
          ? []
          : [
              button(
                WORDS[locale].move,
                SLACK_INTERACTION_ACTIONS.codeChannelOpen,
                JSON.stringify(progress.move),
              ),
            ]),
      ],
    },
  ];
}
