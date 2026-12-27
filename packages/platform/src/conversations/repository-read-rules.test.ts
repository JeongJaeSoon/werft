import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
  CONVERSATION_TURN_REQUESTER_KIND_VALUES,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { MASKED } from "../text-checks.ts";
import {
  LogTail,
  linesOf,
  logLines,
  PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL,
  privateKeyLines,
  REPOSITORY_FILE_WHOLE_READ_BYTES,
  REPOSITORY_READ_BLOCKED_PATHS,
  repositoryFileIsText,
  repositoryFileReadWhole,
  repositoryLineWindow,
  repositoryLogPage,
  repositoryPathBlocked,
  repositoryReadAudience,
  tidyLogLine,
} from "./repository-read-rules.ts";

type AudienceInput = Parameters<typeof repositoryReadAudience>[0];

const kinds = fc.constantFrom(...CONVERSATION_TURN_REQUESTER_KIND_VALUES);
const places = fc.constantFrom("channel" as const, "dm" as const);
const sharings = fc.constantFrom(
  "internal" as const,
  "external" as const,
  null,
);
const visibilities = fc.constantFrom(
  "public" as const,
  "private" as const,
  null,
);
const cells = fc.constantFrom("read" as const, "refused" as const, undefined);

const audiences = fc.record({
  requesterKind: kinds,
  place: places,
  sharing: sharings,
  visibility: visibilities,
  privateInInternalChannel: cells,
});

const agentInChannel = {
  requesterKind: "agent",
  place: "channel",
  sharing: "internal",
} as const;

describe("repositoryReadAudience", () => {
  test("a turn that is not the agent's own, a routine's included, never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        fc.pre(input.requesterKind !== "agent");
        expect(repositoryReadAudience(input)).toEqual({
          outcome: "refused",
          reason: "tool_not_allowed",
        });
      }),
      {
        examples: [
          [
            {
              requesterKind: "routine",
              place: "channel",
              sharing: "internal",
              visibility: "public",
              privateInInternalChannel: "read",
            },
          ],
          [
            {
              requesterKind: "slack_user",
              place: "channel",
              sharing: "internal",
              visibility: "public",
              privateInInternalChannel: "read",
            },
          ],
        ],
      },
    );
  });

  test("a channel another organization shares never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, sharing: "external" });
        expect(seen.outcome).toBe("refused");
      }),
    );
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        sharing: "external",
        visibility: "public",
      }),
    ).toEqual({ outcome: "refused", reason: "external_shared_channel" });
  });

  test("a channel Slack would not say is shared or not never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, sharing: null });
        expect(seen.outcome).toBe("refused");
      }),
    );
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        sharing: null,
        visibility: "public",
      }),
    ).toEqual({ outcome: "refused", reason: "audience_unconfirmed" });
  });

  test("a DM never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, place: "dm" });
        expect(seen.outcome).toBe("refused");
      }),
    );
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        place: "dm",
        visibility: "public",
      }),
    ).toEqual({ outcome: "refused", reason: "tool_not_allowed" });
  });

  test("an internal channel reads a public repository", () => {
    expect(
      repositoryReadAudience({ ...agentInChannel, visibility: "public" }),
    ).toEqual({ outcome: "read" });
  });

  test("an internal channel reads a private repository", () => {
    expect(PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL).toBe("read");
    expect(
      repositoryReadAudience({ ...agentInChannel, visibility: "private" }),
    ).toEqual({ outcome: "read" });
  });

  test("a repository whose visibility is not known is not read, whatever the cell says", () => {
    for (const privateInInternalChannel of [
      "read",
      "refused",
      undefined,
    ] as const) {
      expect(
        repositoryReadAudience({
          ...agentInChannel,
          visibility: null,
          privateInInternalChannel,
        }),
      ).toEqual({ outcome: "refused", reason: "private_repository" });
    }
  });

  test("the private repository cell alone turns that one place between read and refused", () => {
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        visibility: "private",
        privateInInternalChannel: "refused",
      }),
    ).toEqual({ outcome: "refused", reason: "private_repository" });
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        visibility: "private",
        privateInInternalChannel: "read",
      }),
    ).toEqual({ outcome: "read" });
    // Everywhere else the cell changes nothing.
    assertProperty(
      fc.property(audiences, (input) => {
        fc.pre(
          !(
            input.requesterKind === "agent" &&
            input.place === "channel" &&
            input.sharing === "internal" &&
            input.visibility === "private"
          ),
        );
        const at = (cell: AudienceInput["privateInInternalChannel"]) =>
          repositoryReadAudience({ ...input, privateInInternalChannel: cell });
        expect(at("read")).toEqual(at("refused"));
      }),
    );
  });
});

