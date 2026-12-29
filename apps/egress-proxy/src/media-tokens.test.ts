import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  admitsReservations,
  endedAttemptSettlement,
  type ProviderUsage,
  priceReservation,
} from "@werft-ai/platform";
import { pdfTokenBound } from "./pdf-tokens.ts";
import { pdfOf, pdfStream, scannedPdf } from "./test-support/pdf.ts";
import { type MessagesUsage, requestEstimate, usageMeter } from "./usage.ts";

const IMAGE = 5_100;

const png = (bytes: number) =>
  Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(bytes)]);
const block = (type: string, media_type: string, file: Buffer) => ({
  type,
  source: { type: "base64", media_type, data: file.toString("base64") },
});
const pdf = (file: Buffer) => block("document", "application/pdf", file);
const photo = (file: Buffer) => block("image", "image/png", file);
/** What a tool read, as the engine sends it back. */
const read = (...content: unknown[]) => ({
  role: "user",
  content: [{ type: "tool_result", tool_use_id: "toolu_1", content }],
});
const request = (messages: unknown[], model = "claude-sonnet-5-6") =>
  Buffer.from(JSON.stringify({ model, max_tokens: 32_000, messages }));
const lengthOf = (...files: Buffer[]) =>
  files.reduce((sum, file) => sum + file.toString("base64").length, 0);

/** The reserve as the API reads the proxy's. */
const counted = (usage: MessagesUsage): ProviderUsage => ({
  model: usage.model,
  inputTokens: usage.input_tokens,
  outputTokens: usage.output_tokens,
  cacheCreationInputTokens: usage.cache_creation_input_tokens,
  cacheCreation1hInputTokens: usage.cache_creation_1h_input_tokens,
  cacheReadInputTokens: usage.cache_read_input_tokens,
  speed: usage.speed,
  inferenceGeo: usage.inference_geo,
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
});

