/**
 * What Werft adds to the rules of `@94soon/secret-filter`, in the format of
 * gitleaks with `class` added: the values Werft makes itself, by the list in
 * `wire-values.ts`, and forms of known keys that the package takes only at
 * their full length or before certain characters.
 *
 * A rule of class `guess` here is for logs alone: it hides more than a person
 * reading an answer should lose. `secret-filter.ts` says where the others are
 * for: `generic-described-value` and `generic-id-value`.
 *
 * The patterns are read as Go reads them, without lookaround. A value or a
 * name starts after anything but a letter or a digit. `\b` is not that: `_`
 * is a word character, so it sees no edge in `E_<value>`.
 */
import { WIRE_VALUES, type WireValueShape } from "./wire-values.ts";

const START = "(?:^|[^0-9A-Za-z])";
const END = "(?:[^0-9A-Za-z]|$)";
// Werft's own values travel in addresses, percent-encoded once or twice.
const START_IN_ADDRESS = "(?:^|[^0-9A-Za-z]|%(?:25)?[0-9A-Fa-f]{2})";

// ASCII without spaces, quotes and what stands around a value.
const WORD_CHARACTER = "[!#-&(-;=?-\\[\\]-_a-~]";
export const SECRET_NAME =
  "(?:token|secret|password|credential|(?:api|access|private)[ _-]?key)";
// What a document puts around a name and its colon, and before a value: a
// quote, bold, code, the edge of a table's cell, or a marker in brackets.
const NAMES = `["'\`*_)\\]]{0,4}[ \\t]*[:=]`;
const OPENS =
  "(?:\\*\\*)?[ \\t]*(?:\\|[ \\t]*)?(?:\\[[^\\]\\n]{1,40}\\][ \\t]*)?(?:\\*\\*)?\\\\*[\"'`]{0,3}";
// An end of line, empty lines, and the line that opens a block of code.
const LINES =
  "[ \\t]*\\r?\\n(?:[ \\t]*(?:[`~]{3,}[^\\n`]{0,40})?\\r?\\n)*[ \\t]*";
// Words and what joins them: `the.session-token`, `Set by the server.`
const WORD = "(?:[A-Z]?[a-z]{1,15}|[A-Z]{1,15})";
const WORDS = `^${WORD}(?:[^0-9A-Za-z]+${WORD})*[^0-9A-Za-z]*$`;
// Also `clientSecretOf`. Few random characters read as such syllables.
const CODE_WORD = `(?:${WORD}|[A-Z]?[a-z]{2,15}(?:[A-Z][a-z]{1,15}){1,6})`;

// Where a value goes, as code and templates write it: `${input.token}`,
// `{{ token }}`, `$TOKEN`, `<your-token>`. The reference has to be all there is,
// so that no value hides behind one, nor as the default of one
// (`${TOKEN:-value}`). `${await` is one that goes on after a space.
const NAME = "[A-Za-z_$][0-9A-Za-z_$]*";
const PATH = `${NAME}(?:\\??\\.${NAME})*(?:\\((?:${NAME}(?:\\.${NAME})*)?\\))?`;
const REFERENCE = `(?:\\$\\{(?:${PATH}\\}|await$)|\\{\\{ ?${PATH} ?\\}\\}|\\$${NAME}|<[A-Za-z][A-Za-z _-]{0,30}>)[^0-9A-Za-z]*$`;

export const ADDRESS = "^[^0-9A-Za-z]*[a-z][a-z0-9+.-]{0,31}://[^@]*$";

