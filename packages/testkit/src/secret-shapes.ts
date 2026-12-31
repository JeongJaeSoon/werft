/**
 * Fake secrets for tests, the one place they come from. No file holds a value
 * shaped like a secret, whole or in pieces: each is made while the test runs,
 * by `@94soon/secret-filter/fake` for the keys of vendors and here for Werft's
 * own. Everything follows one seed, which a run prints once; `FAKE_SEED=<seed>`
 * makes the same values again.
 */
import { createHash } from "node:crypto";
import { Filter, SecretFilterError } from "@94soon/secret-filter";
import { type Fake, fake, rules, seed } from "@94soon/secret-filter/fake";

/**
 * A fake for one rule or shape of the package, such as `github-pat` or
 * `password`. `another` tells two of the same kind apart.
 */
export const fakeSecret = (name: string, another = 0): string =>
  fake(name, (seed() + another) % 2 ** 32).value;

/** One fake for each rule of the package, in a text its rule reads. */
export const fakeOfEveryRule = (another = 0): Fake[] =>
  rules.map((name) => fake(name, (seed() + another) % 2 ** 32));

/** A text of `length` characters that runs into the limit of a direct search. */
export function slowToSearch(length: number): string {
  const { text } = fake("generic-api-key", seed());
  return text.repeat(Math.ceil(length / text.length)).slice(0, length);
}

/**
 * `text` with `value` told and not shown. A failed comparison prints what it
 * was given, so a text that should have lost a secret goes through this first.
 */
export const unsaid = (text: string, value: string): string =>
  text.replaceAll(value, "<the value, still there>");

/**
 * Runs `run` while the checks for secrets on this thread, or the first `times`
 * of them, run out of their time with no work done, as on a machine that
 * stands still.
 */
export function whileChecksFail<T>(
  run: () => T | Promise<T>,
  times = Number.POSITIVE_INFINITY,
): Promise<T> {
  const { find } = Filter.prototype;
  let failed = 0;
  return whileFinding(function (this: Filter, ...asked) {
    if (failed++ < times) {
      throw new SecretFilterError("TIME_LIMIT", "made to fail by a test");
    }
    return find.apply(this, asked);
  }, run);
}

/** Runs `run` while each check on this thread works `ms` longer than it needs. */
export function whileChecksTake<T>(
  ms: number,
  run: () => T | Promise<T>,
): Promise<T> {
  const { find } = Filter.prototype;
  return whileFinding(function (this: Filter, ...asked) {
    workFor(ms);
    return find.apply(this, asked);
  }, run);
}

/** Keeps the thread at work for `ms`, a stop of the machine not counted. */
export function workFor(ms: number): void {
  const worked = () => {
    const { user, system } = process.threadCpuUsage();
    return (user + system) / 1_000;
  };
  const until = worked() + ms;
  while (worked() < until);
}

/** Runs `run` with `finding` in place of the search of every filter here. */
export async function whileFinding<T>(
  finding: Filter["find"],
  run: () => T | Promise<T>,
): Promise<T> {
  const { find } = Filter.prototype;
  Filter.prototype.find = finding;
  try {
    return await run();
  } finally {
    Filter.prototype.find = find;
  }
}

/** `length` bytes that follow the seed, others for each `label`. */
export function fakeBytes(label: string, length: number): Buffer {
  const blocks: Buffer[] = [];
  for (let block = 0; block * 32 < length; block++) {
    blocks.push(
      createHash("sha256").update(`${seed()} ${label} ${block}`).digest(),
    );
  }
  return Buffer.concat(blocks).subarray(0, length);
}

const CAPITALS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SMALL = CAPITALS.toLowerCase();
const DIGITS = "0123456789";
// The kind of character at each place, over and over.
const KINDS = {
  hex: ["abcdef", DIGITS],
  letters: [CAPITALS, CAPITALS, SMALL],
  base64url: [CAPITALS, DIGITS, SMALL, CAPITALS, DIGITS, SMALL, "-_"],
};

/**
 * `length` random characters for `label`, the kinds of character in a fixed
 * order, so that every seed makes a value of one shape.
 */
export function fakeRandom(
  label: string,
  length: number,
  alphabet: keyof typeof KINDS = "base64url",
): string {
  const kinds = KINDS[alphabet];
  return Array.from(fakeBytes(label, length), (byte, at) => {
    const kind = kinds[at % kinds.length] ?? DIGITS;
    return kind[byte % kind.length];
  }).join("");
}