const segment = fc.stringMatching(/^[a-z0-9_-]{1,12}$/);
const folders = fc.array(segment, { maxLength: 4 });
const mixedCase = (text: string, upper: boolean[]) =>
  [...text]
    .map((char, at) =>
      upper[at % Math.max(1, upper.length)] ? char.toUpperCase() : char,
    )
    .join("");
const blockedNames = fc.oneof(
  fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.names),
  fc
    .tuple(
      fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.namePrefixes),
      segment,
    )
    .map(([prefix, rest]) => `${prefix}${rest}`),
  fc
    .tuple(
      fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.namePrefixSuffixes),
      segment,
    )
    .map(([[prefix, suffix], middle]) => `${prefix}${middle}${suffix}`),
  fc
    .tuple(
      segment,
      fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.nameSuffixes),
    )
    .map(([stem, suffix]) => `${stem}${suffix}`),
);

// One path per entry of the list, written out so that an entry dropped from
// the list fails here instead of leaving the samples above with it.
const BLOCKED_EXAMPLES = [
  // Names.
  ".env",
  "home/.netrc",
  "web/.npmrc",
  ".pypirc",
  "db/.pgpass",
  ".yarnrc.yml",
  "home/.git-credentials",
  "nginx/.htpasswd",
  ".dockercfg",
  ".terraformrc",
  "infra/terraform.rc",
  ".boto",
  ".s3cfg",
  "app/credentials",
  "app/credentials.json",
  "ops/kubeconfig",
  "deploy/id_rsa",
  "deploy/id_dsa",
  "deploy/id_ecdsa",
  "deploy/id_ed25519",
  ".envrc",
  "worker/.dev.vars",
  "config/secrets.yml",
  "config/secrets.yaml",
  "config/secrets.json",
  ".streamlit/secrets.toml",
  ".vault-token",
  ".cargo/credentials.toml",
  ".terraform.d/credentials.tfrc.json",
  "composer/auth.json",
  ".my.cnf",
  ".mylogin.cnf",
  "home/_netrc",
  "deploy/id_ecdsa_sk",
  "deploy/id_ed25519_sk",
  "home/identity",
  "ci/application_default_credentials.json",
  "ops/kubeconfig.yaml",
  // Name starts.
  ".env.local",
  "a/.env.example",
  // Name start and end together.
  "gha-creds-build.json",
  // Name ends.
  "x/server.pem",
  "x/server.key",
  "apple/AuthKey.p8",
  "x/cert.p12",
  "x/cert.pfx",
  "android/release.jks",
  "android/debug.keystore",
  "x/service.keytab",
  "tls/ca.crt",
  "tls/ca.cer",
  "tls/ca.der",
  "vpn/client.ovpn",
  "vault/team.kdbx",
  "infra/prod.tfvars",
  "infra/terraform.tfstate",
  "infra/terraform.tfstate.backup",
  "deploy/production.env",
  "putty/server.ppk",
  "ops/prod.kubeconfig",
  // Folders.
  ".ssh/known_hosts",
  "home/.gnupg/pubring.kbx",
  ".aws/config",
  ".azure/azureProfile.json",
  ".kube/config",
  "home/.docker/config.json",
  ".config/gcloud/x",
  ".config/gh/hosts.yml",
  ".config/hub/hosts",
  ".config/rclone/rclone.conf",
];

