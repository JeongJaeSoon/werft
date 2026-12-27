import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { TURN_FILE_MAX_BYTES } from "@werft-ai/contracts";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import { createSlackBotApi } from "./slack-config-api.ts";
import {
  createSlackFileReader,
  createSlackFileUploader,
} from "./slack-file-api.ts";

const FILE = "F0FILE";
const DOWNLOAD = `https://files.slack.com/files-pri/T0-${FILE}/download/a`;
const BOT = randomUUID();

type Sent = { url: string; auth: string | null; redirect: string | undefined };

/** A Slack that answers `info` for the file and `download` at its address. */
function slack(
  info: Record<string, unknown>,
  download: () => Response = () => new Response("hello"),
  maxBytes?: number,
) {
  const sent: Sent[] = [];
  const reader = createSlackFileReader({
    ...(maxBytes === undefined ? {} : { maxBytes }),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      sent.push({
        url,
        auth: new Headers(init?.headers).get("authorization"),
        redirect: init?.redirect,
      });
      return url.includes("/api/files.info") ? Response.json(info) : download();
    }) as typeof fetch,
  });
  return { read: () => reader.read(BOT, FILE), sent };
}

const uploaded = (more: Record<string, unknown> = {}) => ({
  ok: true,
  file: { id: FILE, mode: "hosted", url_private_download: DOWNLOAD, ...more },
});

const bytesOf = (text: string) => Buffer.from(text, "latin1");

describe("a file of a Slack message", () => {
  for (const [kind, body] of [
    ["png", bytesOf("\x89PNG\r\n\x1a\n\0\0")],
    ["jpg", bytesOf("\xff\xd8\xff\xe0\0")],
    ["gif", bytesOf("GIF89a\0")],
    ["webp", bytesOf("RIFF\0\0\0\0WEBPVP8 ")],
    ["pdf", bytesOf("%PDF-1.7\n\0")],
    ["txt", bytesOf("2026-12-25 12:00 ERROR timed out\n")],
    ["txt", bytesOf("")],
    ["txt", bytesOf("name,sum\nkim,3\n")],
    // Excel, Word, PowerPoint and zip start alike.
    ["bin", bytesOf("PK\x03\x04\x14\0\x06\0")],
    ["bin", bytesOf("\x1f\x8b\x08\0")],
    ["bin", bytesOf("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1\0")],
    // Starts as UTF-16 does and is none.
    ["bin", bytesOf("\xff\xfe\x00\xd8\x41\x00")],
  ] as const) {
    test(`is read as ${kind} by its ${body.length} bytes, whatever Slack calls it`, async () => {
      const { read } = slack(
        uploaded({ mimetype: "application/zip", name: "a.zip" }),
        () => new Response(body),
      );
      expect(await read()).toEqual({
        outcome: "read",
        kind,
        bytes: Buffer.from(body),
      });
    });
  }

  test("in UTF-16 is made UTF-8", async () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("가나", "utf16le"),
    ]);
    const answer = await slack(uploaded(), () => new Response(utf16)).read();
    expect(answer).toMatchObject({ outcome: "read", kind: "txt" });
    expect(
      new TextDecoder().decode((answer as { bytes: Uint8Array }).bytes),
    ).toContain("가나");
  });

  test("of 64 MB is read", async () => {
    expect(TURN_FILE_MAX_BYTES).toBe(64 * 1024 * 1024);
    const { read } = slack(
      uploaded(),
      () => new Response(new Uint8Array(TURN_FILE_MAX_BYTES)),
    );
    const answer = await read();
    expect(answer.outcome).toBe("read");
    const over = slack(
      uploaded(),
      () => new Response(new Uint8Array(TURN_FILE_MAX_BYTES + 1)),
    );
    expect(await over.read()).toEqual({
      outcome: "unread",
      reason: "too_large",
    });
  });

  test("at the size limit is read, and one byte over is not", async () => {
    const at = slack(uploaded(), () => new Response("12345"), 5);
    expect(await at.read()).toMatchObject({ outcome: "read" });
    // Slack saying a smaller size changes nothing: what arrives counts.
    const over = slack(uploaded({ size: 1 }), () => new Response("123456"), 5);
    expect(await over.read()).toEqual({
      outcome: "unread",
      reason: "too_large",
    });
  });

  test("Slack says is over the limit is not downloaded", async () => {
    const { read, sent } = slack(uploaded({ size: 6 }), undefined, 5);
    expect(await read()).toEqual({ outcome: "unread", reason: "too_large" });
    expect(sent).toHaveLength(1);
  });
});

