import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  SentFilesRequest,
  SentFilesResponse,
  WorkerScope,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { SecretScrubber } from "@werft-ai/system";
import {
  lookAtPicked,
  pathRefusal,
  type ReadOutputs,
  sentFileCheck,
} from "./sent-files.ts";
import { indexOutputs, type OutputIndex } from "./workspace-outputs.ts";

const SCOPE = { session_id: randomUUID() } as unknown as WorkerScope;
const VALUE = `made-up-${randomUUID()}`;
const scrubber = new SecretScrubber([VALUE]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function stage(options: {
  objects?: Record<string, string>;
  fails?: (call: number) => Error | undefined;
  noRoute?: boolean;
  /** The server says it takes why a file was not checked. */
  takesWhy?: boolean;
  checkMs?: number;
  /** The one whose bytes are not those the server names. */
  changed?: string;
  /** What `out/` has of files no checkpoint holds; null for one too large. */
  unsaved?: Record<string, string | null>;
  /** Changes the workspace once a file of it was read. */
  onRead?: (workspace: Record<string, string | null>) => void;
  refused?: string;
}) {
  const objects = options.objects ?? {};
  const workspace = { ...options.unsaved };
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
            if (request.saved !== undefined) {
              return {
                files: request.saved.flatMap((one) => {
                  const name = one.id.slice(3);
                  return "sha256" in one
                    ? [
                        {
                          id: one.id,
                          path: `out/${name}`,
                          key: `kept/${name}`,
                          sha256: one.sha256,
                        },
                      ]
                    : [];
                }),
              };
            }
            if (options.unsaved !== undefined && request.found === undefined) {
              return {
                files: [],
                ...(options.takesWhy && { takes_why: true as const }),
                unsaved: [...Object.keys(options.unsaved), "gone"].map(
                  (name) => ({
                    id: `id-${name}`,
                    path: `out/${name}`,
                    key: `kept/${name}`,
                  }),
                ),
              };
            }
            return {
              ...(options.takesWhy && { takes_why: true as const }),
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
            };
          },
        },
    objects: {
      async get(key) {
        const text = objects[key];
        if (text === undefined) throw new Error("no such object");
        return new TextEncoder().encode(text);
      },
      async putImmutable(key, body) {
        const text = new TextDecoder().decode(body as Uint8Array);
        const there = objects[key];
        if (there !== undefined && there !== text) {
          return { outcome: "conflict", sha256: hash(there) };
        }
        objects[key] = text;
        return { outcome: "created" };
      },
    },
    outputs: async ({ only, store }) => {
      if (options.refused !== undefined) {
        return { outputs: [], dropped: 0, refused: options.refused };
      }
      const outputs: OutputIndex["outputs"] = [];
      for (const path of only) {
        const text = workspace[path.slice("out/".length)];
        if (text === undefined) continue;
        if (text === null) {
          outputs.push({ path, bytes: 1, omitted: "too_large" });
          continue;
        }
        const bytes = new TextEncoder().encode(text);
        options.onRead?.(workspace);
        outputs.push(await store({ path, bytes }));
      }
      return { outputs, dropped: 0 };
    },
    warn: (message, fields) => warned.push([message, fields]),
    pdfText: async () => null,
    checkMs: options.checkMs ?? 30_000,
  });
  return {
    asked,
    warned,
    objects,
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

  test("why one was not checked goes to a server that takes it, of files stored now too", async () => {
    const files = { "a.csv": "a", "b.pdf": "%PDF-1.7 /Encrypt 5 0 R" };
    for (const options of [{ objects: files }, { unsaved: files }]) {
      const { asked, run } = stage({ ...options, takesWhy: true });
      await run();
      expect(asked.at(-1)?.found?.slice(0, 2)).toEqual([
        { id: "id-a.csv", found: "clear" },
        { id: "id-b.pdf", found: "unchecked", why: "locked" },
      ]);
    }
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

  test("files no checkpoint holds are stored, and then checked as they are stored", async () => {
    const { asked, objects, run } = stage({
      unsaved: {
        "api.yaml": "openapi: 3.1.0\n",
        "b.csv": `key,${VALUE}`,
        "big.zip": null,
      },
      // What works on in the background writes to them meanwhile.
      onRead: (workspace) => {
        for (const name of Object.keys(workspace)) {
          if (workspace[name]?.startsWith("openapi")) {
            workspace[name] = `key: ${VALUE}`;
          }
        }
      },
    });
    await run();
    expect(asked.slice(1)).toEqual([
      {
        ...SCOPE,
        saved: [
          { id: "id-api.yaml", sha256: hash("openapi: 3.1.0\n") },
          { id: "id-b.csv", sha256: hash(`key,${VALUE}`) },
          { id: "id-big.zip", left_out: "too_large" },
          { id: "id-gone", left_out: "missing" },
        ],
      },
      {
        ...SCOPE,
        found: [
          { id: "id-api.yaml", found: "clear" },
          { id: "id-b.csv", found: "secret" },
        ],
      },
    ]);
    expect(objects["kept/api.yaml"]).toBe("openapi: 3.1.0\n");
  });

  test("[보안] nothing is told of files that could not be stored as they were read", async () => {
    for (const options of [
      { objects: { "kept/a.csv": "another's" } },
      { refused: "no descriptor directory" },
    ]) {
      const { asked, warned, run } = stage({
        ...options,
        unsaved: { "a.csv": "a" },
      });
      await run();
      expect(asked).toEqual([SCOPE]);
      expect(warned).toHaveLength(1);
    }
  });

  test("a file that stays unchecked leaves a record of why, without its name", async () => {
    const { warned, run } = stage({ objects: { "plan.pdf": "%PDF-1.7" } });
    await run();
    expect(warned).toMatchObject([
      [
        "worker.sent_files.unchecked",
        { file_id: "id-plan.pdf", why: "pdf", bytes: 8 },
      ],
      [
        "worker.sent_files.unchecked",
        { file_id: "id-gone", why: "not_as_stored" },
      ],
    ]);
    const late = stage({ objects: { "a.csv": "a" }, checkMs: -1 });
    await late.run();
    expect(late.warned[0]).toMatchObject([expect.anything(), { why: "time" }]);
    const stopped = stage({ objects: { "a.csv": "a" } });
    await stopped.run(() => true);
    expect(stopped.warned[0]).toMatchObject([
      expect.anything(),
      { why: "stopped" },
    ]);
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

describe("the look at files as the agent picks them", () => {
  const outputsOf =
    (texts: Record<string, string | null>, refused?: string): ReadOutputs =>
    async ({ only, store }) => {
      if (refused !== undefined) return { outputs: [], dropped: 0, refused };
      const outputs: OutputIndex["outputs"] = [];
      for (const path of only) {
        const text = texts[path];
        if (text === undefined) continue;
        outputs.push(
          text === null
            ? { path, bytes: 1, omitted: "too_large" }
            : await store({ path, bytes: new TextEncoder().encode(text) }),
        );
      }
      return { outputs, dropped: 0 };
    };
  const send = "mcp__werft__send_files";
  const texts = {
    "out/ok.yaml": "openapi: 3.1.0\n",
    "out/keys.csv": `key,${VALUE}`,
    "out/locked.pdf": "%PDF-1.7",
    "out/big.zip": null,
  };
  const look = (
    paths: string[],
    over: Partial<Parameters<typeof lookAtPicked>[2]> & { tool?: string } = {},
  ) =>
    lookAtPicked(
      over.tool ?? send,
      { paths },
      {
        outputs: outputsOf(texts),
        scrubber,
        pdfText: async () => null,
        ...over,
      },
    );

  test("tells which will not be posted and why, and never the value", async () => {
    const told = (await look([...Object.keys(texts), "out/gone.txt"])) ?? "";
    expect(told.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      expect.stringMatching(/^- "out\/keys\.csv": its name or contents/),
      expect.stringMatching(/^- "out\/locked\.pdf": it is broken or of a form/),
      expect.stringMatching(/^- "out\/big\.zip": it is past the size/),
      expect.stringMatching(/^- "out\/gone\.txt": there is no such file/),
    ]);
    expect(told).toContain("say that it is not attached and why");
    expect(told).toContain("give no path in the workspace");
    expect(told).not.toContain("ok.yaml");
    expect(told).not.toContain(VALUE);
  });

  test("sends to the session's page only for a file that is kept there", async () => {
    const PAGE = "downloaded from the session's page";
    for (const [path, kept] of [
      ["out/keys.csv", true],
      ["out/locked.pdf", true],
      ["out/big.zip", false],
      ["out/gone.txt", false],
    ] as const) {
      expect([path, (await look([path]))?.includes(PAGE)]).toEqual([
        path,
        kept,
      ]);
    }
  });

  test("says nothing of files that are fine, of another tool, or when it could not tell", async () => {
    expect(await look(["out/ok.yaml"])).toBeUndefined();
    expect(await look(["out/keys.csv"], { tool: "Write" })).toBeUndefined();
    expect(await look(["out/ok.yaml"], { lookMs: -1 })).toBeUndefined();
    expect(
      await look(["out/keys.csv"], { scrubber: undefined }),
    ).toBeUndefined();
    expect(
      await look(["out/keys.csv"], { outputs: outputsOf({}, "no procfs") }),
    ).toBeUndefined();
  });
});

describe.skipIf(!existsSync("/proc/self/fd"))(
  "[보안] a turn's files read from the workspace",
  () => {
    test("go out as they were read, whatever work in the background makes of them", async () => {
      const root = await mkdtemp(join(tmpdir(), "sent-files-"));
      try {
        await mkdir(join(root, "out"));
        await writeFile(join(root, "outside.txt"), "the worker's own\n");
        await writeFile(join(root, "out", "api.yaml"), "openapi: 3.1.0\n");
        await writeFile(join(root, "out", "swapped.yaml"), "a: 1\n");
        await symlink("../outside.txt", join(root, "out", "link.txt"));
        await symlink("/proc/self/environ", join(root, "out", "environ"));
        const names = ["api.yaml", "environ", "link.txt", "swapped.yaml"];
        const kept = new Map<string, Uint8Array>();
        const asked: SentFilesRequest[] = [];
        await sentFileCheck({
          gateway: {
            async sentFiles(request) {
              asked.push(request);
              if (request.saved !== undefined) {
                return {
                  files: request.saved.flatMap((one) =>
                    "sha256" in one
                      ? [
                          {
                            id: one.id,
                            path: `out/${one.id}`,
                            key: one.id,
                            sha256: one.sha256,
                          },
                        ]
                      : [],
                  ),
                };
              }
              return request.found === undefined
                ? {
                    files: [],
                    unsaved: names.map((id) => ({
                      id,
                      path: `out/${id}`,
                      key: id,
                    })),
                  }
                : { files: [] };
            },
          },
          objects: {
            get: async (key) => kept.get(key),
            async putImmutable(key, body) {
              kept.set(key, (body as Uint8Array).slice());
              // Once the first is stored, both are changed under the reader.
              await writeFile(join(root, "out", "api.yaml"), `k: ${VALUE}\n`);
              await rm(join(root, "out", "swapped.yaml"), { force: true });
              await symlink(
                "../outside.txt",
                join(root, "out", "swapped.yaml"),
              ).catch(() => undefined);
              return { outcome: "created" };
            },
          },
          outputs: (input) => indexOutputs({ ...input, workspaceRoot: root }),
          warn: () => undefined,
        })(SCOPE, scrubber, () => false);
        expect([...kept.keys()]).toEqual(["api.yaml"]);
        expect(new TextDecoder().decode(kept.get("api.yaml"))).toBe(
          "openapi: 3.1.0\n",
        );
        expect(asked[1]?.saved).toEqual([
          { id: "api.yaml", sha256: hash("openapi: 3.1.0\n") },
          { id: "environ", left_out: "missing" },
          { id: "link.txt", left_out: "missing" },
          { id: "swapped.yaml", left_out: "missing" },
        ]);
        expect(asked[2]?.found).toEqual([{ id: "api.yaml", found: "clear" }]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  },
);