// What stands behind a name in a sentence or in code and is no value: a word,
// several also with a number at their end (`sha256-hashed`), what code is named
// and calls (`hashToken(input.token)`), a date, an address.
const IN_PROSE = [
  `^[^0-9A-Za-z]*${CODE_WORD}[^0-9A-Za-z]*$`,
  `^[^0-9A-Za-z]*${CODE_WORD}[0-9]{0,4}(?:[^0-9A-Za-z]+(?:${CODE_WORD}[0-9]{0,4}|[0-9]))+[^0-9A-Za-z]*$`,
  "^[0-9]+(?:[^0-9A-Za-z]+[0-9]+)+[^0-9A-Za-z]*$",
  `^${REFERENCE}`,
  ADDRESS,
];
// The query of an address: the package's rule ends the value at its `&`.
const IN_QUERY = "^[\\w-]+=[^&=]*(?:&[\\w.-]+=[^&=]*)+$";
const OWN_SETTING = "^(?:[A-Z][0-9A-Z_]*|[a-z][0-9a-z_.-]*)(?::$|=[^=])";

// Several of a secret, one of them by its number, or whose it is:
// `passwords`, `API_KEY_STAGING`, `Password (staging)`, `Token for staging`.
const WHOSE =
  "s?(?:[0-9]{1,3}|[_-][0-9A-Za-z_-]{1,30})?[\"'`*]{0,3}(?:[ \\t]*\\([^()\\n]{1,60}\\)|[ \\t]*\\[[^\\]\\n]{1,40}\\]|,?[ \\t]+(?:for|of|in|on|[#–—-])[^:：=(){}<>|;\\n]{1,40}|[ \\t]+[0-9]{1,3})?";
/** What stands before `tokens` that a model reads, writes or is billed for. */
export const MODEL_TOKENS =
  "(?:input|output|prompt|completion|reasoning|thinking|cached?|used|max|min|total|num|remaining|budget)";
// What a setting tells of a secret beside its value: `token_type`.
const OF_A_SECRET =
  "(?:ids?|names?|types?|kinds?|counts?|limits?|sizes?|length|budget|usage|urls?|uris?|endpoint|hosts?|allow_?list|paths?|files?|dir|refs?|prefix|header|field|version|status|state|policy|scopes?|user|agent|hash|digest|expir[a-z]+|ttl|at)";
// What an item of a list starts with: `-`, `•`, `1.`, `(1)`, `a)`, `[ ]`.
const LIST_MARK =
  "(?:(?:[-*+>•·‣–—→]|[0-9]{1,3}[.)]|\\([0-9A-Za-z]{1,3}\\)|[A-Za-z][.)]|[①-⑳]|\\[[ xX]?\\])[ \\t]+){0,2}";

// A token is a prefix and 32 random bytes in base64url. A short lowercase word
// and `_` is one whatever the word, so a version hides what a later one makes.
const PREFIX = `(?:[a-z]{2,4}_|${Object.values<WireValueShape>(WIRE_VALUES)
  .filter(({ masked }) => masked)
  .flatMap(({ prefix, reads = [] }) => [prefix, ...reads])
  .filter((prefix) => prefix.length >= 5)
  .join("|")})`;

type Rule = {
  readonly id: string;
  readonly description: string;
  readonly regex: string;
  readonly class: "key" | "assigned" | "guess";
  readonly keywords?: readonly string[];
  /** What the found value is not, when it matches one of these. */
  readonly except?: readonly string[];
  /** The same for all the pattern matched, the name included. */
  readonly exceptAround?: string;
  readonly entropy?: number;
};