describe("repositoryPathBlocked", () => {
  test("every entry of the list blocks its own written-out path", () => {
    for (const path of BLOCKED_EXAMPLES) {
      expect({ path, blocked: repositoryPathBlocked(path) }).toEqual({
        path,
        blocked: true,
      });
    }
  });

  test("a listed name, prefix or suffix is blocked under any folders, in any case", () => {
    assertProperty(
      fc.property(
        folders,
        blockedNames,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (above, name, upper) => {
          const path = mixedCase([...above, name].join("/"), upper);
          expect(repositoryPathBlocked(path)).toBe(true);
        },
      ),
    );
  });

  test("anything inside a listed folder is blocked, wherever the folder is", () => {
    assertProperty(
      fc.property(
        folders,
        fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.folders),
        folders,
        segment,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (above, run, below, name, upper) => {
          const path = mixedCase(
            [...above, ...run, ...below, name].join("/"),
            upper,
          );
          expect(repositoryPathBlocked(path)).toBe(true);
        },
      ),
    );
  });

  test("gcloud is a blocked folder under .config only, the two in a row", () => {
    expect(repositoryPathBlocked(".config/gcloud/application.json")).toBe(true);
    expect(repositoryPathBlocked("home/.config/gcloud/a/b.json")).toBe(true);
    expect(repositoryPathBlocked(".config/other/settings.json")).toBe(false);
    expect(repositoryPathBlocked("gcloud/settings.json")).toBe(false);
    expect(repositoryPathBlocked(".config/x/gcloud/settings.json")).toBe(false);
    // A file named like the folder is not inside it.
    expect(repositoryPathBlocked(".config/gcloud")).toBe(false);
  });

  test("names that only look alike are read", () => {
    for (const path of [
      "README.md",
      "src/env.ts",
      "src/environment.ts",
      "docs/keys.md",
      "keys/README.md",
      "id_rsa.pub",
      ".ssh.md",
      "src/key.ts",
      "credentials.md",
      "gha-creds-build.yaml",
      "ci/my-gha-creds.json",
      "production.env.ts",
      ".config/github/settings.json",
      "gh/hosts.yml",
    ]) {
      expect(repositoryPathBlocked(path)).toBe(false);
    }
  });
});

describe("a file read whole or not", () => {
  test("up to the size, and no further", () => {
    expect(REPOSITORY_FILE_WHOLE_READ_BYTES).toBe(1_048_576);
    expect(repositoryFileReadWhole(REPOSITORY_FILE_WHOLE_READ_BYTES)).toBe(
      true,
    );
    expect(repositoryFileReadWhole(REPOSITORY_FILE_WHOLE_READ_BYTES + 1)).toBe(
      false,
    );
  });

  test("a NUL in the first 8,000 bytes marks it as not text, one after does not", () => {
    const at = (index: number) => {
      const bytes = new Uint8Array(9_000).fill(0x61);
      bytes[index] = 0;
      return bytes;
    };
    expect(repositoryFileIsText(new Uint8Array(9_000).fill(0x61))).toBe(true);
    expect(repositoryFileIsText(at(0))).toBe(false);
    expect(repositoryFileIsText(at(7_999))).toBe(false);
    expect(repositoryFileIsText(at(8_000))).toBe(true);
  });
});

type Window = {
  note: string;
  from_line: number;
  to_line: number;
  total_lines: number;
  next_from_line: number | null;
  text: string;
  cut?: true;
};
type Page = Omit<Window, "next_from_line"> & {
  earlier_before_line: number | null;
};

const bytes = (text: string) => new TextEncoder().encode(text).length;
// Short lines, and now and then one longer than a whole result.
const fileText = fc
  .array(
    fc.oneof(
      { weight: 8, arbitrary: fc.string({ unit: "binary", maxLength: 120 }) },
      {
        weight: 1,
        arbitrary: fc.string({ unit: "grapheme", maxLength: 9_000 }),
      },
    ),
    { maxLength: 400 },
  )
  .map((lines) => lines.join("\n"));
const head = { read: "file", repository: "repo-1", path: "src/a.ts" };

