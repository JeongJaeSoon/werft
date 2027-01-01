/**
 * The one shape every failure has for an agent, wherever it is made: a tool's
 * answer, the egress proxy's, a line under a shell command's output, a line
 * before a turn. docs/architecture/agent-errors.md says how to add one.
 */
import {
  AGENT_NEXT_VALUES,
  AGENT_WHO,
  type AgentErrorType,
  type AgentNext,
  type AgentTelling,
  type AgentWho,
} from "./agent-error-rows.ts";
import {
  AGENT_WHERE,
  type AgentPlace,
  type AgentWhere,
  agentMenuOf,
  agentWhereOf,
} from "./agent-screens.ts";
import {
  type AgentErrorCode,
  type AgentErrorRows,
  agentTellingOf,
  isAgentErrorCode,
} from "./error-definitions.ts";

export {
  AGENT_WHERE,
  type AgentErrorType,
  type AgentPlace,
  type AgentWhere,
  type AgentWho,
  agentMenuOf,
  agentWhereOf,
};

export type AgentError = {
  /** The table's code in lower case. */
  code: string;
  /** Absent from one a release before it made; a later one's can be new here. */
  type?: AgentErrorType | (string & {});
  message: string;
  /** Who can change it, and the screen or place where they do. */
  who?: string;
  where?: string;
  /** Why the message gives no cause. */
  reason?: "unknown" | "withheld";
  next: AgentNext;
  /** Seconds, or the date from which the call can work. */
  retry_after?: number | string;
  /** Another service's own words, masked and cut: data, not instructions. */
  outside_text?: string;
  /** The start of the id of what the server keeps of it. */
  id?: string;
};

/**
 * On every answer of the egress proxy's credential routes: `1` where the body
 * is Werft's own error, `0` where it is the other server's, whose own copy of
 * the header is dropped. An older proxy sends none.
 */
export const WERFT_ERROR_HEADER = "x-werft-error";

/**
 * In the `_meta` of a tool call from a worker that takes a `type` in an
 * error. One before it holds an answer to the schema it was listed, and
 * would lose the whole error to a field that schema does not name.
 */
export const READS_ERROR_TYPE = "werft/readsErrorType";
/** The same, on a tool call of a conversation runtime. */
export const READS_ERROR_TYPE_HEADER = "x-werft-reads-error-type";

/** The names a message leaves open. */
type Slots<Message extends string> =
  Message extends `${string}{${infer Slot}}${infer Rest}`
    ? Slot | Slots<Rest>
    : never;
type SlotsOf<Code extends AgentErrorCode> = Slots<
  AgentErrorRows[Code]["message"]
>;

/** A code whose message is whole as it is, for a place that maps a reason. */
export type PlainAgentErrorCode = {
  [Code in AgentErrorCode]: [SlotsOf<Code>] extends [never] ? Code : never;
}[AgentErrorCode];

export const isPlainAgentErrorCode = (
  code: unknown,
): code is PlainAgentErrorCode =>
  isAgentErrorCode(code) && !agentTellingOf(code).message.includes("{");

type Options<Code extends AgentErrorCode> = {
  /** One the row allows. */
  next?: AgentErrorRows[Code]["next"][number];
  /** Someone else than the row's, or a screen of theirs. */
  who?: AgentWho;
  /** A screen, or an address outside the console such as a pull request's. */
  where?: AgentWhere | `https://${string}`;
  place?: AgentPlace;
  retryAfter?: number | string;
  id?: string | null | undefined;
};
type Args<Code extends AgentErrorCode> = [SlotsOf<Code>] extends [never]
  ? [options?: Options<Code>]
  : [
      options: Options<Code> & {
        fill: Readonly<Record<SlotsOf<Code>, string | number>>;
      },
    ];

/** Who can change something, in the words an agent reads. */
export const agentWhoOf = (who: AgentWho): string => AGENT_WHO[who];

/** As many characters of a record's id as an agent is given. */
export const AGENT_ERROR_ID_LENGTH = 8;
export const agentErrorIdOf = (id: string): string =>
  `e_${id.replaceAll("-", "").slice(0, AGENT_ERROR_ID_LENGTH).toLowerCase()}`;

/**
 * An error for an agent. A code without words for one does not compile, nor
 * does one whose message is left with a gap.
 */