const RULES: readonly Rule[] = [
  {
    id: "werft-token",
    description: "Token of Werft",
    class: "key",
    regex: `${START_IN_ADDRESS}(${PREFIX}[0-9A-Za-z_-]{40,})`,
    // Random bytes have a capital early. An id, the name of a cookie and a
    // long snake_case name have none.
    except: [`^${PREFIX}[0-9a-z_-]{40,42}$`, `^${PREFIX}[0-9a-z_-]{43}`],
  },
  {
    id: "werft-mcp-grant",
    description: "Grant of Werft for a built-in MCP server",
    class: "key",
    keywords: ["v1.eyj"],
    regex: `${START_IN_ADDRESS}(v1\\.eyJ[0-9A-Za-z_-]{8,}\\.[0-9A-Za-z_-]{8,})`,
  },
  {
    id: "vendor-prefix",
    description: "Token with the prefix of a known vendor",
    class: "key",
    keywords: [
      "ghp_",
      "gho_",
      "ghu_",
      "ghs_",
      "ghr_",
      "github_pat_",
      "xoxa-",
      "xoxb-",
      "xoxe-",
      "xoxo-",
      "xoxp-",
      "xoxr-",
      "xoxs-",
      "xapp-",
      "sk-",
      "k_live_",
      "k_test_",
    ],
    regex: `${START}(gh[opusr]_[0-9A-Za-z_]{16,}|github_pat_[0-9A-Za-z_]{20,}|x(?:ox[abeoprs]|app)-[0-9A-Za-z-]{10,}|sk-[0-9A-Za-z_-]{16,}|[rs]k_(?:live|test)_[0-9A-Za-z]{10,})`,
  },
  {
    id: "vendor-length",
    description: "Token with the prefix and the length of a known vendor",
    class: "key",
    keywords: ["a3t", "akia", "asia", "abia", "acca", "aiza", "npm_"],
    regex: `${START}((?:A3T[0-9A-Z]|A[BKS]IA|ACCA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[0-9A-Za-z]{36})${END}`,
  },
  {
    id: "web-token",
    description: "JSON Web Token",
    class: "key",
    keywords: ["ey"],
    // Text in base64url starts with `ey` when it is JSON. With no `J` behind it
    // the second part has to start so as well.
    regex: `${START}(eyJ[0-9A-Za-z_-]{8,}\\.[0-9A-Za-z_-]{8,}\\.[0-9A-Za-z_-]*|ey[0-9A-Za-z]{17,}\\.ey[0-9A-Za-z/\\\\_-]{17,}\\.[0-9A-Za-z/\\\\_-]*=*)`,
  },
  {
    id: "private-key-block",
    description: "Private key, also one that is cut off",
    class: "key",
    keywords: ["private key-----"],
    regex:
      "(-----BEGIN [A-Z ]*PRIVATE KEY-----(?s:.*?)(?:-----END [A-Z ]*PRIVATE KEY-----|\\z))",
  },
  {
    id: "url-token",
    description: "Token as the login of an address",
    class: "key",
    keywords: ["://"],
    // With a password too short to be one, or none, the user is the token; so is
    // a user too long to be a name.
    regex: `(?i)${START}[a-z][a-z0-9+.-]{0,31}://(?:([^\\s/?#:@"'\`<>]{6,})(?::(?:[^\\s/?#@"'\`<>]{0,5}|x-oauth-basic))?|([^\\s/?#:@"'\`<>]{20,}):[^\\s/?#@"'\`<>]+)@`,
    // A name such as `git@` or `first.last@`, and the shell's `${image%%@*}`.
    except: [WORDS, `^${REFERENCE}`, "^\\$\\{[A-Za-z_][0-9A-Za-z_]*%+$"],
  },
  {
    id: "bracketed-value",
    description: "Value in angle brackets where a secret goes",
    class: "key",
    keywords: ["<"],
    regex: `(?i)(?:${START}bearer\\s+|${SECRET_NAME}"?[ \\t]*[:=][ \\t]*|://(?:[^\\s/?#:@"'\`<>]*:)?)<([^\\s<>"'\`]{8,})>`,
    except: [WORDS],
  },
  {
    id: "bearer-value",
    description: "Value after the word Bearer, of any characters",
    class: "key",
    keywords: ["bearer"],
    regex: `(?i)${START}bearer\\s+(${WORD_CHARACTER}{6,})`,
    except: [WORDS, `^${REFERENCE}`],
  },
  {
    id: "header-value",
    description: "Value of the header Authorization or Cookie, or of its name",
    class: "assigned",
    keywords: ["authorization", "cookie"],
    // The value alone on its line, or right behind the name.
    regex: `(?im)(?:^[ \\t]*(?:[<>*+-][ \\t]+)?[\\w-]*(?:authorization|cookie):[ \\t]*([!-~][ -~]*?)[ \\t]*\\r?$|${START}[\\w-]*(?:authorization|cookie)=["']?([^\\s"'\\\\$\`&;|<>()]{4,})|["'][\\w-]*(?:authorization|cookie)\\\\?["'][ \\t]*:[ \\t]*\\\\?"((?:\\\\[^"]|[^"\\\\\\n])+))`,
    except: [WORDS, `^(?:(?i:bearer|basic) )?${REFERENCE}`],
  },
  {
    id: "named-value",
    description: "One word of random characters behind a secret name",
    class: "assigned",
    keywords: ["token", "secret", "password", "credential", "key"],
    // Alone on its line, also behind a marker, right behind the name when it
    // starts with `=` or the name has a space, or in the shell's `$'…'`.
    regex: `(?im)(?:^[ \\t]*[\\w.-]*${SECRET_NAME}"?[ \\t]*:[ \\t]*(${WORD_CHARACTER}{8,}?),?[ \\t]*\\r?$|(?:api|access|private) key=([^\\s"'\`&;|<>()]{6,})|^[ \\t]*[\\w.-]*${SECRET_NAME}"?[ \\t]*:[ \\t]*\\[[^\\]\\n]{1,40}\\][ \\t]+(\\S{6,})[ \\t]*\\r?$|${SECRET_NAME}=(=[0-9a-z_=+/-]{16,})|${SECRET_NAME}=\\$'([^'\\n]{4,})')`,
    // A word, a reference to a value kept elsewhere, an address.
    except: [WORDS, `^${REFERENCE}`, ADDRESS],
  },
  {
    id: "inline-value",
    description: "Random characters behind a secret name, anywhere on a line",
    class: "assigned",
    keywords: ["token", "secret", "password", "credential", "key"],
    // The output of grep or a diff, a comment, a sentence, an object, or a line
    // written in a command (`printf "a: b\npassword: value\n"`).
    regex: `(?i)${SECRET_NAME}${NAMES}${OPENS}(${WORD_CHARACTER}{6,})`,
    except: IN_PROSE,
    exceptAround: IN_QUERY,
  },
  {
    id: "inline-header",
    description: "Value of Authorization or Cookie, anywhere on a line",
    class: "assigned",
    keywords: ["authorization", "cookie"],
    // With the scheme, and with all the pairs of a cookie or a digest.
    regex: `(?i)(?:authorization|cookie)${NAMES}${OPENS}((?:(?:basic|digest|token|negotiate|apikey)[ \\t]+)?(?:[\\w-]+="[^"\\n]*",?[ \\t]*)*(?:[\\w.-]+=[^\\s;"'\`]*;[ \\t]*)*${WORD_CHARACTER}{6,}(?:[ \\t]+[\\w.-]+=[^\\s;"'\`]+;?)*)`,
    // What follows Bearer has rules of its own, which leave the word.
    except: ["^(?i:bearer)$", ...IN_PROSE],
  },
  {
    id: "value-after-words",
    description: "Long random characters a few words behind a secret name",
    class: "assigned",
    keywords: [
      "authorization",
      "cookie",
      "token",
      "secret",
      "password",
      "credential",
      "key",
    ],
    regex: `(?i)(?:authorization|cookie|${SECRET_NAME})${NAMES}(?:[ \\t]*[^\\s0-9=]{1,20}[ \\t]+){1,6}${OPENS}(${WORD_CHARACTER}{10,})`,
    entropy: 2.5,
    except: IN_PROSE,
  },
  {
    id: "quoted-header",
    description: "Value of a header with a secret name, quoted as one word",
    class: "assigned",
    keywords: [
      "authorization",
      "cookie",
      "token",
      "secret",
      "password",
      "credential",
      "key",
    ],
    regex: `(?i)(?:'[\\w-]*(?:authorization|cookie|${SECRET_NAME}):[ \\t]*([^'\\n]{6,})'|"[\\w-]*(?:authorization|cookie|${SECRET_NAME}):[ \\t]*((?:\\\\[^\\n]|[^"\\\\\\n]){6,})")`,
    // What follows Bearer has rules of its own, which leave the word.
    except: [WORDS, "^(?i:bearer) ", `^(?:(?i:basic) )?${REFERENCE}`],
  },
  {
    id: "next-line-value",
    description: "One word below a secret name",
    class: "assigned",
    keywords: [
      "authorization",
      "cookie",
      "token",
      "secret",
      "password",
      "credential",
      "key",
    ],
    regex: `(?i)(?:${SECRET_NAME}"?[ \\t]*:[ \\t]*[|>][+-]?[ \\t]*\\r?\\n((?:[ \\t]+[^\\s]+[ \\t]*(?:\\r?\\n|\\z))+)|(?:authorization|cookie|${SECRET_NAME})${NAMES}(?:\\*\\*)?${LINES}(?:(?:[>*+-]|[0-9]{1,9}[.)])[ \\t]+)?${OPENS}([^\\s"'\`]{6,})["'\`*]{0,5}[ \\t]*(?:\\r?\\n|\\z))`,
    // Words, or a setting of its own.
    except: [`^[^0-9A-Za-z]*${WORDS.slice(1)}`, `^${REFERENCE}`, OWN_SETTING],
  },
  {
    // The filter drops a finding of gitleaks' `generic-api-key` for one in its
    // place of any rule that is not called generic. A file is refused by that one.
    id: "generic-described-value",
    description:
      "One word behind a secret name that says whose, or a list mark",
    class: "guess",
    keywords: ["token", "secret", "password", "credential", "key"],
    regex: `(?i)[\\w-]*${SECRET_NAME}${WHOSE}["'\`*_)\\]]{0,4}[ \\t]*[:：=][ \\t]*${LIST_MARK}${OPENS}(${WORD_CHARACTER}{6,})`,
    except: [...IN_PROSE, OWN_SETTING],
    // What a model counts, and what a name says of a secret beside its value.
    exceptAround: `${IN_QUERY}|(?i)^[\\w-]*(?:${MODEL_TOKENS}[_-]?tokens?|tokens?.*[:：=][^0-9A-Za-z]*[0-9][0-9.,_/]*[a-z%]{0,3}[^0-9A-Za-z]*$|${SECRET_NAME}s?[_-](?:[0-9a-z]+[_-])*${OF_A_SECRET}["'\`*_)\\]]{0,4}[ \\t]*[:：=]|[^:：=]*(?:[^A-Za-z:：=]ids?["'\`*_)\\]]{0,4}[ \\t]*[:：=]|:(?:[:-]|//)\\S))`,
  },
  {
    id: "log-url-login",
    description: "Login of an address",
    class: "guess",
    keywords: ["://"],
    // Up to the authority's last `@`, as a URL parser reads an unescaped one
    // in the password.
    regex: `(?i)${START}[a-z][a-z0-9+.-]{0,31}://([^\\s/?#]*)@`,
  },
  {
    id: "log-bearer",
    description: "Any word after Bearer",
    class: "guess",
    keywords: ["bearer"],
    regex: `(?i)${START}bearer\\s+([0-9A-Za-z._~+/=-]+)`,
  },
  {
    // The part of gitleaks' `generic-api-key` that the package leaves out: a
    // UUID behind a name that ends in an id. `secret-filter.ts` gives it that
    // name again, and the exceptions are gitleaks' own.
    id: "generic-id-value",
    description: "UUID behind a name with a secret word in it",
    class: "guess",
    keywords: [
      "access",
      "auth",
      "api",
      "credential",
      "creds",
      "key",
      "passw",
      "secret",
      "token",
    ],
    regex:
      "(?i)[\\w.-]{0,50}?(?:access|auth|api|credential|creds|key|passw(?:or)?d|secret|token)[ \\t\\w.-]{0,20}[\\s'\"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'\"\\s=]{0,5}([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    exceptAround:
      "(?i)(?:access(?:ibility|or)|(?:access|credentials?)[_.-]?id|random[_.-]?access|api[_.-]?(?:id|name|version)|rapid|capital|author|(?:bucket|foreign|hot|idx|natural|primary|pub(?:lic)?|schema|sequence)[_.-]?key|turkey|key[_.-]?(?:alias|board|code|frame|id|length|mesh|name|pair|press(?:ed)?|ring|selector|signature|size|stone|storetype|word|up|down|left|right)|key[_.-]?vault[_.-]?(?:id|name)|monkey|keying|secret[_.-]?(?:length|name|size)|UserSecretsId|(?:csrf|public)[_.-]?token|(?:api|credentials|token)[_.-]?(?:endpoint|ur[il])|(?:key|token)[_.-]?file)",
  },
];

