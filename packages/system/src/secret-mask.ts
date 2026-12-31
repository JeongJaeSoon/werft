/**
 * What stands where a person would have read a secret: an answer, a progress
 * note, an approval card. It says what kind of key was there when the finding
 * tells, in the language of the text around it. Logs and what an agent reads
 * keep the one marker of `redaction.ts`.
 *
 * `secret-rules.ts` lists these markers, so masking twice changes nothing.
 */
import { COMPANY_MARKERS, COMPANY_RULE } from "./company-rules.ts";
import { maskTree, REDACTED } from "./redaction.ts";
import {
  byStart,
  type Found,
  findSecrets,
  isTimeSpent,
  type Place,
  replaceSecrets,
  SecretFilterError,
  startingIn,
} from "./secret-filter.ts";
import { type KEY_KINDS, PRIVATE_KEY_KINDS } from "./secret-rules.ts";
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
    withheld: string;
  }
> = {
  ko: {
    value: "[가린 값]",
    key: (kind) => `[가린 키: ${kind}]`,
    withheld: "[비밀 값이 있는지 확인하지 못해 보여 주지 않는 글입니다]",
  },
  en: {
    value: "[Hidden value]",
    key: (kind) => `[Hidden key: ${kind}]`,
    withheld: "[This text is not shown: it could not be checked for secrets]",
  },
  ja: {
    value: "[伏せた値]",
    key: (kind) => `[伏せたキー: ${kind}]`,
    withheld: "[秘密の値がないか確認できなかったため、表示していない文です]",
  },
};

const PRIVATE_KEY = Symbol("private key");
type Kind = (typeof KEY_KINDS)[number] | typeof PRIVATE_KEY;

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

const kindOf = (value: string, rule: string): Kind | undefined =>
  RULE_KINDS.find(([start]) => rule.startsWith(start))?.[1] ??
  VALUE_KINDS.find(([start]) => value.startsWith(start))?.[1];

function markerOf(
  text: string,
  keys: readonly Found[],
  whole: Place,
  language: TextLanguage,
): string {
  const markers = MARKERS[language];
  let ofCompany: Found | undefined;
  // `whole` spans every finding that overlaps: any of them may name the vendor.
  for (const item of startingIn(keys, whole)) {
    if (item.rule === COMPANY_RULE) {
      if (ofCompany?.class !== "key") {
        ofCompany = item.class === "key" ? item : (ofCompany ?? item);
      }
      continue;
    }
    const kind = kindOf(text.slice(item.start, item.end), item.rule);
    if (kind !== undefined) {
      return markers.key(
        kind === PRIVATE_KEY ? PRIVATE_KEY_KINDS[language] : kind,
      );
    }
  }
  return companyMarker(ofCompany?.name ?? "", language);
}

const companyMarker = (name: string, language: TextLanguage): string =>
  name === "" ? MARKERS[language].value : COMPANY_MARKERS[language](name);

const ANY_MARKER = new RegExp(
  [
    REDACTED,
    ...Object.values(MARKERS).flatMap(({ value, key, withheld }) => [
      value,
      key("\n"),
      withheld,
    ]),
    ...Object.values(COMPANY_MARKERS).map((marker) => marker("\n")),
  ]
    .map((marker) =>
      marker
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        // A name, and the number `markHidden` may put after it.
        .replace("\n", "[^\\]\\n]{1,90}"),
    )
    .join("|"),
);

export const showsHidden = (text: string): boolean => ANY_MARKER.test(text);

/** A value hidden in a text, and the mark that stands for it alone there. */
export type HiddenPart = Place & { mark: string; value: string };

export type MarkedText = {
  /** The text as `maskForReader` shows it, no mark in it twice. */
  shown: string;
  parts: HiddenPart[];
};

/**
 * What a person who edits `text` is shown of it: `fillHidden` reads from what
 * they send back which of the hidden values are to stay, and where. Throws as
 * `maskForReader` does.
 */
export function markHidden(text: string): MarkedText {
  const found = findSecrets(text, "answer");
  const keys = byStart(
    found.filter((item) => item.class === "key" || item.rule === COMPANY_RULE),
  );
  const language = textLanguage(text) ?? "en";
  const places: (Place & { mark: string })[] = [];
  const maskedText = replaceSecrets(text, found, (place) => {
    const mark = markerOf(text, keys, place, language);
    places.push({ ...place, mark });
    return mark;
  });
  const used = new Set<string>();
  const parts = places.map(({ start, end, mark }): HiddenPart => {
    const alone =
      !text.includes(mark) && places.filter((p) => p.mark === mark).length < 2;
    let own = mark;
    for (let n = 1; used.has(own) || (!alone && own === mark); n++) {
      const numbered = withNumber(mark, n);
      if (!text.includes(numbered)) own = numbered;
    }
    used.add(own);
    return { start, end, mark: own, value: text.slice(start, end) };
  });
  if (parts.every(({ mark }, at) => mark === places[at]?.mark)) {
    return { shown: maskedText, parts };
  }
  let at = 0;
  const shown = replaceSecrets(text, found, () => parts[at++]?.mark ?? "");
  return { shown, parts };
}

