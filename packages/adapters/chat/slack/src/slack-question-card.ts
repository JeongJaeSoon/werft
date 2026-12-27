import {
  type PendingQuestion,
  type QuestionAnswer,
  SLACK_INTERACTION_ACTIONS,
  type SlackWerftWord,
  slackClock,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfacePromptCard } from "@werft-ai/platform";
import { type SlackTextGuard, slackOutboxText } from "./slack-outbox-render.ts";
import {
  button,
  consoleLink,
  escapeMrkdwn,
  keptBy,
  mention,
  plain,
  SLACK_PROMPT_MESSAGES,
  slackPromptMeta,
  slackPromptValue,
} from "./slack-prompts.ts";
import { slackTextSections } from "./slack-sections.ts";
import {
  SLACK_SETTLED_TELLS,
  slackSettledResult,
} from "./slack-settled-result.ts";
import { slackSigned } from "./slack-werft-said.ts";

// A question as the agent asks it in the thread: its own words, first of all
// whom it asks and what, with the choices as buttons under them. A reply in
// the thread answers it too.

const OPTIONS_MAX = 100;
const QUESTIONS_MAX = 10;
const OPTION_BUTTONS_MAX = 5;
// Far under a message's 50, for the buttons and the lines beside them.
const SAID_BLOCKS_MAX = 40;

const CALLED: Readonly<Record<UserLocale, (who: string) => string>> = {
  ko: (who) => `${who} 님, `,
  ja: (who) => `${who} さん、`,
  en: (who) => `${who}, `,
};

/** Too many questions or options for the modal: answered on the web. */
export function drawable(questions: readonly PendingQuestion[]): boolean {
  return (
    questions.length > 0 &&
    questions.length <= QUESTIONS_MAX &&
    questions.every((question) => question.options.length <= OPTIONS_MAX)
  );
}

function answersByButton(questions: readonly PendingQuestion[]): boolean {
  const [only] = questions;
  return (
    questions.length === 1 &&
    only !== undefined &&
    !only.multi_select &&
    only.options.length > 0 &&
    only.options.length <= OPTION_BUTTONS_MAX
  );
}

// A label's words as the thread may read them.
const keptOf = (guard: SlackTextGuard | undefined) =>
  guard === undefined ? (text: string) => text : keptBy(guard);

type Asked = {
  questions: readonly PendingQuestion[];
  locale: UserLocale;
  /** Whom the thread may call: whoever asked for the work, then others. */
  mentionUserIds: readonly string[];
  guard?: SlackTextGuard | undefined;
};

/** The questions in the agent's words, each one's first line on its own. */
function asked(input: Asked): { text: string; blocks: unknown[][] } {
  const ids = [...input.mentionUserIds];
  const say = (text: string) => {
    const kept = slackOutboxText({ text, mention_user_ids: ids }, input.guard);
    return kept.trim() === "" && text.trim() !== "" ? "…" : kept;
  };
  const [asker] = ids;
  const calls = ids.some((id) =>
    input.questions.some(({ prompt }) => prompt.includes(`<@${id}`)),
  );
  const who = calls || asker === undefined ? "" : mention(asker);
  const buttons = answersByButton(input.questions);
  const texts: string[] = [];
  const blocks = input.questions.map((question, index) => {
    const [first = "", ...rest] = question.prompt.trim().split("\n");
    const choices =
      buttons || question.options.length > OPTIONS_MAX
        ? []
        : question.options.map((option) => `- ${option.label}`);
    const lead = `${index === 0 && who !== "" ? CALLED[input.locale](who) : ""}${say(first)}`;
    const more = [rest.join("\n").trim(), choices.join("\n")]
      .filter((part) => part !== "")
      .map(say);
    texts.push(lead, ...more);
    return [lead, ...more].flatMap(
      (part) =>
        slackTextSections(part, true) ?? [
          { type: "section", text: plain(part), expand: true },
        ],
    );
  });
  return { text: texts.join("\n"), blocks };
}

const fits = (blocks: unknown[][]) => blocks.flat().length <= SAID_BLOCKS_MAX;