/** A token as Werft mints them: a prefix and 32 random bytes in base64url. */
export const fakeWerftToken = (prefix: string, another = 0): string =>
  `${prefix}${fakeBytes(`${prefix} ${another}`, 32).toString("base64url")}`;

/** Lowercase letters that spell nothing. */
const fakeLetters = (label: string, length: number): string =>
  [...fakeBytes(label, length)]
    .map((byte) => String.fromCharCode(97 + (byte % 26)))
    .join("");

/**
 * One value per form Werft hides, with near misses just past its edge, which
 * must stay: a test that sees the value go and the near misses stay shows the
 * rule's condition is what hides it.
 */
export type FakeSecret = {
  shape: string;
  value: string;
  nearMisses: readonly string[];
};

export function fakeSecrets(): FakeSecret[] {
  const slack = fakeSecret("slack-bot-token");
  const fineGrained = fakeSecret("github-fine-grained-pat");
  const classic = fakeSecret("github-pat");
  const model = fakeSecret("openai-api-key");
  const aws = fakeSecret("aws-access-token");
  const google = fakeSecret("gcp-api-key");
  const npm = fakeSecret("npm-access-token");
  const issued = fakeSecret("jwt");
  const key = fakeSecret("private-key");
  const signed = fakeBytes("signature", 32).toString("base64url");
  // A JSON Web Token is base64url all through.
  const jwt = issued.replace(/[^0-9A-Za-z_.-]/g, "A");
  // Two small letters and `_` at its start would make the signature a token of
  // Werft by itself, and the near misses that hold it would rightly go.
  const signature = signed.replace(/^([a-z]{2})_/, "$1-");
  const claims = Buffer.from(
    JSON.stringify({ sub: fakeLetters("subject", 8), iat: 1_700_000_000 }),
  ).toString("base64url");
  return [
    { shape: "slack", value: slack, nearMisses: [slack.slice(0, 14)] },
    {
      shape: "github_fine_grained",
      value: fineGrained,
      nearMisses: [fineGrained.slice(0, 30)],
    },
    // One prefix the rule reads by its form, and the one it reads by name.
    ...[
      ["platform_token", "wct_"],
      ["platform_token_long_prefix", "werft_"],
    ].map(([shape = "", prefix = ""]) => {
      const value = fakeWerftToken(prefix);
      return {
        shape,
        value,
        nearMisses: [value.slice(0, prefix.length + 39), value.toLowerCase()],
      };
    }),
    {
      // Cut off before its last line, as a log that ran out of room has it.
      shape: "private_key",
      value: key.slice(0, key.lastIndexOf("-----END")).trimEnd(),
      nearMisses: [(key.split("\n")[0] ?? "").replace("PRIVATE", "PUBLIC")],
    },
    {
      shape: "jwt",
      value: jwt,
      nearMisses: [jwt.split(".").slice(0, 2).join(".")],
    },
    {
      shape: "mcp_grant",
      value: `v1.${claims}.${signature}`,
      nearMisses: [
        `v1.${claims.slice(0, 7)}.${signature}`,
        `v1.${claims}.${signature.slice(0, 7)}`,
        `v1.${signature}.${signature}`,
      ],
    },
    {
      shape: "github_classic",
      value: classic,
      nearMisses: [classic.slice(0, 19)],
    },
    // The shortest value a rule takes, so the edge of its length has a value on
    // the hidden side as well as a near miss on the shown side.
    {
      shape: "github_classic_shortest",
      value: classic.slice(0, 20),
      nearMisses: [],
    },
    { shape: "model_key", value: model, nearMisses: [model.slice(0, 18)] },
    {
      shape: "model_key_shortest",
      value: model.slice(0, 19),
      nearMisses: [],
    },
    {
      shape: "aws_access_key",
      value: aws,
      nearMisses: [
        aws.slice(0, 19),
        `${aws.slice(0, 4)}${aws.slice(4).toLowerCase()}`,
      ],
    },
    {
      shape: "google_api_key",
      value: google,
      nearMisses: [google.slice(0, 38)],
    },
    {
      shape: "npm_token",
      value: npm,
      nearMisses: [
        npm.slice(0, 39),
        `${npm.slice(0, 4)}config_${fakeLetters("npm", 30)}`,
      ],
    },
  ];
}
