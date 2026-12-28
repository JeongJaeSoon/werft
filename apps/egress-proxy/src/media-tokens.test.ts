import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  admitsReservations,
  endedAttemptSettlement,
  type ProviderUsage,
  priceReservation,
} from "@werft-ai/platform";
import { pdfOf, scannedPdf } from "./test-support/pdf.ts";
import { type MessagesUsage, requestEstimate, usageMeter } from "./usage.ts";

const IMAGE = 4_784;
const PAGE = 1_568;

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
  const picture = png(1_800_000);
  const asked = [read(pdf(scan)), read(photo(picture))];

  test("an image and a PDF are counted by what they are, the rest of the request by its bytes", () => {
    const sent = request([
      { role: "user", content: "가".repeat(100) },
      ...asked,
    ]);
    expect(requestEstimate(sent)).toMatchObject({
      input_tokens: sent.byteLength - lengthOf(scan, picture),
      cache_creation_input_tokens: 7 * PAGE + IMAGE,
      cache_creation_1h_input_tokens: 7 * PAGE + IMAGE,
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
    expect(charged.cacheCreation1hInputTokens).toBe(7 * PAGE + IMAGE);
    expect(charged.inputTokens).toBe(Math.ceil(reserve.inputTokens / 4));
  });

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

  test("an image is counted at the most one costs, however small it says it is", () => {
    const estimate = requestEstimate(request([read(photo(png(40)))]));
    expect(estimate.cache_creation_input_tokens).toBe(IMAGE);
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
