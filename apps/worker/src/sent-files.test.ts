import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  SENT_FILE_ADDRESSES_CHARS_PER_CALL,
  type SentFilesRequest,
  type SentFilesResponse,
  type WorkerScope,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { SecretScrubber } from "@werft-ai/system";
import { pathRefusal, sentFileCheck } from "./sent-files.ts";

const SCOPE = { session_id: randomUUID() } as unknown as WorkerScope;
const VALUE = `made-up-${randomUUID()}`;
const scrubber = new SecretScrubber([VALUE]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function stage(options: {
  objects?: Record<string, string>;
  fails?: (call: number) => Error | undefined;
  noRoute?: boolean;
  /** The server notes the addresses in the files. */
  notes?: boolean;
  checkMs?: number;
  /** The one whose bytes are not those the server names. */
  changed?: string;
}) {
  const objects = options.objects ?? {};
  const asked: SentFilesRequest[] = [];
  const warned: unknown[] = [];
  const check = sentFileCheck({
    gateway: options.noRoute
      ? {}
      : {
          async sentFiles(request): Promise<SentFilesResponse> {
            asked.push(request);
            const error = options.fails?.(asked.length);
            if (error !== undefined) throw error;
            return {
              files:
                request.found === undefined
                  ? [...Object.keys(objects), "gone"].map((key) => ({
                      id: `id-${key}`,
                      path: `out/${key}`,
                      key,
                      sha256:
                        key === options.changed
                          ? hash("as it was")
                          : hash(objects[key] ?? ""),
                    }))
                  : [],
              ...(options.notes && { notes_addresses: true as const }),
            };
          },
        },
    objects: {
      async get(key) {
        const text = objects[key];
        if (text === undefined) throw new Error("no such object");
        return new TextEncoder().encode(text);
      },
    },
    warn: (message, fields) => warned.push([message, fields]),
    pdfText: async () => null,
    checkMs: options.checkMs ?? 30_000,
  });
  return {
    asked,
    warned,
    run: (cancelled = () => false) => check(SCOPE, scrubber, cancelled),
  };
}

test("[보안] a path with a secret value is refused before the server hears of it, unnamed", () => {
  const send = "mcp__werft__send_files";
  const of = (tool: string, ...paths: unknown[]) =>
    pathRefusal(tool, { paths }, scrubber);
  for (const path of [`out/${VALUE}.csv`, `out/${VALUE}/a.csv`]) {
    const refused = of(send, "out/ok.csv", path);
    expect(refused).toContain("file_name_secret");
    expect(refused).not.toContain(VALUE);
    expect(of("Read", path)).toBeNull();
  }
  expect(of(send, "out/ok.csv", 5)).toBeNull();
  expect(pathRefusal(send, {}, scrubber)).toBeNull();
});

test("a path that could not be checked is refused", () => {
  const paths = ["a ".repeat(17 * 1024 * 1024)];
  expect(pathRefusal("mcp__werft__send_files", { paths }, scrubber)).toContain(
    "file_name_secret",
  );
});

describe("the check of the files a turn's agent picked", () => {
  test("tells what each file is, and never the value", async () => {
    const { asked, warned, run } = stage({
      objects: {
        "a.csv": "a,b",
        "b.csv": `key,${VALUE}`,
        "c.pdf": "%PDF-1.7",
      },
    });
    await run();
    expect(asked).toEqual([
      SCOPE,
      {
        ...SCOPE,
        found: [
          { id: "id-a.csv", found: "clear" },
          { id: "id-b.csv", found: "secret" },
          { id: "id-c.pdf", found: "unchecked" },
          { id: "id-gone", found: "unchecked" },
        ],
      },
    ]);
    expect(JSON.stringify([asked, warned])).not.toContain(VALUE);
  });

  test("where addresses are noted, tells those in the files, all before the files are clear", async () => {
    const many = Array.from(
      { length: SENT_FILE_ADDRESSES_CHARS_PER_CALL / 32 + 1 },
      (_, at) => `https://example.com/${String(at).padStart(12, "0")}\n`,
    );
    const { asked, run } = stage({
      objects: { "a.csv": many.join("") },
      notes: true,
    });
    await run();
    const [, first, last, ...more] = asked;
    expect(more).toEqual([]);
    expect(first?.found).toBeUndefined();
    expect(last?.found?.[0]).toEqual({ id: "id-a.csv", found: "clear" });
    const told = [...(first?.addresses ?? []), ...(last?.addresses ?? [])];
    // The file's name reads as an address too.
    expect(told.filter((one) => one.includes("example.com"))).toEqual(
      many.map((line) => line.trim()),
    );
    for (const call of [first, last]) {
      expect(call?.addresses?.join("").length).toBeLessThanOrEqual(
        SENT_FILE_ADDRESSES_CHARS_PER_CALL,
      );
    }
  });

  test("where addresses are noted and one call of them fails, no file is told clear", async () => {
    const { asked, warned, run } = stage({
      objects: { "a.csv": "a" },
      notes: true,
      fails: (call) => (call > 1 ? new Error("cut") : undefined),
    });
    await run();
    expect(asked.slice(1).every((one) => one.addresses !== undefined)).toBe(
      true,
    );
    expect(warned).toHaveLength(1);
  });

  test("bytes other than the ones that would go out are unchecked", async () => {
    const { asked, run } = stage({
      objects: { "a.csv": "a", "b.csv": "b" },
      changed: "a.csv",
    });
    await run();
    expect(asked[1]?.found?.map((file) => file.found)).toEqual([
      "unchecked",
      "clear",
      "unchecked",
    ]);
  });

  test("out of time or cancelled, what is left is unchecked", async () => {
    for (const { checkMs, cancelled } of [
      { checkMs: -1, cancelled: false },
      { checkMs: 30_000, cancelled: true },
    ]) {
      const { asked, run } = stage({ objects: { "a.csv": "a" }, checkMs });
      await run(() => cancelled);
      expect(asked[1]?.found?.map((file) => file.found)).toEqual([
        "unchecked",
        "unchecked",
      ]);
    }
  });

  test("a server without the route is asked once", async () => {
    const { asked, run } = stage({
      fails: () =>
        new WorkerGatewayRequestError(404, null, "no such route", false),
    });
    await run();
    await run();
    expect(asked).toHaveLength(1);
    await stage({ noRoute: true }).run();
  });

  test("a cut call is made again, and one that never answers ends in a warning", async () => {
    const once = stage({
      objects: { "a.csv": "a" },
      fails: (call) => (call === 1 ? new Error("cut") : undefined),
    });
    await once.run();
    expect(once.asked).toHaveLength(3);
    const never = stage({ fails: () => new Error("cut") });
    await never.run();
    expect(never.asked).toHaveLength(3);
    expect(never.warned).toHaveLength(1);
  });
});
