/**
 * What the platform keeps out of its logs, its session events and what it
 * hands an agent: values shaped like a credential, the login in a URL, the
 * value after a sensitive name and the values of sensitive keys. Each takes
 * only what it points at; the words around stay. The log also leaves out
 * message bodies unless asked for them.
 *
 * Imports only the list of the platform's own values, so the egress proxy,
 * whose image installs nothing, copies the two files in and runs the same
 * rules.
 */
import { WIRE_VALUES, type WireValueShape } from "./wire-values.ts";

export const REDACTED = "[REDACTED]";

// The prefixes of the platform's own values that are longer than the form
// below allows for.
const LONG_PREFIXES = Object.values<WireValueShape>(WIRE_VALUES)
  .filter(({ masked }) => masked)
  .flatMap(({ prefix, reads = [] }) => [prefix, ...reads])
  .filter((prefix) => prefix.length >= 5);

// Whole values that are a credential by their shape: GitHub, Slack, npm, model
// provider, Google and AWS keys, the platform's own tokens, its built-in MCP
// servers' grant (`v1.<JSON in base64url>.<signature>`), a JWT, a private key
// block. A platform token is a prefix and 32 random bytes in base64url. The
// prefix is a short lowercase word and `_`, whatever the word, or one of
// `LONG_PREFIXES`; after it come 40 characters or more with a capital in
// them, which an id (`att_<uuid>`), a cookie's name (`werft_session`) or a
// long snake_case name is not. Every pattern reads its input once: no two
// repeats in one can share a character, and the lookahead is bounded. The
// shapes that span other shapes go first: a JWT's parts can read as a
// platform token, and a key block holds anything.
// A value or a name starts after anything but a letter or a digit, written
// `(?<![A-Za-z0-9])` in every pattern below, and a value of fixed length ends
// before one, written `(?![A-Za-z0-9])`. `\b` is neither: `_` is a word
// character, so it sees no edge in `E_<value>_next`. A platform token and a
// grant also start after a percent-encoded character, encoded once or twice
// (`%3D`, `%253D`): both travel in addresses.
const SECRET_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<=^|[^A-Za-z0-9]|%(?:25)?[0-9A-Fa-f]{2})v1\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])x(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])A[KS]IA[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
  new RegExp(
    `(?<=^|[^A-Za-z0-9]|%(?:25)?[0-9A-Fa-f]{2})(?:[a-z]{2,4}_|${LONG_PREFIXES.join("|")})(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{40,}`,
    "g",
  ),
];
// The value after `Bearer`; the word stays. `<token>` in prose is no value.
const BEARER = /(?<![A-Za-z0-9])(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
// Only the login goes: the rest of the URL is what says which call failed.
// Up to the authority's last `@`, as a URL parser reads an unescaped one in
// the password. The scheme is bounded so a long dotted word cannot make
// this quadratic.
const URL_LOGIN = /(?<![A-Za-z0-9])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#]*@/gi;

/** The first and last line of a private key block, for text cut into lines. */
export const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
export const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

// Names whose value is a secret. A key holding a number or a boolean keeps
// it: `input_tokens: 345` is a count. Paths are not secrets: an approval has
// to say which file it touches.
const SENSITIVE_KEY =
  /authorization|cookie|token|secret|password|credential|api[-_]?key|access[-_]?key|private[-_]?key|(?:^|_)home$/i;
// The same names written in text, `name=value`, `name: value` or a JSON
// key, `"name": "value"`.
const SENSITIVE_NAME =
  /(?<![A-Za-z0-9])(?:authorization|cookie|token|secret|password|credential|api[-_ ]?key|auth[-_ ]?token|access[-_ ]?key|private[-_ ]?key)\b("?)\s*([:=])[ \t]*/gi;
// One plain word, or one quoted string with nothing to expand.
const PLAIN_VALUE = /"[^"\\$`\n]*"|'[^'\n]*'|[^\s"'\\$`&;|<>()]+/y;
const JSON_STRING = /"(?:[^"\\\n]|\\.)*"/y;
const VALUE_END = /[\s&;|)]|$/y;
// Log fields that carry what a user or an engine said: left out of a log
// unless asked for. `input_id` and `error_message` are not bodies.
const MESSAGE_BODY_KEY =
  /^(?:messages?|inputs?|outputs?)$|(?:^|[_-])(?:body|content|prompt|transcript)s?$/i;
const MESSAGE_BODY_CAMEL = /[a-z0-9](?:Body|Content|Prompt|Transcript)s?$/;