describe("a request that carries files", () => {
  const scan = scannedPdf(7, 640_000);
  const SCAN = pdfTokenBound(scan, {
    bytes: 1 << 20,
    until: Number.POSITIVE_INFINITY,
  }) as number;
  const picture = png(1_800_000);
  const asked = [read(pdf(scan)), read(photo(picture))];

  test("an image and a PDF are counted by what they are, the rest of the request by its bytes", () => {
    const sent = request([
      { role: "user", content: "가".repeat(100) },
      ...asked,
    ]);
    expect(requestEstimate(sent)).toMatchObject({
      input_tokens: sent.byteLength - lengthOf(scan, picture),
      cache_creation_input_tokens: SCAN + IMAGE,
      cache_creation_1h_input_tokens: SCAN + IMAGE,
      output_tokens: 32_000,
      estimated: true,
    });
  });

  test("a 4.5 MB scan and a 1.8 MB photo open under a session's $25 and an agent's $10, in the next turn too, and are refused once they really are too little", () => {
    const later = [...asked, { role: "assistant", content: "네." }, ...asked];
    for (const model of ["claude-sonnet-5-6", "claude-opus-5-6"]) {
      for (const messages of [asked, later]) {
        const reserve = counted(requestEstimate(request(messages, model)));
        const { costUsd } = priceReservation(reserve);
        expect(costUsd).toBeLessThan(2);
        const admits = (limit: number) =>
          admitsReservations({ costUsd: limit, tokens: null })({
            costUsd: 0,
            providerTokens: 0,
            unknownPriceCalls: 0,
            unmetered: false,
            network: "public",
            reserves: [reserve],
          });
        expect(admits(25)).toBe(true);
        expect(admits(costUsd)).toBe("spend");
      }
    }
  });

  test("a call that ended unanswered is charged its files whole, not a quarter of them as of the request's bytes", () => {
    const reserve = counted(requestEstimate(request(asked)));
    const charged = endedAttemptSettlement(reserve);
    expect(charged.cacheCreation1hInputTokens).toBe(SCAN + IMAGE);
    expect(charged.inputTokens).toBe(Math.ceil(reserve.inputTokens / 4));
  });

  // The engine's whole requests, their bytes that are not the file's, and the
  // most either Haiku 5.5 or Sonnet 5.6 billed for each on 2026-12-29.
  test.each([
    ["a scan of one page", [pdf(scannedPdf(1, 1_000))], 2_010, 2_245],
    ["a scan of seven", [pdf(scannedPdf(7, 1_000))], 2_010, 11_688],
    ["a photo", [photo(png(1_000))], 2_297, 5_532],
    ["three images", Array(3).fill(photo(png(1_000))), 3_043, 15_372],
  ])(
    "%s that ends unanswered is charged no less than one was billed",
    (_, files, bytes, billed) => {
      const { cacheCreation1hInputTokens } = endedAttemptSettlement(
        counted(requestEstimate(request([read(...files)]))),
      );
      expect(cacheCreation1hInputTokens + bytes / 4).toBeGreaterThan(billed);
    },
  );

  test("an answer that names no token count is charged them too, a stream as a JSON answer", () => {
    const sent = request(asked);
    const { input_tokens, cache_creation_1h_input_tokens } =
      requestEstimate(sent);
    const started = { id: "msg_1", model: "claude-sonnet-5-6", usage: {} };
    const answers = [
      ["application/json", JSON.stringify(started)],
      [
        "text/event-stream",
        `data: ${JSON.stringify({ type: "message_start", message: started })}\n\n`,
      ],
    ] as const;
    for (const [type, answer] of answers) {
      const meter = usageMeter(type);
      meter.observe(Buffer.from(answer));
      expect(meter.result(sent)).toMatchObject({
        input_tokens,
        cache_creation_input_tokens: cache_creation_1h_input_tokens,
        cache_creation_1h_input_tokens,
        estimated: true,
      });
    }
  });

  test("files are never counted past the longest prompt a model takes", () => {
    const long = pdf(pdfOf(400, () => ""));
    const estimate = requestEstimate(request([read(long, long)]));
    expect(estimate.cache_creation_input_tokens).toBe(1_000_000);
  });

  /** A megabyte to inflate and look at, in a file of a few kilobytes. */
  const slow: [number, Buffer] = [
    1000,
    pdfStream(" ".repeat(1 << 20), `/Type /ObjStm /N 0 /First ${1 << 20}`),
  ];

  test("a request's PDFs share what may be read of them, the rest counted by their bytes", () => {
    const file = pdfOf(1, () => "", "", [slow]);
    const one = requestEstimate(request([read(pdf(file))]));
    const many = requestEstimate(request([read(...Array(20).fill(pdf(file)))]));
    const read1 = one.cache_creation_input_tokens;
    expect(read1).toBeGreaterThan(0);
    expect(many.cache_creation_input_tokens).toBeGreaterThan(read1);
    expect(many.cache_creation_input_tokens).toBeLessThan(10 * read1);
    expect(many.input_tokens).toBeGreaterThan(10 * lengthOf(file));
  });

  test("each PDF takes some of it, however small", () => {
    const file = Buffer.from("1 0 obj<</Pages 2 0 R>>endobj 2 0 obj<<>>endobj");
    const small = Array(10_000).fill(pdf(file));
    const { input_tokens } = requestEstimate(request([read(...small)]));
    const none = Array(10_000).fill(pdf(Buffer.alloc(0)));
    const rest = request([read(...none)]).byteLength;
    expect(input_tokens - rest).toBeGreaterThan(2_000 * lengthOf(file));
  });

  test("a PDF that takes too long to read is counted by its bytes", () => {
    const sent = request([read(pdf(scannedPdf(1, 1_000)))]);
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => {
      now += 100;
      return now;
    });
    try {
      expect(requestEstimate(sent)).toMatchObject({
        input_tokens: sent.byteLength,
        cache_creation_input_tokens: 0,
      });
    } finally {
      clock.mockRestore();
    }
  });
});

describe("what is still counted by its bytes", () => {
  const file = pdfOf(1, () => "");
  const data = file.toString("base64");
  const cases: [string, unknown[], string?][] = [
    ["text that is a PDF's base64", [{ role: "user", content: data }]],
    ["a tool's text that is one", [read({ type: "text", text: data })]],
    [
      "a tool's input shaped as a PDF block",
      [
        {
          role: "assistant",
          content: [{ type: "tool_use", name: "t", input: pdf(file) }],
        },
      ],
    ],
    ["a spreadsheet said to be a PDF", [read(pdf(randomBytes(5_000)))]],
    ["a PDF said to be an image", [read(photo(file))]],
    ["an image said to be a PDF", [read(pdf(png(5_000)))]],
    [
      "a PDF whose base64 has other words in it",
      [
        read({
          type: "document",
          source: { type: "base64", data: `${data}!${data}` },
        }),
      ],
    ],
    ["a kind of block not known", [read(block("video", "video/mp4", file))]],
    ["a model that is not Claude", [read(pdf(file))], "gpt-5.5"],
    ["one with the name inside its own", [read(pdf(file))], "my-claude-proxy"],
  ];
  // Rest parameters, as a third one missing from a row would be bun's `done`.
  test.each(cases)("%s", (...[, messages, model]) => {
    const sent = request(messages, model);
    expect(requestEstimate(sent)).toMatchObject({
      input_tokens: sent.byteLength,
      cache_creation_input_tokens: 0,
    });
  });
});
