// Files that go with console messages, over the stored rows and a store in
// memory: who uploads one, who gets one, and how it comes back.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  type SessionDetail,
  uploadFileResponseSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  createCompanyFileCheck,
  createMessageFileService,
  type MessageFileService,
  SessionServiceError,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor, keyBearerFor } from "../../test-support/bearer.ts";
import { registerMessageFileRoutes } from "./files.ts";

const createApiApp = recordRouteErrors("routes/sessions/files.test.ts");

const PERSON = randomUUID();
const SESSION: string = randomUUID();
const OTHER_SESSION: string = randomUUID();
const HANDED = "a".repeat(32);
const MAX = 1_000;
const headers = { Authorization: bearerFor(PERSON) };

let client: PGlite;
let db: Database;
let service: MessageFileService;
let app: ReturnType<typeof createApiApp>;
const tempRoot = mkdtempSync(join(tmpdir(), "message-files-"));
const objects = new Map<string, Uint8Array>();
/** Who may read `SESSION` and `OTHER_SESSION` now. */
let readers: string[];
let storeDown = false;
let rules: ReturnType<typeof companyRules> | null = null;
/** What a request deleted in Slack takes from everyone. */
let withheldTurns: number[] = [];
let withheldMessages: number[] = [];
let withheldPaths: string[] = [];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // Only the rows of the files themselves.
  await client.exec("SET session_replication_role = replica");
  service = createMessageFileService({
    sessions: {
      async getSession(actor, id) {
        const reader = actor.subject.principal?.id;
        if (
          ![SESSION, OTHER_SESSION].includes(id) ||
          !readers.includes(reader ?? "")
        ) {
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        }
        return { id } as SessionDetail;
      },
    },
    store: schema.createPostgresMessageFiles(db),
    withheld: {
      withheldFiles: async () => ({
        unnamed: [],
        turn: (sequence) =>
          withheldTurns.includes(sequence) ? "later_request" : null,
        message: (sequence) =>
          withheldMessages.includes(sequence) ? "later_request" : null,
        output: (path) =>
          withheldPaths.includes(path) ? "later_request" : null,
      }),
    },
    handed: {
      handed: async (sessionId, fileId) =>
        sessionId === SESSION && fileId === HANDED
          ? {
              turn: 1,
              path: "out/page.html",
              bytes: 4,
              object: { key: "handed", version: "v1" },
            }
          : null,
    },
    objects: {
      async putImmutable(key, body) {
        if (storeDown) {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "The store is down",
          );
        }
        const parts: Uint8Array[] = [];
        if (body instanceof Uint8Array) parts.push(body);
        else {
          for await (const part of body.open()) parts.push(part.slice());
        }
        objects.set(key, new Uint8Array(Buffer.concat(parts)));
        return { outcome: "created" } as never;
      },
      async stream(key) {
        if (storeDown) {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "The store is down",
          );
        }
        const stored = objects.get(key);
        return (
          stored &&
          (async function* () {
            // One buffer for every chunk, as a store may read into.
            const chunk = new Uint8Array(4);
            for (let at = 0; at < stored.byteLength; at += 4) {
              const part = stored.subarray(at, at + 4);
              chunk.set(part);
              yield chunk.subarray(0, part.byteLength);
            }
          })()
        );
      },
    },
    tempRoot,
    maxBytes: MAX,
    checkFile: createCompanyFileCheck({
      rulesOf: async () => rules,
      pdfText: async () => null,
    }),
  });
  app = createApiApp({
    registerRoutes: (router) => registerMessageFileRoutes(router, service),
  });
}, 60_000);

afterAll(async () => {
  rmSync(tempRoot, { recursive: true, force: true });
  await client.close();
});

const upload = (
  body: BodyInit,
  name = "a.csv",
  sent: Record<string, string> = headers,
) =>
  app.request("/v1/files", {
    method: "POST",
    headers: { ...sent, "x-file-name": encodeURIComponent(name) },
    body,
  });

async function uploaded(body: BodyInit, name?: string) {
  const response = await upload(body, name);
  expect(response.status).toBe(201);
  return uploadFileResponseSchema.parse(await response.json());
}

/** As a turn of `session` takes the person's file. */
const taken = (id: string, session = SESSION) =>
  client.query(
    `UPDATE message_files SET session_id = $2, turn_sequence = 1, position = 1
     WHERE id = $1`,
    [id, session],
  );

const download = (id: string, session = SESSION, sent = headers) =>
  app.request(`/v1/sessions/${session}/files/${id}`, { headers: sent });

const codeOf = async (response: Response) =>
  apiErrorResponseSchema.parse(await response.json()).error.code;

test("an upload is kept with its name and size, and comes back as sent once its message is in a session", async () => {
  readers = [PERSON];
  const file = await uploaded("매출,1\n", "매출 보고.csv");
  expect(file).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{32}$/),
    name: "매출 보고.csv",
    bytes: 9,
  });
  // No message took it yet: it is in no session.
  expect((await download(file.id)).status).toBe(404);
  await taken(file.id);
  // The second read is of the session's own copy.
  for (let read = 0; read < 2; read += 1) {
    const response = await download(file.id);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("매출,1\n");
  }
});

