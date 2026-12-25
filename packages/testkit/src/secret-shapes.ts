import { randomBytes } from "node:crypto";

/**
 * Fake values in the credential shapes the platform masks, built at run time
 * from pieces so no file holds one. Each comes with near misses just past the
 * edge of its shape, which must stay: a test that sees the value go and the
 * near misses stay shows the shape's condition is what hides it.
 */
export type FakeSecret = {
  shape: string;
  value: string;
  nearMisses: readonly string[];
};

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";

function drawn(alphabet: string, length: number): string {
  return [...randomBytes(length)]
    .map((byte) => alphabet[byte % alphabet.length])
    .join("");
}

const base64url = (text: string) => Buffer.from(text).toString("base64url");

export function fakeSecrets(): FakeSecret[] {
  const slackKind = ["xo", "xb"].join("");
  const pat = ["github", "pat"].join("_");
  const keyEdge = (edge: string, kind: string) =>
    `${"-".repeat(5)}${edge} ${kind} KEY${"-".repeat(5)}`;
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ sub: drawn(DIGITS, 8), iat: Date.now() }),
  );
  // A digit first, so no near miss can start a second token in it.
  const signature = `${drawn(DIGITS, 1)}${drawn(`${LETTERS}${DIGITS}`, 42)}`;
  const word = `${LETTERS}${DIGITS}`;
  const classic = ["gh", "p_"].join("");
  const model = ["s", "k-"].join("");
  const aws = ["AK", "IA"].join("");
  const awsSession = ["AS", "IA"].join("");
  const google = ["AI", "za"].join("");
  const npm = ["np", "m_"].join("");
  return [
    {
      shape: "slack",
      value: `${slackKind}-${drawn(DIGITS, 12)}-${drawn(LETTERS, 24)}`,
      nearMisses: [
        `${slackKind}-${drawn(DIGITS, 9)}`,
        `${["xo", "xz"].join("")}-${drawn(DIGITS, 12)}`,
      ],
    },
    {
      shape: "github_fine_grained",
      value: `${pat}_${drawn(LETTERS, 22)}${drawn(DIGITS, 60)}`,
      nearMisses: [`${pat}_${drawn(LETTERS, 19)}`],
    },
    // One prefix the rule reads by its form, and the two it reads by name.
    ...[
      ["platform_token", "wct_"],
      ["platform_token_long_prefix", "werft_"],
      ["platform_token_trace", "egress-trace-"],
    ].map(([shape = "", prefix = ""]) => ({
      shape,
      value: `${prefix}${drawn(LETTERS.slice(0, 26), 1)}${drawn(word, 42)}`,
      nearMisses: [
        `${prefix}${drawn(LETTERS.slice(0, 26), 1)}${drawn(LETTERS, 38)}`,
        `${prefix}${drawn(LETTERS.slice(26), 43)}`,
      ],
    })),
    {
      shape: "private_key",
      value: `${keyEdge("BEGIN", "RSA PRIVATE")}\n${drawn(LETTERS, 64)}`,
      nearMisses: [keyEdge("BEGIN", "PUBLIC")],
    },
    {
      shape: "jwt",
      value: `${header}.${claims}.${signature}`,
      nearMisses: [`${header.slice(0, 7)}.${claims}.${signature}`],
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
      value: `${classic}${drawn(word, 36)}`,
      nearMisses: [`${classic}${drawn(word, 15)}`],
    },
    // The shortest value each pattern takes, so the length edge has a value on
    // the hidden side as well as a near miss on the shown side.
    {
      shape: "github_classic_shortest",
      value: `${classic}${drawn(word, 16)}`,
      nearMisses: [],
    },
    {
      shape: "model_key",
      value: `${model}${drawn(word, 48)}`,
      nearMisses: [`${model}${drawn(word, 15)}`],
    },
    {
      shape: "model_key_shortest",
      value: `${model}${drawn(word, 16)}`,
      nearMisses: [],
    },
    {
      shape: "aws_access_key",
      value: `${aws}${drawn(`${LETTERS.slice(0, 26)}${DIGITS}`, 16)}`,
      nearMisses: [],
    },
    {
      shape: "aws_session_key",
      value: `${awsSession}${drawn(`${LETTERS.slice(0, 26)}${DIGITS}`, 16)}`,
      nearMisses: [
        `${awsSession}${drawn(LETTERS.slice(0, 26), 15)}`,
        `${awsSession}${drawn(LETTERS.slice(26), 16)}`,
      ],
    },
    {
      shape: "google_api_key",
      value: `${google}${drawn(`${word}-_`, 34)}${drawn(word, 1)}`,
      nearMisses: [`${google}${drawn(word, 34)}`],
    },
    {
      shape: "npm_token",
      value: `${npm}${drawn(word, 36)}`,
      nearMisses: [
        `${npm}${drawn(word, 35)}`,
        `${npm}config_${drawn(LETTERS.slice(26), 30)}`,
      ],
    },
  ];
}