export type LogFields = Readonly<Record<string, unknown>>;

/** `text` with every credential-shaped value and every URL login replaced. */
export function maskSecretShapes(text: string): string {
  let masked = text.replace(URL_LOGIN, `$1${REDACTED}@`);
  for (const shape of SECRET_SHAPES) masked = masked.replace(shape, REDACTED);
  return masked.replace(BEARER, `$1${REDACTED}`);
}

/**
 * How many credential-shaped values the strings anywhere in `value` hold, as
 * `maskSecretShapes` takes them. What only a name or a place says is a secret
 * (`token: …`, `Bearer …`, a URL's login) is not counted: ordinary words are
 * masked by those too.
 */
export function countSecretShapes(value: unknown): number {
  if (typeof value === "string") {
    let count = 0;
    let left = value;
    for (const shape of SECRET_SHAPES) {
      left = left.replace(shape, () => {
        count += 1;
        return REDACTED;
      });
    }
    return count;
  }
  if (value === null || typeof value !== "object") return 0;
  return Object.values(value).reduce<number>(
    (sum, entry) => sum + countSecretShapes(entry),
    0,
  );
}

/**
 * `text` as a log or an event shows it: `maskSecretShapes`, and the value
 * after a sensitive name. A `name=value` loses just its value when the value
 * visibly ends, and a JSON key just its string, between the quotes. Otherwise (`name: value`, escapes, a value on the next line)
 * nothing after the name says where the value ends, so the rest of the text
 * goes.
 */
export function sanitizeText(value: string): string {
  const text = maskSecretShapes(value);
  let shown = "";
  let from = 0;
  for (const name of text.matchAll(SENSITIVE_NAME)) {
    if (name.index < from) continue;
    const start = name.index + name[0].length;
    if (name[1] === '"' && name[2] === ":") {
      JSON_STRING.lastIndex = start;
      const json = JSON_STRING.exec(text);
      if (json !== null) {
        shown += text.slice(from, start + 1) + REDACTED;
        from = start + json[0].length - 1;
        continue;
      }
    }
    if (name[2] === "=") {
      PLAIN_VALUE.lastIndex = start;
      const plain = PLAIN_VALUE.exec(text);
      if (plain !== null) {
        const end = start + plain[0].length;
        VALUE_END.lastIndex = end;
        if (VALUE_END.test(text)) {
          shown += text.slice(from, start) + REDACTED;
          from = end;
          continue;
        }
      }
    }
    return shown + text.slice(from, start) + REDACTED;
  }
  return shown + text.slice(from);
}

function sensitive(key: string, value: unknown): boolean {
  return (
    SENSITIVE_KEY.test(key) &&
    value !== null &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  );
}

function isMessageBody(key: string): boolean {
  return MESSAGE_BODY_KEY.test(key) || MESSAGE_BODY_CAMEL.test(key);
}

function sanitizeValue(value: unknown, includeMessageBodies: boolean): unknown {
  if (typeof value === "string") return sanitizeText(value);
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeValue(entry, includeMessageBodies));
  }
  if (value !== null && typeof value === "object") {
    return sanitizeFields(
      value as Readonly<Record<string, unknown>>,
      includeMessageBodies,
    );
  }
  return value;
}

/**
 * `fields` with each sensitive key's value replaced and every string in them
 * through `sanitizeText`. Message bodies are left out unless
 * `includeMessageBodies`: a log asks for them only when it needs them, and a
 * session event is the body itself.
 */
export function sanitizeFields(
  fields: LogFields,
  includeMessageBodies = false,
): LogFields {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (sensitive(key, value)) {
      sanitized[key] = REDACTED;
      continue;
    }
    if (!includeMessageBodies && isMessageBody(key)) continue;
    sanitized[key] = sanitizeValue(value, includeMessageBodies);
  }
  return sanitized;
}

/**
 * A query string, without its `?`, as a request record keeps it: each name
 * before an `=` stays and everything else is `***`, a part without one whole.
 * Unreadable, all of it goes. Masking twice changes nothing.
 */
export function maskedQuery(query: string): string {
  try {
    decodeURIComponent(query);
  } catch {
    return "***";
  }
  return query
    .split("&")
    .map((pair) => {
      const at = pair.indexOf("=");
      if (at >= 0) return `${pair.slice(0, at)}=***`;
      return pair === "" ? "" : "***";
    })
    .join("&");
}

/** Any value as a session event shows it: `sanitizeFields` with every body kept. */
export function redactValue<T>(value: T): T {
  return sanitizeValue(value, true) as T;
}