describe("the bot's credential", () => {
  test("goes to Slack's API and its file host only, following no redirect", async () => {
    const { read, sent } = slack(uploaded(), () =>
      Response.redirect("https://elsewhere.example/a", 302),
    );
    expect(await read()).toEqual({ outcome: "unread", reason: "failed" });
    expect(sent.map(({ url }) => new URL(url).origin)).toEqual([
      "https://slack.com",
      "https://files.slack.com",
    ]);
    expect(sent[1]).toEqual({
      url: DOWNLOAD,
      auth: `Bearer ${BOT}`,
      redirect: "manual",
    });
  });

  for (const [name, more] of [
    ["kept elsewhere", { is_external: true }],
    ["of an external mode", { mode: "external" }],
    [
      "at another host",
      { url_private_download: "https://elsewhere.example/a" },
    ],
    [
      "at a host that only begins like Slack's",
      { url_private_download: "https://files.slack.com.example/a" },
    ],
    [
      "over plain HTTP",
      { url_private_download: "http://files.slack.com/files-pri/a" },
    ],
    ["with no address", { url_private_download: undefined }],
  ] as const) {
    test(`is sent nowhere for a file ${name}`, async () => {
      const { read, sent } = slack(uploaded(more));
      expect(await read()).toEqual({ outcome: "unread", reason: "external" });
      expect(sent).toHaveLength(1);
    });
  }
});

describe("a file Slack does not give", () => {
  for (const [error, reason] of [
    ["file_not_found", "deleted"],
    ["file_deleted", "deleted"],
    ["missing_scope", "no_permission"],
  ] as const) {
    test(`with ${error} is ${reason}`, async () => {
      expect(await slack({ ok: false, error }).read()).toEqual({
        outcome: "unread",
        reason,
      });
    });
  }

  test("as deleted since is deleted", async () => {
    expect(await slack(uploaded({ mode: "tombstone" })).read()).toEqual({
      outcome: "unread",
      reason: "deleted",
    });
    const gone = slack(uploaded(), () => new Response("", { status: 404 }));
    expect(await gone.read()).toEqual({
      outcome: "unread",
      reason: "deleted",
    });
  });

  test("for its own trouble may be asked for again", async () => {
    const down = slack(uploaded(), () => new Response("", { status: 503 }));
    expect(await down.read()).toEqual({ outcome: "unread", reason: "failed" });
  });
});

test("[보안] a file's bytes go to no address but Slack's own", async () => {
  const urls: string[] = [];
  const upload = createSlackFileUploader({
    fetch: (async (input: string | URL | Request) => {
      urls.push(String(input));
      return Response.json({
        ok: true,
        file_id: FILE,
        upload_url: "https://files.slack.com.example/upload/v1/a",
      });
    }) as typeof fetch,
  });
  const file = { name: "a.csv", bytes: new Uint8Array(1) };
  await expect(upload(BOT, file)).rejects.toMatchObject({
    code: "unexpected_answer",
  });
  expect(urls).toEqual(["https://slack.com/api/files.getUploadURLExternal"]);
});

function standIn() {
  const slack = createFakeSlackWebApi();
  slack.apps.set("A0FILES", {
    appId: "A0FILES",
    clientId: "client",
    clientSecret: randomUUID(),
    signingSecret: randomUUID(),
    manifest: null,
    botTokens: [BOT],
  });
  const send = async (input: string | URL | Request, init?: RequestInit) =>
    (await slack.handle(new Request(input, init))) ??
    new Response("", { status: 404 });
  return { slack, send, origin: "http://mock-slack:4020" };
}

test("the stand-in for Slack shows an uploaded file once a post names it", async () => {
  const { slack, send, origin } = standIn();
  const options = { apiUrl: `${origin}/api`, fetch: send as typeof fetch };
  const bytes = new TextEncoder().encode("a,b");
  const id = await createSlackFileUploader(options)(BOT, {
    name: "보고서.csv",
    bytes,
  });
  expect(slack.messages).toEqual([]);
  const answer = await createSlackBotApi(options).postFiles?.(BOT, {
    channelId: "C0HERE",
    threadTs: "100.000100",
    files: [{ id, title: "보고서.csv" }],
  });
  expect(answer?.body).toMatchObject({ ok: true });
  expect(slack.messages).toMatchObject([
    { channelId: "C0HERE", threadTs: "100.000100", text: "보고서.csv" },
  ]);
  expect(await createSlackFileReader(options).read(BOT, id)).toMatchObject({
    outcome: "read",
    bytes: Buffer.from(bytes),
  });
});

test("the stand-in for Slack gives a file to an app's token, and to no other", async () => {
  const { send, origin } = standIn();
  await send(`${origin}/fake/files/${FILE}`, { method: "PUT", body: "hello" });

  const reader = createSlackFileReader({
    apiUrl: `${origin}/api`,
    fetch: send as typeof fetch,
  });
  expect(await reader.read(BOT, FILE)).toMatchObject({
    outcome: "read",
    kind: "txt",
  });
  expect((await send(`${origin}/files/${FILE}`)).status).toBe(302);

  await send(`${origin}/fake/files/${FILE}`, { method: "DELETE" });
  expect(await reader.read(BOT, FILE)).toEqual({
    outcome: "unread",
    reason: "deleted",
  });
});