const withNumber = (mark: string, n: number): string =>
  mark.includes(": ")
    ? mark.replace(/\]$/, ` ${n}]`)
    : mark.replace(/\]$/, `: ${n}]`);

/**
 * `edited`, written from what `markHidden` showed of `text`, with each value
 * back where its mark is. `lost`: the marks that are not in it any more.
 * `unknown`: it holds a mark that stands for nothing in `text`. `bare`: the
 * marks whose value the words now around it leave to be seen, so the result is
 * not to be kept. Throws as `maskForReader` does.
 */
export function fillHidden(
  edited: string,
  text: string,
  parts: readonly HiddenPart[],
): { text: string; lost: string[]; unknown: boolean; bare: string[] } {
  const values = new Map(parts.map(({ mark, value }) => [mark, value]));
  let unknown = false;
  let grown = 0;
  const kept: (Place & { mark: string })[] = [];
  const filled = edited.replace(
    new RegExp(ANY_MARKER, "g"),
    (mark, at: number) => {
      const value = values.get(mark);
      if (value === undefined) {
        unknown ||= !text.includes(mark);
        return mark;
      }
      const start = at + grown;
      kept.push({ start, end: start + value.length, mark });
      grown += value.length - mark.length;
      return value;
    },
  );
  const hidden = kept.length === 0 ? [] : byStart(markHidden(filled).parts);
  const covered = ({ start, end }: Place) => {
    let seen = start;
    for (const part of hidden) {
      if (part.start <= seen && part.end > seen) seen = part.end;
    }
    return seen >= end;
  };
  const marksOf = (places: { mark: string }[]) => [
    ...new Set(places.map(({ mark }) => mark)),
  ];
  return {
    text: filled,
    lost: marksOf(parts.filter((p) => !kept.some((k) => k.mark === p.mark))),
    unknown,
    bare: marksOf(kept.filter((place) => !covered(place))),
  };
}

/** What `text` shows around each value hidden in it, in its order. */
export const partsAroundHidden = (text: string): string[] =>
  text.split(ANY_MARKER);

/**
 * `text` with a marker for each place in it. Of places that overlap, the first
 * names what is hidden.
 */
export function withCompanyMarkers(
  text: string,
  places: readonly (Place & { name: string })[],
  /** What says the markers' language where `text` does not. */
  around = text,
): string {
  const language = textLanguage(text) ?? textLanguage(around) ?? "en";
  let shown = "";
  let until = 0;
  for (const { start, end, name } of byStart(places)) {
    if (start >= until) {
      shown += text.slice(until, start) + companyMarker(name, language);
    }
    until = Math.max(until, end);
  }
  return shown + text.slice(until);
}

export const hiddenValueIn = (text: string): string =>
  MARKERS[textLanguage(text) ?? "en"].value;

export const withheldTextFor = (text: string): string =>
  MARKERS[textLanguage(text) ?? "en"].withheld;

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
  return maskedFor(value, language, rethrown);
}

const rethrown = (_: string, error: SecretFilterError): never => {
  throw error;
};

/**
 * The same for what an agent says. It reads `REDACTED` where a value was hidden
 * from it, and may repeat that: a person is shown the marker of theirs. Not for
 * what a person approves, which has to look as it will be sent.
 */
export function maskAnswer<T>(value: T, language?: TextLanguage | null): T {
  return maskedFor(value, language, rethrown, true);
}

/**
 * `maskAnswer` for a text that is part of more, such as one event of a turn, which
 * must not be lost with it: a text that could not be checked, after one more
 * try, is left out and a sentence says so in its place. Once the time for all
 * of them is spent, nothing more is read of any: the sentence is then in the
 * one language of the whole.
 */
export function maskOrWithhold<T>(value: T): T {
  return maskedFor(
    value,
    null,
    (text, _, again, around) => {
      if (isTimeSpent()) return MARKERS[around()].withheld;
      try {
        return again();
      } catch (error) {
        if (!(error instanceof SecretFilterError)) throw error;
        return withheldTextFor(text);
      }
    },
    true,
  );
}

function maskedFor<T>(
  value: T,
  language: TextLanguage | null | undefined,
  unchecked: (
    text: string,
    error: SecretFilterError,
    again: () => string,
    around: () => TextLanguage,
  ) => string,
  /** Whether `REDACTED` in a text becomes the reader's marker too. */
  saidByAgent = false,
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
    const repeats = saidByAgent && text.includes(REDACTED);
    if (found.length === 0 && !repeats) return text;
    const said = languageOf(text);
    const keys = byStart(
      found.filter(
        (item) => item.class === "key" || item.rule === COMPANY_RULE,
      ),
    );
    const shown = replaceSecrets(text, found, (item) =>
      markerOf(text, keys, item, said),
    );
    return repeats ? shown.replaceAll(REDACTED, MARKERS[said].value) : shown;
  };
  return maskTree(value, {
    text: (text) => {
      try {
        return masked(text);
      } catch (error) {
        if (!(error instanceof SecretFilterError)) throw error;
        return unchecked(
          text,
          error,
          () => masked(text),
          () => languageOf(""),
        );
      }
    },
    hidden: () => MARKERS[languageOf("")].value,
  });
}