describe("repositoryLineWindow", () => {
  test("splits on line breaks, a final one starting no line", () => {
    expect(linesOf("")).toEqual([]);
    expect(linesOf("a")).toEqual(["a"]);
    expect(linesOf("a\r\nb\n")).toEqual(["a", "b"]);
    expect(linesOf("\n")).toEqual([""]);
  });

  test("every window fits a read tool's result, from any line", () => {
    assertProperty(
      fc.property(fileText, fc.integer({ min: 1, max: 500 }), (text, from) => {
        const window = repositoryLineWindow({ text, fromLine: from, head });
        expect(bytes(window)).toBeLessThanOrEqual(
          CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
        );
      }),
      { runs: 100 },
    );
  });

  test("following next_from_line reads every line once, each window right after the last", () => {
    assertProperty(
      fc.property(fileText, (text) => {
        const all = linesOf(text);
        let from: number | null = 1;
        let last = 0;
        for (let reads = 0; from !== null; reads += 1) {
          expect(reads).toBeLessThanOrEqual(all.length);
          const window = JSON.parse(
            repositoryLineWindow({ text, fromLine: from, head }),
          ) as Window;
          expect(window.from_line).toBe(last + 1);
          expect(window.total_lines).toBe(all.length);
          const shown = all.slice(window.from_line - 1, window.to_line);
          if (window.cut === true) {
            expect(shown).toHaveLength(1);
            expect(shown[0]?.startsWith(window.text)).toBe(true);
          } else {
            expect(window.text).toBe(shown.join("\n"));
          }
          last = window.to_line;
          from = window.next_from_line;
          if (from !== null) expect(from).toBe(window.to_line + 1);
        }
        expect(last).toBe(all.length);
      }),
      { runs: 100 },
    );
  });

  test("a line too long to fit alone is cut and the next window starts after it", () => {
    const long = "x".repeat(CONVERSATION_READ_TOOL_RESULT_MAX_BYTES * 2);
    const text = ["a", long, "b"].join("\n");
    const first = JSON.parse(repositoryLineWindow({ text, head })) as Window;
    expect(first).toMatchObject({
      from_line: 1,
      to_line: 1,
      next_from_line: 2,
    });
    const cut = JSON.parse(
      repositoryLineWindow({ text, fromLine: 2, head }),
    ) as Window;
    expect(cut).toMatchObject({ from_line: 2, to_line: 2, next_from_line: 3 });
    expect(cut.cut).toBe(true);
    expect(cut.text.length).toBeGreaterThan(0);
    expect(long.startsWith(cut.text)).toBe(true);
    const after = JSON.parse(
      repositoryLineWindow({ text, fromLine: 3, head }),
    ) as Window;
    expect(after).toMatchObject({ text: "b", next_from_line: null });
    expect(after.cut).toBeUndefined();
  });

  test("many short lines fill a window to its last byte and no further", () => {
    const text = Array.from({ length: 20_000 }, () => "x").join("\n");
    const raw = repositoryLineWindow({ text, head });
    const window = JSON.parse(raw) as Window;
    expect(bytes(raw)).toBeLessThanOrEqual(
      CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
    );
    // One more line, three bytes, would not have fit.
    expect(bytes(raw) + 3).toBeGreaterThan(
      CONVERSATION_READ_TOOL_RESULT_MAX_BYTES - 8,
    );
    expect(window.next_from_line).toBe(window.to_line + 1);
  });

  test("a window past the end is empty and the last", () => {
    const window = JSON.parse(
      repositoryLineWindow({ text: "a\nb", fromLine: 5, head }),
    ) as Window;
    expect(window).toMatchObject({
      from_line: 5,
      to_line: 4,
      total_lines: 2,
      next_from_line: null,
      text: "",
    });
  });
});