/** Whose key a marker of `secret-mask.ts` can say was there. */
export const KEY_KINDS = [
  "1Password",
  "Alibaba Cloud",
  "Anthropic",
  "Atlassian",
  "AWS",
  "Azure",
  "Cloudflare",
  "Databricks",
  "DigitalOcean",
  "Discord",
  "Dropbox",
  "Facebook",
  "GitHub",
  "GitLab",
  "Google",
  "Grafana",
  "HashiCorp",
  "HashiCorp Vault",
  "Heroku",
  "Hugging Face",
  "JWT",
  "Linear",
  "Microsoft Teams",
  "Notion",
  "npm",
  "OpenAI",
  "PyPI",
  "SendGrid",
  "Sentry",
  "Shopify",
  "Slack",
  "Stripe",
  "Telegram",
  "Twilio",
  "Werft",
] as const;

/** The same for a private key, in each language of the console. */
export const PRIVATE_KEY_KINDS = {
  ko: "개인 키",
  en: "private key",
  ja: "秘密鍵",
} as const;

// A marker and nothing else: whole, or its first word where a rule reads up to
// a space. A word may stand before it (`Bearer`).
const KIND = `(?:${[...KEY_KINDS, ...Object.values(PRIVATE_KEY_KINDS)].join("|")})`;
const HIDDEN = `^(?:[A-Za-z]+ )?\\[(?:REDACTED|가린(?: 값| 키: ${KIND})?|Hidden(?: value| key: ${KIND})?|伏せた(?:値|キー:(?: ${KIND})?))\\]?[^0-9A-Za-z]*$`;

