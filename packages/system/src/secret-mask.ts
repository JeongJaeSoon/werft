/**
 * What stands where a person would have read a secret: an answer, a progress
 * note, an approval card. It says what kind of key was there when the finding
 * tells, in the language of the text around it. Logs and what an agent reads
 * keep the one marker of `redaction.ts`.
 *
 * `secret-rules.ts` lists these markers, so masking twice changes nothing.
 */
import { maskTree, REDACTED } from "./redaction.ts";
import {
  type Found,
  findSecrets,
  replaceSecrets,
  SecretFilterError,
} from "./secret-filter.ts";
import {
  LANGUAGE_READ_MAX,
  type TextLanguage,
  textLanguage,
} from "./text-language.ts";
import { WIRE_VALUES, type WireValueShape } from "./wire-values.ts";

const MARKERS: Record<
  TextLanguage,
  {
    value: string;
    key: (kind: string) => string;
    privateKey: string;
    withheld: string;
  }
> = {
  ko: {
    value: "[가린 값]",
    key: (kind) => `[가린 키: ${kind}]`,
    privateKey: "개인 키",
    withheld: "[비밀 값이 있는지 확인하지 못해 보여 주지 않는 글입니다]",
  },
  en: {
    value: "[Hidden value]",
    key: (kind) => `[Hidden key: ${kind}]`,
    privateKey: "private key",
    withheld: "[This text is not shown: it could not be checked for secrets]",
  },
  ja: {
    value: "[伏せた値]",
    key: (kind) => `[伏せたキー: ${kind}]`,
    privateKey: "秘密鍵",
    withheld: "[秘密の値がないか確認できなかったため、表示していない文です]",
  },
};

const PRIVATE_KEY = Symbol("private key");
type Kind = string | typeof PRIVATE_KEY;

/** Whose key a rule finds, by how the rule's id starts. */
const RULE_KINDS: readonly (readonly [string, Kind])[] = [
  ["1password-", "1Password"],
  ["alibaba-", "Alibaba Cloud"],
  ["anthropic-", "Anthropic"],
  ["atlassian-", "Atlassian"],
  ["aws-", "AWS"],
  ["azure-", "Azure"],
  ["cloudflare-", "Cloudflare"],
  ["databricks-", "Databricks"],
  ["digitalocean-", "DigitalOcean"],
  ["discord-", "Discord"],
  ["dropbox-", "Dropbox"],
  ["facebook-", "Facebook"],
  ["gcp-", "Google"],
  ["github-", "GitHub"],
  ["gitlab-", "GitLab"],
  ["grafana-", "Grafana"],
  ["hashicorp-", "HashiCorp"],
  ["heroku-", "Heroku"],
  ["huggingface-", "Hugging Face"],
  ["jwt", "JWT"],
  ["linear-", "Linear"],
  ["microsoft-teams-", "Microsoft Teams"],
  ["notion-", "Notion"],
  ["npm-", "npm"],
  ["openai-", "OpenAI"],
  ["private-key", PRIVATE_KEY],
  ["pypi-", "PyPI"],
  ["sendgrid-", "SendGrid"],
  ["sentry-", "Sentry"],
  ["shopify-", "Shopify"],
  ["slack-", "Slack"],
  ["stripe-", "Stripe"],
  ["telegram-", "Telegram"],
  ["twilio-", "Twilio"],
  ["vault-", "HashiCorp Vault"],
  ["json-web-token", "JWT"],
  ["web-token", "JWT"],
  ["werft-mcp-grant", "Werft"],
];

/** The same by the value, for the rules that find the keys of several. */
const VALUE_KINDS: readonly (readonly [string, Kind])[] = [
  ["ghp_", "GitHub"],
  ["gho_", "GitHub"],
  ["ghu_", "GitHub"],
  ["ghs_", "GitHub"],
  ["ghr_", "GitHub"],
  ["github_pat_", "GitHub"],
  ["xox", "Slack"],
  ["xapp-", "Slack"],
  ["sk-ant-", "Anthropic"],
  ["AKIA", "AWS"],
  ["ASIA", "AWS"],
  ["AIza", "Google"],
  ["npm_", "npm"],
  ["glpat-", "GitLab"],
  ["sk_live_", "Stripe"],
  ["sk_test_", "Stripe"],
  ["rk_live_", "Stripe"],
  ["rk_test_", "Stripe"],
  ...Object.values<WireValueShape>(WIRE_VALUES)
    .filter(({ masked, prefix }) => masked && prefix !== "")
    .flatMap(({ prefix, reads = [] }) => [prefix, ...reads])
    .map((prefix) => [prefix, "Werft"] as const),
];