/** The card of a question that waits. */
export function slackQuestionCard(
  prompt: Asked & {
    sessionId: string;
    requestId: string;
    expiresAt: string;
    link: string | null;
  },
): { text: string; blocks: unknown[] } {
  const copy = SLACK_PROMPT_MESSAGES[prompt.locale];
  const { questions } = prompt;
  const said = asked(prompt);
  const meta = slackPromptMeta(prompt.expiresAt, prompt.link, prompt.locale);
  if (!drawable(questions) || !fits(said.blocks)) {
    const [first] = asked({
      ...prompt,
      questions: questions.slice(0, 1),
    }).blocks;
    return {
      text: said.text,
      blocks: [
        ...(first ?? []).slice(0, SAID_BLOCKS_MAX),
        { type: "section", text: plain(copy.answerOnWeb) },
        ...consoleLink(copy.link, prompt.link ?? undefined).map((element) => ({
          type: "actions",
          elements: [element],
        })),
        meta,
      ],
    };
  }
  const [only] = questions;
  const kept = keptOf(prompt.guard);
  const elements =
    answersByButton(questions) && only !== undefined
      ? only.options.map((option, index) =>
          button(
            kept(option.label),
            `${SLACK_INTERACTION_ACTIONS.questionOption}:${index}`,
            slackPromptValue(prompt, index),
          ),
        )
      : [
          button(
            copy.answer,
            SLACK_INTERACTION_ACTIONS.questionOpen,
            slackPromptValue(prompt),
            "primary",
          ),
        ];
  return {
    text: said.text,
    blocks: [
      ...said.blocks.flat(),
      { type: "actions", elements },
      { type: "context", elements: [plain(copy.answerHere)] },
      meta,
    ],
  };
}

/** The answer one option button gives, or null for an index not offered. */
export function slackOptionAnswer(
  questions: PendingQuestion[],
  option: string | undefined,
): QuestionAnswer[] | null {
  const [only] = questions;
  if (
    !answersByButton(questions) ||
    only === undefined ||
    option === undefined ||
    !/^\d{1,3}$/.test(option)
  ) {
    return null;
  }
  const picked = only.options[Number(option)];
  return picked === undefined
    ? null
    : [
        {
          question_id: only.question_id,
          selected_option_ids: [picked.option_id],
        },
      ];
}

type QuestionDisplay = Extract<
  SurfacePromptCard["display"],
  { kind: "question" }
>;

/** The labels chosen for one question; empty for words typed, or no answer. */
function chosen(display: QuestionDisplay, question: PendingQuestion): string[] {
  const answer = display.answers.find(
    (item) => item.question_id === question.question_id,
  );
  return question.options
    .filter((option) => answer?.selected_option_ids.includes(option.option_id))
    .map((option) => option.label);
}

/**
 * A question once it is over: the same words with no buttons, and under them
 * a grey line of who answered it, with what and when, or how it ended. Words
 * a person typed are theirs, and the thread is only told that they were.
 */
export function slackSettledQuestion(
  card: SurfacePromptCard & { display: QuestionDisplay },
  guard: SlackTextGuard | undefined,
): { text: string; blocks: unknown[] } | null {
  const { display, locale } = card;
  const result = slackSettledResult(display);
  if (result === null) return null;
  const said = asked({
    questions: display.questions.slice(0, QUESTIONS_MAX),
    locale,
    mentionUserIds: card.mentionUserIds ?? [],
    guard,
  });
  const labels = display.questions.map((question) => chosen(display, question));
  const kept = (text: string) => escapeMrkdwn(keptOf(guard)(text));
  const say = (
    unnamed: SlackWerftWord,
    named: SlackWerftWord,
    answer?: string,
  ) => {
    // Named only where the reader may know the name; Slack tells no one of a
    // mention an edit adds.
    const name = card.deciderName ?? null;
    const by =
      name === null
        ? null
        : mention(card.deciderSlackUserId ?? "") || escapeMrkdwn(name);
    return slackWerftWord(locale, by === null ? unnamed : named, {
      ...(by === null ? {} : { name: by }),
      ...(answer === undefined ? {} : { answer }),
    });
  };
  const [first] = labels;
  const ended =
    result !== "answered"
      ? escapeMrkdwn(SLACK_PROMPT_MESSAGES[locale].settled[result])
      : labels.length > 1
        ? say("answered", "answeredBy")
        : first === undefined || first.length === 0
          ? say("answeredInWords", "answeredInWordsBy")
          : say("decided", "decidedBy", kept(first.join(", ")));
  const at =
    result === "answered" && display.decidedAt != null
      ? [slackClock(Date.parse(display.decidedAt) / 1000)]
      : [];
  // Of several questions, what was chosen stands under each.
  const blocks = said.blocks.flatMap((of, index) => {
    const picked = labels.length > 1 ? (labels[index] ?? []) : [];
    if (picked.length === 0) return of;
    const line = slackWerftWord(locale, "decided", {
      answer: kept(picked.join(", ")),
    });
    return [
      ...of,
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: line, verbatim: true }],
      },
    ];
  });
  const line = [ended, ...at].join(" · ");
  return {
    text: `${said.text}\n${line}`,
    blocks: [
      ...blocks.slice(0, SAID_BLOCKS_MAX),
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: slackSigned(SLACK_SETTLED_TELLS[result], line),
            verbatim: true,
          },
        ],
      },
    ],
  };
}