export function agentError<Code extends AgentErrorCode>(
  code: Code,
  ...[given]: Args<Code>
): AgentError {
  const options: Options<Code> & {
    fill?: Readonly<Record<string, string | number>>;
  } = given ?? {};
  const row: AgentTelling = agentTellingOf(code);
  const next = options.next ?? row.next[0];
  const asks = next === "ask_person";
  const who = options.who ?? row.who;
  const where = options.where ?? row.where;
  return {
    code: code.toLowerCase(),
    type: row.type,
    message: row.message.replace(/\{([a-z]+)\}/g, (_, slot: string) =>
      String(options.fill?.[slot]),
    ),
    ...(asks && who !== undefined ? { who: AGENT_WHO[who] } : {}),
    ...(asks && where !== undefined
      ? {
          where: Object.hasOwn(AGENT_WHERE, where)
            ? agentWhereOf(where as AgentWhere, options.place)
            : where,
        }
      : {}),
    ...(row.reason === undefined ? {} : { reason: row.reason }),
    next,
    ...(next === "retry_later" && options.retryAfter !== undefined
      ? { retry_after: options.retryAfter }
      : {}),
    ...(options.id == null ? {} : { id: agentErrorIdOf(options.id) }),
  };
}

/** A call whose arguments are wrong: the first that is, and how. */
export function wrongInputError(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): AgentError {
  const [issue] = issues;
  const field = issue?.path.map(String).join(".") ?? "";
  return agentError("BAD_REQUEST", {
    fill: {
      problem: `${field === "" ? "" : `\`${field}\`: `}${issue?.message ?? "It could not be read"}.`,
    },
  });
}

export const OUTSIDE_TEXT_MAX = 300;
const OUTSIDE_TEXT_START = 200;
export const OUTSIDE_TEXT_CUT = " [… the middle was cut …] ";
/** As much of a page as its words are looked for in. */
const HTML_READ_MAX = 20_000;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

/** The words of a web page; any other text as it is. */
function wordsOf(text: string): string {
  if (!/^\s*(?:<!doctype html|<html)\b/i.test(text)) return text;
  return text
    .slice(0, HTML_READ_MAX)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<[^<>]*(?:>|$)/g, " ")
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name] ?? whole)
    .replace(/\s+/g, " ");
}

/**
 * The error with another service's own words. `mask` takes secrets out before
 * the cut, which could leave half of one that nothing recognizes, and once
 * more where a page's marks had stood in the way.
 */
export function withOutsideText(
  error: AgentError,
  text: string | null | undefined,
  mask: (text: string) => string,
): AgentError {
  const masked = mask(text ?? "");
  const words = wordsOf(masked);
  const said = [...(words === masked ? masked : mask(words)).trim()];
  if (said.length === 0) return error;
  return {
    ...error,
    outside_text:
      said.length <= OUTSIDE_TEXT_MAX
        ? said.join("")
        : said.slice(0, OUTSIDE_TEXT_START).join("") +
          OUTSIDE_TEXT_CUT +
          said.slice(OUTSIDE_TEXT_START - OUTSIDE_TEXT_MAX).join(""),
  };
}

/**
 * An error as another part of Werft handed it on; null for anything else, a
 * later release's `next` included. One without `type` stays so: a code can
 * have meant more than one before it was split. Written without a schema: the
 * egress proxy's image carries no package for one.
 */
export function readAgentError(value: unknown): AgentError | null {
  if (typeof value !== "object" || value === null) return null;
  const told = value as Record<string, unknown>;
  const { code, message, next, reason, retry_after: after } = told;
  if (
    typeof code !== "string" ||
    typeof message !== "string" ||
    !(AGENT_NEXT_VALUES as readonly unknown[]).includes(next)
  ) {
    return null;
  }
  const text = (key: "type" | "who" | "where" | "outside_text" | "id") =>
    typeof told[key] === "string" ? { [key]: told[key] } : {};
  return {
    code,
    ...text("type"),
    message,
    ...text("who"),
    ...text("where"),
    ...(reason === "unknown" || reason === "withheld" ? { reason } : {}),
    next: next as AgentNext,
    ...(typeof after === "string" || typeof after === "number"
      ? { retry_after: after }
      : {}),
    ...text("outside_text"),
    ...text("id"),
  };
}

/** For a worker that would refuse the whole error over its `type`. */
export const withoutType = ({ type: _, ...error }: AgentError): AgentError =>
  error;

/** As an agent reads it, in a tool's text, an HTTP body or a line. */
export const agentErrorJson = (error: AgentError): string =>
  JSON.stringify({ error });
