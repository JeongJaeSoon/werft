/**
 * What the platform keeps out of its logs, its audit export, its telemetry and
 * what it hands an agent. The shapes of secrets are `secret-filter.ts`'s; here
 * is what belongs to those texts alone: the value after a sensitive name to
 * the end of the text, the values of sensitive keys, and the message bodies a
 * log leaves out unless asked for them. What a person reads is masked by
 * `secret-mask.ts`.
 *
 * Imports only files beside it, so the egress proxy copies them in and runs
 * the same rules.
 */
import {
  findSecrets,
  inOneLimit,
  replaceSecrets,
  SecretFilterError,
} from "./secret-filter.ts";

export const REDACTED = "[REDACTED]";

/** The first and last line of a private key block, for text cut into lines. */
export const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
export const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

// Names whose value is a secret. A key holding a number or a boolean keeps
// it: `input_tokens: 345` is a count. Neither is a `tokenizer` a token, nor a
// path a secret: an approval has to say which file it touches.
const SENSITIVE_KEY =
  /authorization|cookie|token(?!i[sz])|secret|password|credential|api[-_]?key|access[-_]?key|private[-_]?key|(?:^|_)home$/i;
// The part of a key that counts tokens, in snake_case: `max_tokens`,
// `cache_read_input_tokens`, `token_count`. A caller may write the count as a
// string.
const TOKEN_COUNT =
  /(?<![a-z0-9])(?:(?:max|min|total|num)(?:_[a-z]+)?_tokens?|(?:input|output|prompt|completion|reasoning|thinking|cached?|used|remaining|budget)_tokens|tokens?_(?:count|limit|budget|usage|used|size|window))(?![a-z0-9])/g;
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

// The rules that find a value by where it stands: a header, a URL's login.
const FOUND_BY_PLACE =
  /^(?:bearer-|bracketed-value$|curl-auth-|url-|sidekiq-sensitive-url$)/;

export type LogFields = Readonly<Record<string, unknown>>;

/**
 * `text` with every value replaced that its shape alone gives away. Throws
 * `SecretFilterError` when it could not be checked: nothing of it may be
 * handed on then.
 */
export function maskSecretShapes(text: string): string {
  return replaceSecrets(text, findSecrets(text, "shapes"), () => REDACTED);
}

/**
 * How many credential-shaped values the strings anywhere in `value` hold, as
 * `maskSecretShapes` takes them. What only a name or a place says is a secret
 * (`token: …`, `Bearer …`, a URL's login) is not counted: ordinary words are
 * masked by those too. A text that could not be checked counts as one, since
 * it is hidden whole.
 */
export function countSecretShapes(value: unknown): number {
  if (typeof value === "string") {
    let count = 0;
    let end = 0;
    try {
      for (const item of findSecrets(value, "shapes")
        .filter(({ rule }) => !FOUND_BY_PLACE.test(rule))
        .sort((a, b) => a.start - b.start)) {
        // Several rules may find one value.
        if (item.start >= end) count += 1;
        end = Math.max(end, item.end);
      }
    } catch (error) {
      if (!(error instanceof SecretFilterError)) throw error;
      return 1;
    }
    return count;
  }
  if (value === null || typeof value !== "object") return 0;
  return inOneLimit(() =>
    Object.values(value).reduce<number>(
      (sum, entry) => sum + countSecretShapes(entry),
      0,
    ),
  );
}

/**
 * `text` as a log shows it: what `findSecrets` takes for a log, and the value
 * after a sensitive name. A `name=value` loses just its value when the value
 * visibly ends, and a JSON key just its string, between the quotes. Otherwise
 * (`name: value`, escapes, a value on the next line) nothing after the name
 * says where the value ends, so the rest of the text goes.
 *
 * Never throws, since the line has to be written whatever is in it. A text
 * that could not be checked is left out, and the reason stands in its place.
 */
export function sanitizeText(value: string): string {
  return shownInLog(value, withheld);
}

const withheld = (error: SecretFilterError): string =>
  `[text withheld: secret check failed, ${error.code}]`;

/** Says nothing of the text: the same check may be done another time. */
export const isUnfinishedCheck = (error: unknown): boolean =>
  error instanceof SecretFilterError &&
  (error.code === "TIME_LIMIT" || error.code === "CRASH");

function shownInLog(
  value: string,
  unchecked: (error: SecretFilterError) => string,
): string {
  let text: string;
  try {
    text = replaceSecrets(value, findSecrets(value, "log"), () => REDACTED);
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return unchecked(error);
  }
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

function sensitiveKey(key: string): boolean {
  if (!SENSITIVE_KEY.test(key)) return false;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();
  return SENSITIVE_KEY.test(words.replace(TOKEN_COUNT, ""));
}

const sensitive = (key: string, value: unknown): boolean =>
  value !== null &&
  typeof value !== "number" &&
  typeof value !== "boolean" &&
  sensitiveKey(key);

export type TreeMask = {
  readonly text: (text: string) => string;
  /** What stands for the value of a sensitive key. */
  readonly hidden: () => string;
  /** Whether a key is left out with its value. */
  readonly omit?: (key: string) => boolean;
};

export function maskTree<T>(value: T, mask: TreeMask): T {
  const walk = (held: unknown): unknown => {
    if (typeof held === "string") return mask.text(held);
    if (Array.isArray(held)) return held.map(walk);
    if (held === null || typeof held !== "object") return held;
    const masked: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(held)) {
      if (sensitive(key, item)) masked[key] = mask.hidden();
      else if (mask.omit?.(key) !== true) masked[key] = walk(item);
    }
    return masked;
  };
  return inOneLimit(() => walk(value) as T);
}

const isMessageBody = (key: string): boolean =>
  MESSAGE_BODY_KEY.test(key) || MESSAGE_BODY_CAMEL.test(key);

/**
 * `fields` with each sensitive key's value replaced and every string in them
 * through `sanitizeText`. Message bodies are left out unless
 * `includeMessageBodies`: a log asks for them only when it needs them.
 */
export function sanitizeFields(
  fields: LogFields,
  includeMessageBodies = false,
): LogFields {
  return maskTree(fields, {
    text: sanitizeText,
    hidden: () => REDACTED,
    ...(includeMessageBodies ? {} : { omit: isMessageBody }),
  });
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

/** Any value as an exported record shows it: `sanitizeFields`, every body kept. */
export function redactValue<T>(value: T): T {
  return maskTree(value, { text: sanitizeText, hidden: () => REDACTED });
}

/**
 * `redactValue` for a record that is kept as it goes out. Throws where a check
 * was not finished (`isUnfinishedCheck`): the caller sends nothing of the
 * record and asks again. A text the filter never takes is left out as above.
 */
export function redactRecord<T>(value: T): T {
  return redactWith(value, (error) => {
    if (isUnfinishedCheck(error)) throw error;
    return withheld(error);
  });
}

/** `redactValue`, thrown for any text that could not be checked. */
export function redactWhole<T>(value: T): T {
  return redactWith(value, (error) => {
    throw error;
  });
}

function redactWith<T>(
  value: T,
  unchecked: (error: SecretFilterError) => string,
): T {
  return maskTree(value, {
    text: (text) => shownInLog(text, unchecked),
    hidden: () => REDACTED,
  });
}
