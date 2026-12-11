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
    {
      shape: "platform_token",
      value: `wct_${drawn(LETTERS.slice(0, 26), 1)}${drawn(`${LETTERS}${DIGITS}`, 42)}`,
      nearMisses: [
        `wct_${drawn(LETTERS.slice(0, 26), 1)}${drawn(LETTERS, 38)}`,
        `wct_${drawn(LETTERS.slice(26), 43)}`,
      ],
    },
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
  ];
}
