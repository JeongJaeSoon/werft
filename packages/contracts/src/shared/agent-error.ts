/**
 * The one shape every failure has for an agent, wherever it is made: a tool's
 * answer, the egress proxy's, a line under a shell command's output, a line
 * before a turn. docs/architecture/agent-errors.md says how to add one.
 */
import {
  AGENT_NEXT_VALUES,
  AGENT_WHERE,
  AGENT_WHO,
  type AgentNext,
  type AgentTelling,
  type AgentWhere,
  type AgentWho,
} from "./agent-error-rows.ts";
import {
  type AgentErrorCode,
  type AgentErrorRows,
  agentTellingOf,
  isAgentErrorCode,
} from "./error-definitions.ts";

export { AGENT_WHERE, type AgentWhere, type AgentWho };

export type AgentError = {
  /** The table's code in lower case. */
  code: string;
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

/** What an error's `where` is told with; absent, the way there in words. */
export type AgentPlace = { consoleOrigin: string | null; agentId?: string };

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

/** Where a console screen is: its address, or the way there in words. */
export function agentWhereOf(
  where: AgentWhere,
  { consoleOrigin, agentId }: AgentPlace = { consoleOrigin: null },
): string {
  const { path, menu } = AGENT_WHERE[where];
  if (consoleOrigin === null) return `Werft console: ${menu}`;
  if (path.includes("{agent}") && agentId === undefined) {
    return `Werft console: ${menu}`;
  }
  return `${consoleOrigin.replace(/\/+$/, "")}${path.replace("{agent}", encodeURIComponent(agentId ?? ""))}`;
}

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

/**
 * The error with another service's own words. `mask` takes secrets out before
 * the cut, which could leave half of one that nothing recognizes.
 */
export function withOutsideText(
  error: AgentError,
  text: string | null | undefined,
  mask: (text: string) => string,
): AgentError {
  const said = mask(text ?? "").trim();
  if (said === "") return error;
  const cut = [...said].slice(0, OUTSIDE_TEXT_MAX).join("");
  return { ...error, outside_text: cut };
}

/**
 * An error as another part of Werft handed it on; null for anything else, a
 * later release's `next` included. Written without a schema: the egress
 * proxy's image carries no package for one.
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
  const text = (key: "who" | "where" | "outside_text" | "id") =>
    typeof told[key] === "string" ? { [key]: told[key] } : {};
  return {
    code,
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

/** As an agent reads it, in a tool's text, an HTTP body or a line. */
export const agentErrorJson = (error: AgentError): string =>
  JSON.stringify({ error });