/** The package's own rules that take whatever stands behind a name. */
const READS_A_NAME = [
  "assigned-value",
  "assigned-member",
  "assigned-line",
  "assigned-fallback",
  "bearer-token",
  "url-login",
  "url-login-with-at",
];

const list = (values: readonly string[]) =>
  `[${values.map((value) => `'''${value}'''`).join(", ")}]`;

export const WERFT_RULES = [
  "title = 'werft'",
  ...RULES.map((rule) =>
    [
      "[[rules]]",
      `id = '${rule.id}'`,
      `description = '${rule.description}'`,
      `class = '${rule.class}'`,
      `regex = '''${rule.regex}'''`,
      ...(rule.keywords === undefined
        ? []
        : [`keywords = ${list(rule.keywords)}`]),
      ...(rule.entropy === undefined ? [] : [`entropy = ${rule.entropy}`]),
      ...(rule.except === undefined
        ? []
        : ["[[rules.allowlists]]", `regexes = ${list(rule.except)}`]),
      ...(rule.exceptAround === undefined
        ? []
        : [
            "[[rules.allowlists]]",
            "regexTarget = 'match'",
            `regexes = ${list([rule.exceptAround])}`,
          ]),
    ].join("\n"),
  ),
  // What stands where a secret was (`secret-mask.ts`), so that masking twice
  // changes nothing. No rule of gitleaks is among these: what it finds stays
  // found.
  `[[allowlists]]\ndescription = 'Hidden already'\ntargetRules = ${list([...RULES.map(({ id }) => id), ...READS_A_NAME])}\nregexes = ${list([HIDDEN])}`,
].join("\n\n");