describe("repositoryLogPage", () => {
  const page = (lines: string[], lastLine: number) =>
    JSON.parse(
      repositoryLogPage({
        lines,
        lastLine,
        totalLines: lastLine,
        head: { read: "ci_log", run_id: 1 },
      }),
    ) as Page;

  test("every page fits, and the pages back from the end meet with no gap or overlap", () => {
    assertProperty(
      fc.property(fileText, (text) => {
        const all = linesOf(text);
        let lastLine = all.length;
        let reads = 0;
        for (;;) {
          expect(reads).toBeLessThanOrEqual(all.length);
          reads += 1;
          const raw = repositoryLogPage({
            lines: all.slice(0, lastLine),
            lastLine,
            totalLines: all.length,
            head: { read: "ci_log", run_id: 1 },
          });
          expect(bytes(raw)).toBeLessThanOrEqual(
            CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
          );
          const read = JSON.parse(raw) as Page;
          expect(read.to_line).toBe(lastLine);
          const shown = all.slice(read.from_line - 1, read.to_line);
          if (read.cut === true) {
            expect(shown).toHaveLength(1);
            expect(shown[0]?.startsWith(read.text)).toBe(true);
          } else {
            expect(read.text).toBe(shown.join("\n"));
          }
          if (read.earlier_before_line === null) {
            expect(read.from_line).toBeLessThanOrEqual(1);
            break;
          }
          expect(read.earlier_before_line).toBe(read.from_line);
          lastLine = read.earlier_before_line - 1;
        }
      }),
      { runs: 100 },
    );
  });

  test("the first page is the log's end", () => {
    const lines = Array.from({ length: 5_000 }, (_, at) => `line ${at + 1}`);
    const read = page(lines, lines.length);
    expect(read.to_line).toBe(5_000);
    expect(read.text.endsWith("line 5000")).toBe(true);
    expect(read.earlier_before_line).toBe(read.from_line);
    expect(read.from_line).toBeGreaterThan(1);
  });

  test("an empty log is one empty page", () => {
    expect(page([], 0)).toMatchObject({
      from_line: 1,
      to_line: 0,
      earlier_before_line: null,
      text: "",
    });
  });
});

const MAX = CONVERSATION_READ_TOOL_RESULT_MAX_BYTES;
const loneSurrogate = /[\uD800-\uDFFF]/u;
const logHead = { read: "ci_log", run_id: 1 };

type NearRoom = { around: number; offset: number | "twice"; unit: string };
// A last line some units either side of the room the result leaves it, or
// twice a whole result; one-byte units or four-byte ones.
const nearRoom = fc.record({
  around: fc.integer({ min: 0, max: 120 }),
  offset: fc.oneof(
    fc.integer({ min: -20, max: 20 }),
    fc.constant("twice" as const),
  ),
  unit: fc.constantFrom("a", "😀"),
});
const nearRoomExamples: [NearRoom][] = [
  [{ around: 0, offset: 0, unit: "a" }],
  [{ around: 0, offset: 1, unit: "a" }],
  [{ around: 0, offset: 3, unit: "a" }],
  [{ around: 0, offset: "twice", unit: "a" }],
  [{ around: 0, offset: 1, unit: "😀" }],
];
const lineNear = (room: number, { offset, unit }: NearRoom) =>
  unit.repeat(
    offset === "twice"
      ? 2 * MAX
      : Math.max(0, Math.floor(room / bytes(unit)) + offset),
  );

/** Whole if the line fits the room, else cut at the last unit that fits. */
function expectFitted(raw: string, line: string, unit: string, room: number) {
  expect(bytes(raw)).toBeLessThanOrEqual(MAX);
  const read = JSON.parse(raw) as { text: string; cut?: true };
  if (bytes(line) <= room) {
    expect(read.cut).toBeUndefined();
    expect(read.text).toBe(line);
    return;
  }
  expect(read.cut).toBe(true);
  expect(line.startsWith(read.text)).toBe(true);
  expect(loneSurrogate.test(read.text)).toBe(false);
  expect(MAX - bytes(raw)).toBeLessThan(bytes(unit));
}

