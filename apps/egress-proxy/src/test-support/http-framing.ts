/**
 * Generators for the framing properties of request.test.ts and
 * response.test.ts. Every case is built from its parts, so what it must read
 * as is known by construction and never computed by the code under test.
 * Text is latin1: one character per byte, so string lengths are byte counts.
 */
import { fc } from "@werft-ai/testkit/property";
import type { RequestBody } from "../request.ts";

export function latin1(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

export function text(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** What each stretch of a generated body is, for counting the cut shapes. */
export type BodyPart = readonly [
  role: "size" | "crlf" | "data" | "trailer",
  text: string,
];

/** A body, what it is framed by, and the bytes the client sends after it. */
export type FramedCase = {
  framing: RequestBody;
  body: string;
  next: string;
  /** Offsets into body + next where the bytes arrive cut, in any order. */
  cuts: number[];
  parts?: BodyPart[];
};

const anyByte = fc
  .integer({ max: 255, min: 0 })
  .map((code) => String.fromCharCode(code));

/** Bytes that look like framing turn up inside data more than by chance. */
const dataBytes = (minLength: number) =>
  fc
    .array(
      fc.oneof(
        anyByte,
        fc.constantFrom("\r\n", "\r", "\n", "0\r\n\r\n", ";", "GET / HTTP/1.1"),
      ),
      { maxLength: 12, minLength },
    )
    .map((pieces) => pieces.join(""));

const extension = fc.constantFrom(
  "",
  "",
  ";ext=1",
  " ;a",
  '\t;name="v"',
  ";x;y=2",
);

/** The hex size of a chunk, in either case, with up to two leading zeros. */
const sizeOf = (bytes: number) =>
  fc
    .tuple(fc.boolean(), fc.nat({ max: 2 }))
    .map(
      ([upper, zeros]) =>
        "0".repeat(zeros) +
        (upper ? bytes.toString(16).toUpperCase() : bytes.toString(16)),
    );

const chunk = dataBytes(1).chain((data) =>
  fc.tuple(sizeOf(data.length), extension).map(([size, ext]): BodyPart[] => [
    ["size", size + ext],
    ["crlf", "\r\n"],
    ["data", data],
    ["crlf", "\r\n"],
  ]),
);

const trailerField = fc.constantFrom(
  "x-sum: 1",
  "Expires: 0",
  "x-a:b",
  "X-Checksum:  abc  ",
);

/** Zero to five chunks, each with or without an extension, then a trailer. */
export const chunkedParts: fc.Arbitrary<BodyPart[]> = fc
  .tuple(
    fc.array(chunk, { maxLength: 5 }),
    fc.constantFrom("0", "00", "000"),
    extension,
    fc.array(trailerField, { maxLength: 3 }),
  )
  .map(([chunks, last, ext, trailer]) => [
    ...chunks.flat(),
    ["size", last + ext],
    ["crlf", "\r\n"],
    ...trailer.flatMap((field): BodyPart[] => [
      ["trailer", field],
      ["crlf", "\r\n"],
    ]),
    ["crlf", "\r\n"],
  ]);

const joined = (parts: readonly BodyPart[]) =>
  parts.map(([, part]) => part).join("");

/**
 * Empty, a request a pooled client sends next, an upstream's next answer, or
 * any bytes.
 */
const nextBytes = fc.oneof(
  fc.constant(""),
  fc.constantFrom(
    "GET http://b.test/ HTTP/1.1\r\n\r\n",
    "POST http://c.test/x HTTP/1.1\r\ncontent-length: 2\r\n\r\nhi",
    "HTTP/1.1 200 OK\r\n\r\n",
  ),
  dataBytes(1),
);

/** Where each part ends, counted from `from`. */
const endsOf = (parts: readonly BodyPart[], from = 0) => {
  let at = from;
  return parts.map(([, part]) => {
    at += part.length;
    return at;
  });
};

/** One of `points`, or a byte beside it. */
const near = (length: number, points: readonly number[]) =>
  fc.constantFrom(...points).chain((at) =>
    fc.oneof(
      fc.constant(at),
      fc.integer({
        max: Math.min(length, at + 1),
        min: Math.max(0, at - 1),
      }),
    ),
  );

/**
 * From where the body's last chunk-size line starts through the trailer's
 * end: the stretch a framer reads last, and where an early end would show.
 */
const tailOf = (parts: readonly BodyPart[], from = 0) => {
  const ends = endsOf(parts, from);
  let last = parts.length - 1;
  while (last > 0 && parts[last]?.[0] !== "size") last -= 1;
  return [ends[last - 1] ?? from, ...ends.slice(Math.max(0, last))];
};

/**
 * One to four cuts, about a third anywhere, a third on or beside a boundary
 * (a part's end, a head's end, the body's end), and a third in the body's
 * last stretch, where a framer would slip.
 */
const cutsOf = (
  length: number,
  boundaries: readonly number[],
  tail: readonly number[],
) =>
  fc.array(
    fc.oneof(
      fc.nat({ max: length }),
      near(length, [0, ...boundaries]),
      near(length, tail),
    ),
    { maxLength: 4, minLength: 1 },
  );

export const framedCases: fc.Arbitrary<FramedCase> = fc
  .tuple(
    fc.oneof(
      chunkedParts.map((parts) => ({
        body: joined(parts),
        framing: { kind: "chunked" } as RequestBody,
        parts,
      })),
      fc.oneof(fc.constant(""), dataBytes(1)).map((body) => ({
        body,
        framing: { bytes: body.length, kind: "length" } as RequestBody,
        parts: [["data", body]] as BodyPart[],
      })),
    ),
    nextBytes,
  )
  .chain(([framed, next]) =>
    cutsOf(
      framed.body.length + next.length,
      endsOf(framed.parts),
      tailOf(framed.parts),
    ).map((cuts) => ({
      ...framed,
      cuts,
      next,
    })),
  );

/**
 * A forward request's version and Connection-ish header lines, and whether
 * it asked to keep the connection. `why` is decided first and the lines are
 * written to match it: a keep-alive token, a close token, the version.
 */
export type KeepAliveCase = {
  version: "HTTP/1.0" | "HTTP/1.1";
  lines: string[];
  keepAlive: boolean;
  why?:
    | "keeps"
    | "HTTP/1.0"
    | "no keep-alive in Connection"
    | "close in Connection"
    | "close in Proxy-Connection";
};

const anyCase = (word: string) => fc.mixedCase(fc.constant(word));

/** Tokens that are neither keep-alive nor close, some of them nearly so. */
const decoy = fc.constantFrom(
  "Upgrade",
  "TE",
  "x-close",
  "closed",
  "keep-alives",
  "",
);

/** The tokens spread over one to three lines of the field, in any spacing. */
const fieldLines = (name: string, tokens: string[]) =>
  fc
    .tuple(
      anyCase(name),
      fc.array(fc.nat({ max: 2 }), {
        maxLength: tokens.length,
        minLength: tokens.length,
      }),
      fc.array(fc.constantFrom(",", ", ", " , ", ",\t"), {
        maxLength: 3,
        minLength: 3,
      }),
      fc.constantFrom("", " ", "  "),
    )
    .map(([written, slots, separators, pad]) =>
      [0, 1, 2]
        .map((line) => tokens.filter((_, i) => slots[i] === line))
        .filter((group) => group.length > 0)
        .map(
          (group, line) =>
            `${written}: ${pad}${group.join(separators[line] ?? ",")}${pad}`,
        ),
    );

/** Fields whose name or value only looks like a connection option. */
const unrelated = fc.constantFrom(
  "X-Connection: close",
  "Keep-Alive: timeout=5",
  "Keep-Alive: close",
  "X-Proxy-Connection: keep-alive",
  "User-Agent: close",
);

export const keepAliveCases: fc.Arbitrary<KeepAliveCase> = fc
  .constantFrom(
    "keeps",
    "keeps",
    "HTTP/1.0",
    "no keep-alive in Connection",
    "close in Connection",
    "close in Proxy-Connection",
  )
  .chain((why) =>
    fc
      .tuple(
        fc.array(decoy, { maxLength: 3 }),
        fc.array(fc.oneof(decoy, anyCase("keep-alive")), { maxLength: 2 }),
        fc.array(anyCase("keep-alive"), {
          maxLength: 2,
          minLength: why === "no keep-alive in Connection" ? 0 : 1,
        }),
        anyCase("close"),
        fc.array(unrelated, { maxLength: 2 }),
      )
      .chain(([decoys, proxy, keeps, close, others]) => {
        const connection = [
          ...decoys,
          ...(why === "no keep-alive in Connection" ? [] : keeps),
          ...(why === "close in Connection" ? [close] : []),
        ];
        const proxyConnection = [
          ...proxy,
          ...(why === "close in Proxy-Connection" ? [close] : []),
        ];
        return fc
          .tuple(
            fc.shuffledSubarray(connection, {
              maxLength: connection.length,
              minLength: connection.length,
            }),
            fc.shuffledSubarray(proxyConnection, {
              maxLength: proxyConnection.length,
              minLength: proxyConnection.length,
            }),
          )
          .chain(([connectionTokens, proxyTokens]) =>
            fc.tuple(
              connectionTokens.length === 0
                ? fc.constant([])
                : fieldLines("Connection", connectionTokens),
              proxyTokens.length === 0
                ? fc.constant([])
                : fieldLines("Proxy-Connection", proxyTokens),
            ),
          )
          .chain(([connectionLines, proxyLines]) => {
            const lines = [...connectionLines, ...proxyLines, ...others];
            return fc.shuffledSubarray(lines, {
              maxLength: lines.length,
              minLength: lines.length,
            });
          })
          .map(
            (lines): KeepAliveCase => ({
              keepAlive: why === "keeps",
              lines,
              version: why === "HTTP/1.0" ? "HTTP/1.0" : "HTTP/1.1",
              why,
            }),
          );
      }),
  );

/**
 * An upstream's answer and what the client must get for it. `whole` is
 * the interim heads, the final head, the body and `extra` bytes the
 * upstream sends past the body's end; `expected` is the heads as written
 * minus the lines marked hop-by-hop, the final one saying close, then the
 * body. Nothing of `extra` belongs in it.
 */
export type AnswerCase = {
  whole: string;
  extra: string;
  expected: string;
  headOnly: boolean;
  cuts: number[];
  shape?: string;
};

/** A line, and whether the proxy drops it as the upstream hop's own. */
type HeadLine = readonly [line: string, hop: boolean];

const endToEnd = fc.constantFrom<HeadLine>(
  ["Content-Type: text/plain", false],
  ["Date: Sat, 05 Dec 2026 00:00:00 GMT", false],
  ["X-Request-Id: abc", false],
  ["Link: </a.css>", false],
);

/** The upstream hop's own fields, a Connection that names one included. */
const hopGroup = fc.constantFrom<HeadLine[]>(
  [["Connection: keep-alive", true]],
  [["Keep-Alive: timeout=5", true]],
  [["Proxy-Connection: keep-alive", true]],
  [
    ["Connection: close, X-Hop", true],
    ["x-hop: 1", true],
  ],
);

const headLines = (framing: HeadLine[]) =>
  fc
    .tuple(
      fc.array(endToEnd, { maxLength: 2 }),
      fc.array(hopGroup, { maxLength: 2 }),
    )
    .chain(([fields, hops]) => {
      const lines = [...framing, ...fields, ...hops.flat()];
      return fc.shuffledSubarray(lines, {
        maxLength: lines.length,
        minLength: lines.length,
      });
    });

const written = (status: string, lines: readonly HeadLine[]) =>
  `${[status, ...lines.map(([line]) => line)].join("\r\n")}\r\n\r\n`;

const kept = (status: string, lines: readonly HeadLine[]) =>
  [status, ...lines.filter(([, hop]) => !hop).map(([line]) => line)]
    .map((line) => `${line}\r\n`)
    .join("");

const interimHead = fc
  .constantFrom("HTTP/1.1 100 Continue", "HTTP/1.1 103 Early Hints")
  .chain((status) =>
    headLines([]).map((lines) => ({
      expected: `${kept(status, lines)}\r\n`,
      whole: written(status, lines),
    })),
  );

/**
 * A final answer whose end its head gives, and the body up to that end.
 * The two with a body to count come three times as often.
 */
const finalAnswer = fc.oneof(
  {
    arbitrary: fc
      .tuple(
        fc.constantFrom(
          "HTTP/1.1 200 OK",
          "HTTP/1.1 404 Not Found",
          "HTTP/1.0 200 OK",
        ),
        fc.oneof(fc.constant(""), dataBytes(1)),
      )
      .map(([status, body]) => ({
        framing: [[`Content-Length: ${body.length}`, false]] as HeadLine[],
        headOnly: false,
        parts: [["data", body]] as BodyPart[],
        shape: "content-length",
        status,
      })),
    weight: 3,
  },
  {
    arbitrary: chunkedParts.map((parts) => ({
      framing: [["Transfer-Encoding: chunked", false]] as HeadLine[],
      headOnly: false,
      parts,
      shape: "chunked",
      status: "HTTP/1.1 200 OK",
    })),
    weight: 3,
  },
  fc.constant({
    framing: [] as HeadLine[],
    headOnly: false,
    parts: [] as BodyPart[],
    shape: "204",
    status: "HTTP/1.1 204 No Content",
  }),
  fc.nat({ max: 99 }).map((length) => ({
    framing: [[`Content-Length: ${length}`, false]] as HeadLine[],
    headOnly: false,
    parts: [] as BodyPart[],
    shape: "304",
    status: "HTTP/1.1 304 Not Modified",
  })),
  fc.nat({ max: 99 }).map((length) => ({
    framing: [[`Content-Length: ${length}`, false]] as HeadLine[],
    headOnly: true,
    parts: [] as BodyPart[],
    shape: "HEAD",
    status: "HTTP/1.1 200 OK",
  })),
);

export const answerCases: fc.Arbitrary<AnswerCase> = fc
  .tuple(
    fc.array(interimHead, { maxLength: 2 }),
    finalAnswer.chain((answer) =>
      headLines(answer.framing).map((lines) => ({ ...answer, lines })),
    ),
    nextBytes,
  )
  .chain(([interims, final, extra]) => {
    const heads = [
      ...interims.map((head) => head.whole),
      written(final.status, final.lines),
    ];
    const headEnds = endsOf(heads.map((head): BodyPart => ["crlf", head]));
    const body = joined(final.parts);
    const whole = heads.join("") + body + extra;
    const expected =
      interims.map((head) => head.expected).join("") +
      kept(final.status, final.lines) +
      "connection: close\r\n\r\n" +
      body;
    return cutsOf(
      whole.length,
      [...headEnds, ...endsOf(final.parts, headEnds.at(-1))],
      tailOf(final.parts, headEnds.at(-1)),
    ).map((cuts) => ({
      cuts,
      expected,
      extra,
      headOnly: final.headOnly,
      shape: final.shape,
      whole,
    }));
  });
