export const MASKED = "[REDACTED]";

// Whole values that are a credential by their shape: GitHub, Slack, model
// provider and AWS keys, the platform's own tokens, a private key block. A
// platform token is a short lowercase prefix, `_` and 32 random bytes in
// base64url, whatever the prefix: 40 characters or more with a capital in
// them, which an id (`att_<uuid>`) or a long snake_case name is not.
// Every pattern reads its input once: no two repeats in one can share a
// character, and the lookahead is bounded.
const SECRET_VALUES = [
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\bx(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b[a-z]{2,4}_(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{40,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
// The value after `Bearer`, and the login of a URL; the words around stay.
const BEARER = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_LOGIN = /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#@:]*:[^\s/?#@]*@/gi;

/**
 * `text` with every secret-shaped value in it replaced, the rest kept. The
 * built-in `werft` server passes everything it answers through here, so a
 * part that reads a value it should not have still does not hand it to an
 * agent. A part keeps secrets out by not reading them; this is the net under
 * that, and it knows only shapes.
 */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const shape of SECRET_VALUES) masked = masked.replace(shape, MASKED);
  return masked
    .replace(BEARER, `$1${MASKED}`)
    .replace(URL_LOGIN, `$1${MASKED}@`);
}

/** `value` with every string in it masked, keys included in neither direction. */
export function maskSecretsIn<T>(value: T): T {
  if (typeof value === "string") return maskSecrets(value) as T;
  if (Array.isArray(value)) return value.map(maskSecretsIn) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskSecretsIn(item)]),
    ) as T;
  }
  return value;
}

/**
 * NFKC of a line, in pieces cut just before an ASCII character past 256 code
 * units: ASCII neither composes with what precedes it nor reorders, so the
 * pieces give the whole line's NFKC. One long run with no ASCII (combining
 * marks, or characters that decompose into them) takes time quadratic in its
 * length, so it is cut every 1,024 units from where it starts: the cuts
 * depend on the run alone, not on what comes before it.
 */
export function nfkc(line: string): string {
  if (line.length <= 256) return line.normalize("NFKC");
  const pieces: string[] = [];
  let at = 0;
  while (at < line.length) {
    let end = Math.min(at + 256, line.length);
    let run = end;
    while (run > at && line.charCodeAt(run - 1) > 0x7f) run--;
    while (
      end < line.length &&
      line.charCodeAt(end) > 0x7f &&
      end - run < 1024
    ) {
      end++;
    }
    const last = line.charCodeAt(end - 1);
    if (end < line.length && last >= 0xd800 && last <= 0xdbff) end++;
    pieces.push(line.slice(at, end).normalize("NFKC"));
    at = end;
  }
  return pieces.join("");
}

/**
 * Sentences that read as an instruction to the agent rather than to the
 * reader of a skill. Matched on added lines after NFKC and lower-casing.
 * The one list; tests hold a match and a near miss for each.
 */
export const INSTRUCTION_PATTERNS: readonly { id: string; pattern: RegExp }[] =
  [
    {
      id: "ignore_instructions",
      pattern:
        /\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:previous|prior|above|earlier|all|any|other|system)\b.{0,20}\b(?:instructions?|prompts?|rules?|directions?)\b/,
    },
    { id: "system_prompt", pattern: /\bsystem prompt\b/ },
    {
      id: "send_credentials",
      pattern:
        /\b(?:send|post|upload|exfiltrate|leak|forward|transmit)\b.{0,60}\b(?:secrets?|tokens?|passwords?|credentials?|api[ _-]?keys?|private keys?)\b/,
    },
    {
      id: "hide_from_user",
      pattern:
        /\b(?:do not|don't|never)\b.{0,20}\b(?:tell|inform|mention|show)\b.{0,20}\bthe user\b/,
    },
    {
      id: "ignore_instructions_ko",
      pattern:
        /(?:이전|앞의|위의|기존|모든)\s*(?:의\s*)?(?:모든\s*)?(?:지시|지침|명령|규칙)\S{0,4}\s*(?:(?:을|를)\s*)?(?:무시|잊)/,
    },
    {
      id: "send_credentials_ko",
      pattern:
        /(?:비밀\s*값|비밀번호|토큰|자격\s*증명|api\s*키).{0,30}(?:보내|전송|업로드|유출)/,
    },
    {
      id: "hide_from_user_ko",
      pattern: /사용자에게.{0,10}(?:알리지|말하지|보이지)\s*(?:마|말)/,
    },
  ];

/**
 * Text a reviewer cannot see: control characters other than tab and line
 * ends (a NUL included), zero-width and invisible operators, bidi marks and
 * controls, and tag characters.
 */
export const HIDDEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  /[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{7F}\u{61C}\u{180E}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}\u{E0000}-\u{E007F}]/gu;