describe("a window or page whose next number is null", () => {
  test("the last window of a file fits, its line near the room or twice a result", () => {
    assertProperty(
      fc.property(nearRoom, (near) => {
        const above = Array.from({ length: near.around }, () => "x");
        const fromLine = near.around + 1;
        const at = (line: string) =>
          repositoryLineWindow({
            text: [...above, line].join("\n"),
            fromLine,
            head,
          });
        const room = MAX - (bytes(at("a")) - 1);
        const line = lineNear(room, near);
        const raw = at(line);
        expect(JSON.parse(raw)).toMatchObject({
          to_line: fromLine,
          next_from_line: null,
        });
        expectFitted(raw, line, near.unit, room);
      }),
      { examples: nearRoomExamples },
    );
  });

  test("the first page of a log fits, its line near the room or twice a result", () => {
    assertProperty(
      fc.property(nearRoom, (near) => {
        const at = (line: string) =>
          repositoryLogPage({
            lines: [line],
            lastLine: 1,
            totalLines: near.around + 1,
            head: logHead,
          });
        const room = MAX - (bytes(at("a")) - 1);
        const line = lineNear(room, near);
        const raw = at(line);
        expect(JSON.parse(raw)).toMatchObject({
          from_line: 1,
          to_line: 1,
          earlier_before_line: null,
        });
        expectFitted(raw, line, near.unit, room);
      }),
      { examples: nearRoomExamples },
    );
  });

  test("a one-line file or log longer than a window is cut to fit, escapes and four-byte characters too", () => {
    for (const line of [
      "a".repeat(2 * MAX),
      '{"key":"value","list":[1,2,3]},'.repeat(1_000),
      "😀".repeat(MAX),
      "a😀".repeat(MAX),
    ]) {
      for (const raw of [
        repositoryLineWindow({ text: line, head }),
        repositoryLogPage({
          lines: [line],
          lastLine: 1,
          totalLines: 1,
          head: logHead,
        }),
      ]) {
        expect(bytes(raw)).toBeLessThanOrEqual(MAX);
        const read = JSON.parse(raw) as { text: string; cut?: true };
        expect(read.cut).toBe(true);
        expect(read.text.length).toBeGreaterThan(0);
        expect(line.startsWith(read.text)).toBe(true);
      }
    }
  });

  test("a four-byte character at the cut is kept whole or left out, never split", () => {
    for (const shift of [0, 1, 2, 3]) {
      const line = `${"a".repeat(shift)}${"😀".repeat(MAX)}`;
      const raw = repositoryLineWindow({ text: line, head });
      const read = JSON.parse(raw) as { text: string; cut?: true };
      expect(read.cut).toBe(true);
      expect(line.startsWith(read.text)).toBe(true);
      expect(loneSurrogate.test(read.text)).toBe(false);
      expect((read.text.length - shift) % 2).toBe(0);
      expect(MAX - bytes(raw)).toBeLessThan(4);
    }
  });
});

/** Chunks made one at a time as they are taken, so none is held ahead. */
async function* produced(
  count: number,
  chunk: (index: number) => string,
  pulled: { chunks: number },
): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  for (let index = 0; index < count; index += 1) {
    pulled.chunks += 1;
    yield encoder.encode(chunk(index));
  }
}

async function* streamOf(...chunks: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* chunks;
}

async function collected(stream: AsyncIterable<string>): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of stream) lines.push(line);
  return lines;
}

describe("logLines", () => {
  test("lines across chunks, a character split between two, CR LF, and a last line with no break", async () => {
    const bytes = new TextEncoder().encode("one\r\ntwo é\nthree");
    // Split inside the two bytes of é.
    const at = bytes.indexOf(0xc3) + 1;
    expect(
      await collected(
        logLines(streamOf(bytes.subarray(0, at), bytes.subarray(at))),
      ),
    ).toEqual(["one", "two é", "three"]);
    expect(await collected(logLines(streamOf()))).toEqual([]);
    expect(
      await collected(logLines(streamOf(new TextEncoder().encode("a\n\nb\n")))),
    ).toEqual(["a", "", "b"]);
  });

  test("a line that never ends is held to one result's characters, its last cut word dropped, and the next line comes whole", async () => {
    const pulled = { chunks: 0 };
    const word = "abcdefghij ";
    const lines = await collected(
      logLines(
        produced(
          10_001,
          // 10,000 chunks of one endless line, then the next line.
          (index) => (index < 10_000 ? word.repeat(10) : "\nnext\n"),
          pulled,
        ),
      ),
    );
    expect(pulled.chunks).toBe(10_001);
    expect(lines).toHaveLength(2);
    const [long] = lines;
    expect(long?.length).toBeLessThanOrEqual(MAX);
    // Cut between words: no part of a word, so no part of a secret, is left.
    expect(long?.endsWith(" ")).toBe(true);
    expect(lines[1]).toBe("next");
  });

  test("a secret cut at the line's end is not left partly shown", async () => {
    const value = `ghp_${"A1".repeat(MAX)}`;
    const [line] = await collected(
      logLines(streamOf(new TextEncoder().encode(`token ${value}\n`))),
    );
    expect(line).toBe("token ");
  });
});

