import {
  egressDeniedText,
  type McpRefusal,
  ownAccountsUnusedLines,
  SLACK_NOTICE_MESSAGES,
  type SlackPublicLine,
  type SlackSaid,
  slackMcpRefusalSaid,
  slackNoticeSaid,
  slackNoticeShown,
  slackPublicLineText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceOutboxBody,
  SurfaceOutboxFact,
  SurfaceTurnNotes,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { stoppedUnsavedText, wentOnFromSaveText } from "@werft-ai/platform";
import { mention } from "./slack-prompts.ts";
import { slackFactLine } from "./slack-werft-said.ts";

// Where a person signs in to the accounts of their own.
const ownAccountsUrl = (consoleOrigin: string | null) =>
  consoleOrigin === null
    ? undefined
    : new URL("/account#linked-accounts", consoleOrigin).toString();

// The session, where whoever asked for the turn asks for its blocked addresses
// under the answer.
const refusedUrl = (consoleOrigin: string | null, sessionId: string) =>
  consoleOrigin === null
    ? undefined
    : new URL(`/sessions/${sessionId}`, consoleOrigin).toString();

const TOOLS_SKIPPED = {
  shared_channel: "workspaceToolsSharedChannel",
  requester: "workspaceToolsRequester",
  unconfirmed: "workspaceToolsUnconfirmed",
  earlier_requester: "workspaceToolsEarlierRequester",
} as const satisfies Partial<
  Record<NonNullable<SurfaceTurnNotes["workspaceToolsSkipped"]>, string>
>;

/** One thing a turn went without, as each of its readers is told of it. */
type Went = {
  everyone: SurfaceOutboxFact;
  /** What the person who asked is told of it alone; null for no more. */
  asker: SurfaceOutboxFact | null;
};

/**
 * What a turn went without, and what its answer started from. In a channel
 * everyone reads `under`, that something was not done, and `alone` tells the
 * person who asked why and what they can do; in a direct message, where no
 * one else reads, `under` holds it all. `links`: the addresses the facts for
 * that person link.
 */
export function slackTurnFacts(
  turn: SurfaceUnansweredTurn,
  locale: UserLocale,
  consoleOrigin: string | null,
): {
  under: SurfaceOutboxFact[];
  alone: SurfaceOutboxFact[];
  links: string[];
} {
  const accounts = ownAccountsUrl(consoleOrigin);
  const refused =
    turn.egressPageOpens === true
      ? refusedUrl(consoleOrigin, turn.sessionId)
      : undefined;
  const direct = turn.channelId.startsWith("D");
  const asker = turn.requesterSlackUserId;
  const line = (
    name: SlackPublicLine,
    values?: Parameters<typeof slackPublicLineText>[2],
  ): SurfaceOutboxFact => ({
    tells: `everyone.${name}`,
    text: slackPublicLineText(locale, name, values),
  });
  // A server's name is for the company's members alone.
  const ofServer = (
    name: SlackPublicLine,
    server: string,
  ): SurfaceOutboxFact => ({
    ...line(name, { server }),
    text: slackPublicLineText(locale, "serverUnnamed"),
    for_members: slackPublicLineText(locale, name, { server }),
  });
  // An account of the asker's own: neither its service nor its state.
  const confirmationSkipped = () =>
    asker === null
      ? line("serverUnnamed")
      : line("confirmationSkipped", { name: mention(asker) });
  const beside = (said: SlackSaid): Went => ({
    everyone: line(slackNoticeShown(said.tells).everyone ?? "serverUnnamed"),
    asker: said,
  });

  const went: Went[] = [];
  const skipped = turn.workspaceToolsSkipped ?? null;
  if (skipped === "agent_turn") {
    went.push({ everyone: line("toolsUnused"), asker: null });
  } else if (skipped !== null) {
    went.push(
      beside(slackNoticeSaid(locale, { message: TOOLS_SKIPPED[skipped] })),
    );
  }
  if (turn.githubRefused === true) {
    went.push(beside(slackNoticeSaid(locale, { message: "githubRefused" })));
  }
  for (const { tells, text, servers } of ownAccountsUnusedLines(
    locale,
    turn.ownAccountsUnused ?? [],
    accounts,
  )) {
    const used = tells === null ? null : slackNoticeShown(tells).everyone;
    // Without its servers' names the line would say nothing.
    const named = (name: string): SurfaceOutboxFact => ({
      tells: used === null ? null : `everyone.${used}`,
      text: "",
      for_members: name,
    });
    went.push(
      tells === null
        ? { everyone: direct ? { tells, text } : named(text), asker: null }
        : {
            everyone:
              tells === "ownAccountSignIn" || used === null
                ? confirmationSkipped()
                : named(slackPublicLineText(locale, used, { server: servers })),
            asker: { tells, text },
          },
    );
  }
  // In a direct message each is told by its own line as it happens.
  if (!direct) {
    for (const refusal of turn.mcpRefusals ?? []) {
      went.push({
        everyone: refusalForEveryone(refusal),
        asker: null,
      });
    }
  }
  // An address its card names already is not named again.
  const offered = new Set(
    turn.egressOffered?.map(({ host, port }) => `${host}:${port}`),
  );
  const denied = turn.egressDenied?.filter(
    ({ host, port }) => !offered.has(`${host}:${port}`),
  );
  if (!direct && turn.egressDenied?.length && !denied?.length) {
    went.push({ everyone: line("addressesUnopened"), asker: null });
  }
  if (denied?.length) {
    const withheld = {
      tells: "egressDeniedWithheld",
      text: SLACK_NOTICE_MESSAGES[locale].egressDeniedWithheld,
    } as const;
    const named = turn.egressWithheld
      ? null
      : egressDeniedText(locale, denied, refused);
    went.push({
      everyone: line("addressesUnopened"),
      asker:
        named === null
          ? withheld
          : direct
            ? { tells: "egressDenied", text: named }
            : { ...withheld, tells: "egressDenied", for_members: named },
    });
  }

  const startedFrom = startedFromFact(turn, locale);
  return {
    under: [
      ...(startedFrom === null ? [] : [startedFrom]),
      ...went.map((of) => (direct ? (of.asker ?? of.everyone) : of.everyone)),
    ],
    alone:
      direct || asker === null
        ? []
        : went.flatMap((of) => (of.asker === null ? [] : [of.asker])),
    links: [accounts, refused].filter((url) => url !== undefined),
  };

  function refusalForEveryone(refusal: McpRefusal): SurfaceOutboxFact {
    if (refusal.reason === "new_key") return line("keyNotInside");
    const { tells, text } = slackMcpRefusalSaid(locale, refusal);
    if (
      refusal.reason === "not_connected" ||
      ("account" in refusal && refusal.account === "own")
    ) {
      return confirmationSkipped();
    }
    const { everyone } = slackNoticeShown(tells);
    return everyone === null
      ? {
          tells,
          text: slackPublicLineText(locale, "serverUnnamed"),
          for_members: text,
        }
      : ofServer(everyone, refusal.server);
  }
}

/**
 * The first answer after an attempt that gave none, or after the session went
 * back to its last save, says so once.
 */
function startedFromFact(
  turn: SurfaceUnansweredTurn,
  locale: UserLocale,
): SurfaceOutboxFact | null {
  if (turn.state !== "completed") return null;
  if (turn.startedOver != null) {
    const { startedFresh, startedFreshOutsideUnknown } =
      SLACK_NOTICE_MESSAGES[locale];
    return {
      tells: null,
      text: turn.startedOver.outsideUnknown
        ? [startedFresh, startedFreshOutsideUnknown].join(
            locale === "ja" ? "" : " ",
          )
        : startedFresh,
    };
  }
  if (turn.stoppedUnsaved !== undefined) {
    return {
      tells: "save.fell_back",
      text: stoppedUnsavedText(locale, turn.stoppedUnsaved.savedAt),
    };
  }
  return turn.wentOnFrom === undefined
    ? null
    : {
        tells: "save.fell_back",
        text: wentOnFromSaveText(locale, turn.wentOnFrom),
      };
}

/** The facts a reader is told, each once however many things it is true of. */
const factsTold = (facts: readonly SurfaceOutboxFact[]) =>
  facts.filter(
    ({ text }, at) =>
      text !== "" && facts.findIndex((fact) => fact.text === text) === at,
  );

const tailOf = (facts: readonly SurfaceOutboxFact[]) =>
  factsTold(facts)
    .map(({ text }) => text)
    .join("\n\n");

/** `text` with the facts under it, as a body holds both. */
export function withSlackFacts(
  text: string,
  facts: readonly SurfaceOutboxFact[],
): Pick<SurfaceOutboxBody, "text" | "tail" | "facts"> {
  if (facts.length === 0) return { text };
  const tail = tailOf(facts);
  return {
    text: [text, tail].filter((part) => part !== "").join("\n\n"),
    ...(tail === "" ? {} : { tail }),
    facts,
  };
}

/** The body's own words, without what its facts say after them. */
const textAbove = ({ text, tail }: SurfaceOutboxBody) =>
  tail === undefined ? text : text.slice(0, -tail.length).trimEnd();

/** The facts as the company's members alone read them. */
export const slackFactsForMembers = (
  body: SurfaceOutboxBody & Required<Pick<SurfaceOutboxBody, "facts">>,
) =>
  withSlackFacts(
    textAbove(body),
    body.facts.map(({ tells, text, for_members }) => ({
      tells,
      text: for_members ?? text,
    })),
  );

/**
 * The body apart from its facts, and the facts as grey lines. Where the text
 * no longer ends with them, as once the guard changed one, it says them
 * itself.
 */
export function slackFactLines(
  body: SurfaceOutboxBody,
  drawn: (text: string) => string,
  guard?: (text: string) => string,
): { above: SurfaceOutboxBody; lines: unknown[] } {
  if (
    body.facts === undefined ||
    body.tail === undefined ||
    body.tail !== tailOf(body.facts) ||
    !body.text.endsWith(body.tail)
  ) {
    return { above: body, lines: [] };
  }
  const { tail: _, facts, ...rest } = body;
  return {
    above: { ...rest, text: textAbove(body) },
    lines: factsTold(facts).flatMap(({ tells, text }) =>
      slackFactLine(tells, drawn(text), guard),
    ),
  };
}