test("[보안] a page or a drawing comes back as a download no browser runs", async () => {
  readers = [PERSON];
  for (const name of ["page.html", "drawing.svg"]) {
    const { id } = await uploaded("<svg onload='alert(1)'/>", name);
    await taken(id);
    const response = await download(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/octet-stream",
    );
    expect(response.headers.get("Content-Disposition")).toStartWith(
      `attachment; filename="${name}"`,
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  }
});

test("a file the agent handed over is given by its last name", async () => {
  readers = [PERSON];
  objects.set("handed", new TextEncoder().encode("<p/>"));
  const response = await download(HANDED);
  expect(response.headers.get("Content-Disposition")).toStartWith(
    `attachment; filename="page.html"`,
  );
  expect(await response.text()).toBe("<p/>");
});

test("[보안] a file the agent handed over is held for a rule of the workspace that blocks a push", async () => {
  readers = [PERSON];
  objects.set("handed", new TextEncoder().encode("담당 staff-17"));
  const { id } = await uploaded("담당 staff-17");
  await taken(id);
  const staff = { name: "사번", regex: /staff-\d+/g };
  try {
    rules = companyRules(staff);
    const held = await download(HANDED);
    expect(held.status).toBe(403);
    const { error } = apiErrorResponseSchema.parse(await held.json());
    expect(error.details).toEqual({
      reason_code: "file_secret",
      rules: ["사번"],
    });
    expect((await download(id)).status).toBe(200);

    rules = companyRules({ ...staff, blocksPush: false });
    const given = await download(HANDED);
    expect(given.status).toBe(200);
    expect(await given.text()).toBe("담당 staff-17");
  } finally {
    rules = null;
  }
});

test("[보안] a file is given to those who may read its session, and by that session alone", async () => {
  readers = [PERSON];
  const { id } = await uploaded("mine");
  await taken(id);
  expect((await download(id, OTHER_SESSION)).status).toBe(404);
  expect((await download(HANDED, OTHER_SESSION)).status).toBe(404);
  expect((await download(id)).status).toBe(200);

  const stranger = { Authorization: bearerFor(randomUUID()) };
  expect((await download(id, SESSION, stranger)).status).toBe(404);
  // Once they may no longer see the session, its files are gone for them too.
  readers = [];
  for (const file of [id, HANDED]) {
    const response = await download(file);
    expect(response.status).toBe(404);
    expect(await codeOf(response)).toBe("NOT_FOUND");
  }
});

test("[보안] a file of a request deleted in Slack is given to nobody, whoever uploaded it, and stays in store", async () => {
  readers = [PERSON];
  objects.set("handed", new TextEncoder().encode("<p/>"));
  const { id } = await uploaded("mine");
  await taken(id);
  const status = async () => [
    (await download(id)).status,
    (await download(HANDED)).status,
  ];
  expect(await status()).toEqual([200, 200]);
  const kept = [...objects.keys()];
  try {
    withheldPaths = ["out/page.html"];
    expect(await status()).toEqual([200, 404]);
    withheldPaths = [];
    // What the turn made goes, and not what its own message brought.
    withheldTurns = [1];
    expect(await status()).toEqual([200, 404]);
    withheldMessages = [1];
    expect(await status()).toEqual([404, 404]);
  } finally {
    withheldPaths = [];
    withheldMessages = [];
    withheldTurns = [];
  }
  expect([...objects.keys()]).toEqual(kept);
});

test("[보안] only a person signed in to the console uploads", async () => {
  const before = objects.size;
  const response = await upload("x", "a.csv", {
    Authorization: keyBearerFor(PERSON),
  });
  expect(response.status).toBe(403);
  // Behind the list of what a key may call, the service refuses it too.
  expect(() =>
    service.uploader(testCaller(PERSON), { name: "a.csv", bytes: 1 }),
  ).toThrow("signed in to the console");
  expect(objects.size).toBe(before);
});

test("a file past the limit is refused, whether or not its sender says its size, and none of it is kept", async () => {
  const before = objects.size;
  const rows = () => client.query("SELECT 1 FROM message_files");
  const kept = (await rows()).rows.length;
  const said = await app.request("/v1/files", {
    method: "POST",
    headers: { ...headers, "x-file-name": "a", "content-length": "1001" },
    body: "x".repeat(MAX + 1),
  });
  const unsaid = await upload(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    }),
  );
  for (const response of [said, unsaid]) {
    expect(response.status).toBe(413);
    expect(await codeOf(response)).toBe("PAYLOAD_TOO_LARGE");
  }
  expect(objects.size).toBe(before);
  expect((await rows()).rows).toHaveLength(kept);
  expect((await uploaded("x".repeat(MAX))).bytes).toBe(MAX);
});

test("a file with no name, or one that does not decode, is refused", async () => {
  expect((await upload("x", " \n ")).status).toBe(400);
  const response = await app.request("/v1/files", {
    method: "POST",
    headers: { ...headers, "x-file-name": "%E0%A4%A" },
    body: "x",
  });
  expect(response.status).toBe(400);
});

test("while the store is down an upload and a download say so", async () => {
  readers = [PERSON];
  const { id } = await uploaded("x");
  await taken(id);
  storeDown = true;
  try {
    expect((await upload("x")).status).toBe(503);
    expect((await download(id)).status).toBe(503);
  } finally {
    storeDown = false;
  }
  expect((await download(id)).status).toBe(200);
});