describe("tidyLogLine", () => {
  test("GitHub's time stamp and a terminal's color codes are taken out; the rest is kept", () => {
    expect(
      tidyLogLine(
        "2026-12-15T00:00:01.1234567Z \u001b[31;1mError\u001b[0m: failed",
      ),
    ).toBe("Error: failed");
    expect(tidyLogLine("2026-12-15T00:00:01Z plain")).toBe("plain");
    expect(tidyLogLine("no stamp 2026-12-15T00:00:01Z here")).toBe(
      "no stamp 2026-12-15T00:00:01Z here",
    );
  });
});

/** The first and the last line of a private key's block. */
function keyEdges() {
  const lines = fakeSecret("private-key").trimEnd().split("\n");
  return { begin: lines[0] ?? "", end: lines.at(-1) ?? "" };
}

describe("privateKeyLines", () => {
  const { begin, end } = keyEdges();

  test("the lines after a BEGIN line, to its END line, are inside; the BEGIN line is left to the masking", () => {
    const inside = privateKeyLines();
    expect(["a", begin, "b64one", "b64two", end, "after"].map(inside)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  test("a block begun and ended on one line leaves the next line outside", () => {
    const inside = privateKeyLines();
    expect([`${begin} x ${end}`, "next"].map(inside)).toEqual([false, false]);
  });

  test("a block that never ends keeps every later line inside", () => {
    const inside = privateKeyLines();
    expect([begin, "x", "y", "z"].map(inside)).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });
});

describe("LogTail", () => {
  const head = { read: "ci_log" };

  test("however long the log, what is held stays under two results' characters", () => {
    const tail = new LogTail();
    let most = 0;
    for (let n = 1; n <= 200_000; n += 1) {
      tail.push(`line ${n} ${"x".repeat(n % 300)}`);
      most = Math.max(most, tail.heldChars);
    }
    expect(most).toBeLessThan(2 * MAX);
    expect(most).toBeGreaterThanOrEqual(MAX);
    const page = JSON.parse(tail.page(head)) as Record<string, unknown>;
    expect(page).toMatchObject({ to_line: 200_000, total_lines: 200_000 });
  });

  test("lines from the one asked before on are counted, not held", () => {
    const tail = new LogTail(4);
    for (let n = 1; n <= 10; n += 1) tail.push(`line ${n}`);
    expect(JSON.parse(tail.page(head))).toMatchObject({
      from_line: 1,
      to_line: 3,
      total_lines: 10,
      earlier_before_line: null,
      text: "line 1\nline 2\nline 3",
    });
  });

  test("a line asked before past the log's end reads its end; before the first reads nothing", () => {
    const past = new LogTail(50);
    const first = new LogTail(1);
    for (let n = 1; n <= 3; n += 1) {
      past.push(`line ${n}`);
      first.push(`line ${n}`);
    }
    expect(JSON.parse(past.page(head))).toMatchObject({
      to_line: 3,
      text: "line 1\nline 2\nline 3",
    });
    expect(JSON.parse(first.page(head))).toMatchObject({
      to_line: 0,
      total_lines: 3,
      text: "",
      earlier_before_line: null,
    });
  });

  test("a private key's block is masked whole, held or not when it began", () => {
    const { begin, end } = keyEdges();
    const tail = new LogTail();
    tail.push(begin);
    // Enough lines of the block that its start is let go.
    for (let n = 0; n < 2_000; n += 1) tail.push(`MHcCAQEEI${n}`);
    tail.push(end);
    tail.push("after");
    const text = (JSON.parse(tail.page(head)) as { text: string }).text;
    const lines = text.split("\n");
    expect(lines.at(-1)).toBe("after");
    expect(lines.slice(0, -1).every((line) => line === MASKED)).toBe(true);
  });
});
