import {
  DEFAULT_USER_LOCALE,
  handoffLineTitle,
  handoffLineWords,
  handoffStandingText,
  SLACK_HANDOFF_MESSAGES,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackHandoffValue,
  slackHandoffValueSchema,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type HandoffLine,
  type HandoffLineWork,
  handoffLineHead,
  handoffOver,
  pieceStanding,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { isSafeLink } from "./slack-presentation.ts";
import type { OpenWindow, PressApp, PressHost } from "./slack-press-host.ts";
import { button, escapeMrkdwn, plain } from "./slack-prompts.ts";

/** The most tasks one plan block takes. */
const PLAN_TASKS_MAX = 50;
// What one message says, and all of them together: far under what Slack takes
// of one post, whose blocks it refuses whole past that.
const SAID_MAX = 1_000;
const SAID_ALL_MAX = 9_000;
const TITLE_MAX = 150;
// A modal: at most 100 blocks, 3,000 characters in one.
const WINDOW_BLOCKS_MAX = 100;
const WINDOW_MESSAGES_MAX = 60;
const WINDOW_SAID_MAX = 2_900;
const WINDOW_TITLE_MAX = 24;

type Drawn = {
  locale: UserLocale;
  line: HandoffLine;
  consoleOrigin: string | null;
};

type Said = HandoffLineWork["messages"][number];

const clip = (text: string, max: number, cut: string): string => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}${cut}` : text;
};

/** Who wrote it, and what it is; a request is named by its title. */
function headOf(
  { locale, line }: Drawn,
  work: HandoffLineWork,
  { kind }: Said,
): string {
  const words = SLACK_HANDOFF_MESSAGES[locale];
  if (kind === "request" && work.title !== null) {
    if (work.piece) return work.title;
    return handoffLineWords(locale, words.requestOf, {
      agent: work.receiverName,
      title: work.title,
    });
  }
  return handoffLineWords(locale, words.message[kind], {
    agent: kind === "answer" ? line.giverName : work.receiverName,
  });
}

// Text elements alone: nothing an agent wrote is read as a mention or a link.
const richText = (text: string, head?: string) => ({
  type: "rich_text",
  elements: [
    {
      type: "rich_text_section",
      elements: [
        ...(head === undefined
          ? []
          : [{ type: "text", text: `${head}\n`, style: { bold: true } }]),
        { type: "text", text },
      ],
    },
  ],
});

const PIECE_STATUS = {
  done: "complete",
  failed: "error",
  stopped: "error",
  atWork: "in_progress",
  queued: "pending",
} as const;

/** A piece of the agent's own work: one row, and how it stands. */
function pieceTask({ locale, consoleOrigin }: Drawn, work: HandoffLineWork) {
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const url =
    work.sessionId === null
      ? undefined
      : sessionUrl(consoleOrigin, work.sessionId);
  const standing = pieceStanding(work);
  return {
    task_id: `${work.id}:piece`,
    title: clip(
      work.title ?? work.receiverName ?? words.someAgent,
      TITLE_MAX,
      "…",
    ),
    status: PIECE_STATUS[standing],
    ...(standing === "failed" &&
      work.failure !== null && {
        details: richText(words.failure[work.failure]),
      }),
    ...(url !== undefined && {
      sources: [{ type: "url", url, text: words.see }],
    }),
  };
}

function tasksOf(drawn: Drawn, work: HandoffLineWork, max: number) {
  const { locale, consoleOrigin } = drawn;
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const url =
    work.sessionId === null
      ? undefined
      : sessionUrl(consoleOrigin, work.sessionId);
  const task = (at: string, title: string, status: string) => ({
    task_id: `${work.id}:${at}`,
    title: clip(title, TITLE_MAX, "…"),
    status,
  });
  // None is shown as going on: the line stands as it is till its next edit.
  const said = work.messages.map((message, index) => ({
    ...task(
      String(index),
      headOf(drawn, work, message),
      message.kind === "decline" ? "error" : "complete",
    ),
    ...(work.readable && {
      details: richText(
        message.text === null
          ? words.emptied
          : clip(message.text, max, words.cut),
      ),
    }),
    ...(index === 0 &&
      url !== undefined && {
        sources: [{ type: "url", url, text: words.see }],
      }),
  }));
  const end = endOf(drawn, work);
  return end === null ? said : [...said, task("end", end, "error")];
}

/** How the work ended and why, where its last message does not say so. */
function endOf(
  { locale, line }: Drawn,
  { standing, failure, receiverName, messages }: HandoffLineWork,
): string | null {
  const declined = standing === "failed" && messages.at(-1)?.kind === "decline";
  if (!handoffOver(standing) || standing === "done" || declined) return null;
  const how = handoffStandingText(locale, {
    standing,
    agents: [receiverName],
    person: line.askerName,
  });
  return failure === null
    ? how
    : `${how}: ${SLACK_HANDOFF_MESSAGES[locale].failure[failure]}`;
}

/**
 * Where a person answers what the work waits for: the session itself, where
 * the line may name it; else the inbox, which has what its reader may answer.
 */
function waitingUrl({ line, consoleOrigin }: Drawn): string | undefined {
  const [first, ...rest] = line.works.filter(
    ({ standing }) => standing === "approval",
  );
  if (first === undefined || consoleOrigin === null) return undefined;
  return first.sessionId !== null && rest.length === 0
    ? sessionUrl(consoleOrigin, first.sessionId)
    : new URL("/inbox", consoleOrigin).toString();
}

/**
 * The line as a plan block: closed, how the work stands; open, what was said,
 * where everyone who reads the channel may read it. Of the rest, who wrote
 * and how often, over a button that opens it for one who may.
 */
export function slackHandoffLineBlocks(
  input: Drawn & { lineId: string },
): unknown[] {
  const { locale, line, lineId } = input;
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const count = line.works.reduce(
    (sum, work) => sum + (work.readable ? work.messages.length : 0),
    0,
  );
  const max = Math.min(SAID_MAX, Math.floor(SAID_ALL_MAX / Math.max(1, count)));
  const head = handoffLineHead(line);
  const all = line.works.flatMap((work) =>
    head.pieces === null ? tasksOf(input, work, max) : [pieceTask(input, work)],
  );
  const left = all.length - PLAN_TASKS_MAX;
  const tasks =
    left <= 0
      ? all
      : [
          {
            task_id: "earlier",
            title: handoffLineWords(locale, words.earlier, { count: left + 1 }),
            status: "complete",
          },
          ...all.slice(left + 1),
        ];
  const value: SlackHandoffValue = { h: lineId };
  const waits = waitingUrl(input);
  return [
    {
      type: "plan",
      // The same in every edit, though Slack's reference asks for a new one: a
      // new one closes the plan on whoever has it open.
      block_id: `handoff_line:${lineId}`,
      title: handoffLineTitle(locale, head),
      tasks,
    },
    ...(waits === undefined || !isSafeLink(waits)
      ? []
      : [linkLine(slackWerftWord(locale, "openWeb"), waits)]),
    ...(line.works.every(({ readable }) => readable)
      ? []
      : [
          {
            type: "actions",
            elements: [
              button(
                words.open,
                SLACK_INTERACTION_ACTIONS.handoffView,
                JSON.stringify(value),
              ),
            ],
          },
        ]),
  ];
}

const section = (text: string) => ({ type: "section", text: plain(text) });

const linkLine = (text: string, url: string) => ({
  type: "context",
  elements: [
    { type: "mrkdwn", text: `<${escapeMrkdwn(url)}|${escapeMrkdwn(text)}>` },
  ],
});

const windowOf = (locale: UserLocale, blocks: unknown[]) => {
  const words = SLACK_HANDOFF_MESSAGES[locale];
  return {
    type: "modal",
    title: plain(words.window, WINDOW_TITLE_MAX),
    close: plain(words.close, WINDOW_TITLE_MAX),
    blocks,
  };
};

/** What was said, to the one who pressed, as far as they may read it. */
export function slackHandoffWindow(drawn: Drawn) {
  const { locale, line, consoleOrigin } = drawn;
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const each = Math.max(
    1,
    Math.floor(WINDOW_MESSAGES_MAX / Math.max(1, line.works.length)),
  );
  const blocks = line.works.flatMap((work): unknown[] => {
    const agent = work.receiverName;
    const how = endOf(drawn, work);
    const end = how === null ? [] : [section(how)];
    if (!work.readable) {
      return [
        ...end,
        section(
          [words.notReader, words.answerStays]
            .map((text) => handoffLineWords(locale, text, { agent }))
            .join(" "),
        ),
      ];
    }
    const url =
      work.sessionId === null
        ? undefined
        : sessionUrl(consoleOrigin, work.sessionId);
    const shown = work.messages.slice(-each);
    const left = work.messages.length - shown.length;
    return [
      ...(left === 0
        ? []
        : [section(handoffLineWords(locale, words.earlier, { count: left }))]),
      ...shown.map((message) =>
        richText(
          message.text === null
            ? words.emptied
            : clip(message.text, WINDOW_SAID_MAX, words.cut),
          headOf(drawn, work, message),
        ),
      ),
      ...end,
      ...(url === undefined || !isSafeLink(url)
        ? []
        : [linkLine(handoffLineWords(locale, words.seeOf, { agent }), url)]),
    ];
  });
  return windowOf(locale, [
    section(handoffLineTitle(locale, handoffLineHead(line))),
    ...blocks.slice(0, WINDOW_BLOCKS_MAX - 1),
  ]);
}

export type HandoffPress = PressApp & {
  agentId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  lineId: string;
};

/** The line as whoever pressed may read it; null when it is not that place's. */
export type HandoffViewer = {
  view(press: HandoffPress): Promise<HandoffLine | "unlinked" | null>;
};

/**
 * [View the exchange]: a window opened at once, as Slack asks, and filled
 * once the presser is judged. It is theirs alone; the channel sees nothing.
 */
export function createHandoffPress(
  host: PressHost,
  deps: {
    handoffs?: HandoffViewer;
    slack: Required<Pick<SlackBotApi, "updateView">>;
    connectUrl: string;
    openWindow: OpenWindow;
  },
) {
  return async function pressHandoff(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    let lineId: string;
    try {
      lineId = slackHandoffValueSchema.parse(JSON.parse(raw ?? "")).h;
    } catch {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    // The trigger lasts three seconds: no language is read before it opens.
    const opened = await deps.openWindow(agentId, app, input, {
      triggerId: payload.trigger_id,
      view: windowOf(DEFAULT_USER_LOCALE, [
        section(SLACK_HANDOFF_MESSAGES[DEFAULT_USER_LOCALE].loading),
      ]),
    });
    if (typeof opened === "string") return host.ok(opened);
    const { viewId, botToken } = opened;
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const words = SLACK_HANDOFF_MESSAGES[locale];
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const only = (text: string, link?: { label: string; url: string }) =>
        windowOf(locale, [
          section(text),
          ...(link === undefined || !isSafeLink(link.url)
            ? []
            : [linkLine(link.label, link.url)]),
        ]);
      let view = only(words.unavailable);
      let result = "unavailable";
      try {
        const line = await deps.handoffs?.view({
          agentId,
          ...app,
          teamId: input.teamId,
          slackUserId: input.userId,
          channelId: input.channelId,
          lineId,
        });
        if (line === "unlinked") {
          result = line;
          view = only(words.unlinked, {
            label: SLACK_NOTICE_MESSAGES[locale].connect,
            url: deps.connectUrl,
          });
        } else if (line) {
          result = "shown";
          view = slackHandoffWindow({
            locale,
            line,
            consoleOrigin: new URL(deps.connectUrl).origin,
          });
        }
        await deps.slack.updateView(botToken, { viewId, view });
      } catch (error) {
        host.failed(pressed, error);
        await deps.slack
          .updateView(botToken, { viewId, view: only(words.unavailable) })
          .catch(() =>
            host.tell(pressed, {
              tells: "handoff.unavailable",
              text: words.unavailable,
            }),
          );
      }
      host.handled(agentId, host.ok(`handoff_view:${result}`));
    });
    return host.ok("view_opened");
  };
}