const kindOf = (value: string, rules: readonly string[]): Kind | undefined =>
  RULE_KINDS.find(([start]) =>
    rules.some((rule) => rule.startsWith(start)),
  )?.[1] ?? VALUE_KINDS.find(([start]) => value.startsWith(start))?.[1];

function markerOf(
  text: string,
  found: readonly Found[],
  { start, end }: Found,
  language: TextLanguage,
): string {
  const markers = MARKERS[language];
  // `start` and `end` span every finding that overlaps: any of them may name
  // the vendor.
  const inside = found.filter((item) => item.start < end && item.end > start);
  const kind = inside
    .filter((item) => item.class === "key")
    .map((item) => kindOf(text.slice(item.start, item.end), [item.rule]))
    .find((named) => named !== undefined);
  if (kind === undefined) return markers.value;
  return markers.key(kind === PRIVATE_KEY ? markers.privateKey : String(kind));
}

const ANY_MARKER = new RegExp(
  [
    REDACTED,
    ...Object.values(MARKERS).flatMap(({ value, key, withheld }) => [
      value,
      key("\n"),
      withheld,
    ]),
  ]
    .map((marker) =>
      marker
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace("\n", "[^\\]\\n]{1,40}"),
    )
    .join("|"),
);

/** Whether part of `text` is hidden in it, in any language or by a log's mark. */
export const showsHidden = (text: string): boolean => ANY_MARKER.test(text);

/** What stands for a value of unknown kind in `text`. */
export const hiddenValueIn = (text: string): string =>
  MARKERS[textLanguage(text) ?? "en"].value;

/** What stands for all of `text` when it could not be checked. */
export const withheldTextFor = (text: string): string =>
  MARKERS[textLanguage(text) ?? "en"].withheld;

/** The strings of `value`, joined, as far as a language is read. */
function wordsOf(value: unknown): string {
  let words = "";
  const walk = (held: unknown): void => {
    if (words.length >= LANGUAGE_READ_MAX) return;
    if (typeof held === "string") words += `${held}\n`;
    else if (Array.isArray(held)) held.forEach(walk);
    else if (held !== null && typeof held === "object")
      Object.values(held).forEach(walk);
  };
  walk(value);
  return words;
}

/**
 * `value` as a person may read it: every key and every value of a setting with
 * a telling name replaced, and nothing else. The markers are in `language`, or
 * in that of the text, or in English when neither says.
 *
 * Throws `SecretFilterError` when a text could not be checked. It may hold a
 * secret then, so the caller shows nothing of it and tries again.
 */
export function maskForReader<T>(value: T, language?: TextLanguage | null): T {
  return maskedFor(value, language, (_, error) => {
    throw error;
  });
}

/**
 * The same for a text that is part of more, such as one event of a turn, which
 * must not be lost with it: a text that could not be checked, after one more
 * try, is left out and a sentence says so in its place.
 */
export function maskOrWithhold<T>(value: T): T {
  return maskedFor(value, null, (text, _, again) => {
    try {
      return again();
    } catch (error) {
      if (!(error instanceof SecretFilterError)) throw error;
      return withheldTextFor(text);
    }
  });
}

function maskedFor<T>(
  value: T,
  language: TextLanguage | null | undefined,
  unchecked: (
    text: string,
    error: SecretFilterError,
    again: () => string,
  ) => string,
): T {
  let around: TextLanguage | undefined;
  const languageOf = (text: string): TextLanguage => {
    const own = language ?? textLanguage(text);
    if (own !== null) return own;
    around ??= textLanguage(wordsOf(value)) ?? "en";
    return around;
  };
  const masked = (text: string): string => {
    const found = findSecrets(text, "answer");
    if (found.length === 0) return text;
    const said = languageOf(text);
    return replaceSecrets(text, found, (item) =>
      markerOf(text, found, item, said),
    );
  };
  return maskTree(value, {
    text: (text) => {
      try {
        return masked(text);
      } catch (error) {
        if (!(error instanceof SecretFilterError)) throw error;
        return unchecked(text, error, () => masked(text));
      }
    },
    hidden: () => MARKERS[languageOf("")].value,
  });
}
