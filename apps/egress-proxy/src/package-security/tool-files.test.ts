import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  packToolVersions,
  TOOL_ORIGINS,
  type ToolVersionList,
} from "@werft-ai/system/tools";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startFakePackageRegistry } from "@werft-ai/testkit/fakes/package-registry";
import { halfAListOfVersions } from "@werft-ai/testkit/fakes/tool-versions";
import { startCredentialProxy } from "../credential.ts";
import { createProxyLogger } from "../logger.ts";
import { startToolVersionSource } from "./advisory-source.ts";

const KEY = randomBytes(24).toString("hex");
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const file = (name: string) => ({ file: name, sha256: sha256(name) });

const LIST: ToolVersionList = {
  generated_at: ago(0),
  tools: {
    node: {
      "22.20.0": {
        at: ago(30 * DAY),
        tag: "v22.20.0",
        files: { "linux-x64": file("node-v22.20.0-linux-x64.tar.gz") },
      },
    },
    python: {
      "3.13.9": {
        at: ago(30 * DAY),
        tag: "20251014",
        files: { "linux-x64": file("cpython-3.13.9+20251014-x64.tar.gz") },
      },
    },
    just: {
      // Seven days is where the wait ends.
      "1.1.0": {
        at: ago(7 * DAY + 60_000),
        tag: "1.1.0",
        files: { "linux-x64": file("just-1.1.0.tar.gz") },
      },
      "1.2.0": {
        at: ago(7 * DAY - 60_000),
        tag: "1.2.0",
        files: { "linux-x64": file("just-1.2.0.tar.gz") },
      },
      "1.0.0": { at: ago(90 * DAY), tag: "1.0.0", files: {} },
    },
  },
};

const stops: Array<() => void | Promise<unknown>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The tool routes in front of their origins, each a folder of one server. */
function route(list: ToolVersionList | null = LIST, days = 7) {
  const origins = startFakePackageRegistry({
    "/tools-node/v22.20.0/node-v22.20.0-linux-x64.tar.gz": { body: "node" },
    "/tools-github/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9+20251014-x64.tar.gz":
      { body: "python" },
    "/tools-github/casey/just/releases/download/1.1.0/just-1.1.0.tar.gz": {
      body: "just",
    },
  });
  const authorizer = startFakeEgressAuthorizer(({ body }) =>
    Response.json({
      session_id: "sess",
      attempt_id: "att",
      upstream: {
        url: `http://origin.test:${origins.port}/${JSON.parse(body).registry}`,
        headers: [],
      },
      ...(days > 0 ? { min_release_age_days: days } : {}),
    }),
  );
  const proxy = startCredentialProxy({
    authorizer: { url: authorizer.url, token: KEY },
    hostname: "127.0.0.1",
    port: 0,
    logger: createProxyLogger("error", () => {}),
    policy: {
      allow: [],
      allowPrivate: [{ host: "origin.test", port: origins.port }],
    },
    resolve: async () => ["127.0.0.1"],
    toolVersions: () => list,
  });
  stops.push(() => proxy.stop(), authorizer.stop, origins.stop);
  return {
    asked: () => origins.requests.map(({ path }) => path),
    get: (path: string) =>
      fetch(`http://127.0.0.1:${proxy.port}/packages/${path}`, {
        headers: { authorization: `Bearer ${KEY}` },
      }),
  };
}

describe("what a version is, asked before anything is downloaded", () => {
  test("its file and hash, or why it cannot be had", async () => {
    const { get, asked } = route();
    const answer = async (path: string) => (await get(path)).json();
    expect(await answer("tools-node/node/22.20.0/linux-x64")).toEqual({
      version: "22.20.0",
      ...file("node-v22.20.0-linux-x64.tar.gz"),
    });
    expect(await answer("tools-github/just/1.1.0/linux-x64")).toEqual({
      version: "1.1.0",
      ...file("just-1.1.0.tar.gz"),
    });
    // 1.2.0 still waits, and 1.0.0 has no file.
    expect(await answer("tools-github/just/1/linux-x64")).toEqual({
      version: "1.1.0",
      ...file("just-1.1.0.tar.gz"),
    });
    expect(await answer("tools-node/node/2/linux-x64")).toEqual({
      because: "no_such_version",
    });
    expect(await answer("tools-github/just/9.9.9/linux-x64")).toEqual({
      because: "no_such_version",
    });
    expect(await answer("tools-github/just/toString/linux-x64")).toEqual({
      because: "no_such_version",
    });
    expect(await answer("tools-github/just/1.0.0/linux-x64")).toEqual({
      because: "no_checksum",
    });
    const young = await answer("tools-github/just/1.2.0/linux-x64");
    expect(young).toEqual({ because: "too_new", from: expect.any(String) });
    const wait = Date.parse(young.from) - Date.now();
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60_000);
    expect(asked()).toEqual([]);
  });

  test("waits only as long as the installation has releases wait", async () => {
    const { get } = route(LIST, 0);
    const answer = await get("tools-github/just/1.2.0/linux-x64");
    expect(await answer.json()).toEqual({
      version: "1.2.0",
      ...file("just-1.2.0.tar.gz"),
    });
  });

  test("is no answer of the version while there is no list", async () => {
    const { get } = route(null);
    const answer = await get("tools-node/node/22.20.0/linux-x64");
    expect(await answer.json()).toEqual({ because: "failed" });
  });
});

describe("[보안] a tool's file", () => {
  test("is asked for where the list has it, whatever the request spells", async () => {
    const { get, asked } = route();
    for (const [path, body] of [
      [
        "tools-node/node/22.20.0/linux-x64/node-v22.20.0-linux-x64.tar.gz",
        "node",
      ],
      [
        "tools-github/python/3.13.9/linux-x64/cpython-3.13.9%2B20251014-x64.tar.gz",
        "python",
      ],
      [
        "tools-github/python/3.13.9/linux-x64/cpython-3.13.9+20251014-x64.tar.gz?to=elsewhere",
        "python",
      ],
      ["tools-github/just/1.1.0/linux-x64/just-1.1.0.tar.gz", "just"],
    ] as const) {
      expect(await (await get(path)).text()).toBe(body);
    }
    expect(asked()).toHaveLength(4);
  });

  test.each([
    [
      "a file the list does not hold",
      "tools-github/just/1.1.0/linux-x64/other",
    ],
    [
      "another version's file",
      "tools-github/just/1.1.0/linux-x64/just-1.2.0.tar.gz",
    ],
    [
      "a version that still waits",
      "tools-github/just/1.2.0/linux-x64/just-1.2.0.tar.gz",
    ],
    [
      "a version that is not listed",
      "tools-github/just/9.9.9/linux-x64/just-9.9.9.tar.gz",
    ],
    [
      "a platform with no file",
      "tools-github/just/1.1.0/linux-arm64/just-1.1.0.tar.gz",
    ],
    [
      "a tool by the other tools' route",
      "tools-node/just/1.1.0/linux-x64/just-1.1.0.tar.gz",
    ],
    [
      "a tool nobody listed",
      "tools-github/terraform/1.1.0/linux-x64/terraform.zip",
    ],
    [
      "a repository on GitHub",
      "tools-github/casey/just/releases/download/1.1.0/just-1.1.0.tar.gz",
    ],
    ["a repository's page", "tools-github/casey/just"],
    ["the origin itself", "tools-github/"],
  ])("is refused and nothing is asked for: %s", async (_, path) => {
    const { get, asked } = route();
    const answer = await get(path);
    expect(answer.status).toBe(403);
    await answer.body?.cancel();
    expect(asked()).toEqual([]);
  });

  test("comes from no origin but these", () => {
    expect(TOOL_ORIGINS).toEqual({
      "tools-node": "https://nodejs.org/dist",
      "tools-github": "https://github.com",
    });
  });
});

describe("the tool version list in use", () => {
  /** What is in use once the server answered each of `served`, in turn. */
  async function source(
    bundled: ToolVersionList,
    ...served: ToolVersionList[]
  ) {
    const folder = await mkdtemp(join(tmpdir(), "tool-versions-"));
    const path = join(folder, "list.gz");
    await Bun.write(path, packToolVersions(bundled));
    let asked = 0;
    const server = startFakeEgressAuthorizer(() => {
      const now = served[Math.min(asked, served.length - 1)];
      asked += 1;
      return new Response(now && packToolVersions(now));
    });
    const started = await startToolVersionSource({
      authorizerUrl: server.url,
      token: KEY,
      logger: createProxyLogger("error", () => {}),
      bundled: path,
      askMs: 5,
      unansweredMs: 5,
    });
    stops.push(started.stop, server.stop, () =>
      rm(folder, { recursive: true }),
    );
    while (asked < served.length + 2) await Bun.sleep(5);
    return started.current();
  }
  const later = (tools: ToolVersionList["tools"]): ToolVersionList => ({
    generated_at: new Date(Date.parse(LIST.generated_at) + 1000).toISOString(),
    tools,
  });
  const node = LIST.tools.node?.["22.20.0"];

  test("becomes the server's newer one", async () => {
    if (node === undefined) throw new Error("no node in the list");
    const next = later({
      ...LIST.tools,
      node: { "22.20.0": node, "24.0.0": { ...node, tag: "v24.0.0" } },
    });
    expect(await source(LIST, next)).toEqual(next);
  });

  test("[보안] stays when the server's gives a version it holds another hash", async () => {
    if (node === undefined) throw new Error("no node in the list");
    const changed = { ...node, files: { "linux-x64": file("another") } };
    const next = later({ ...LIST.tools, node: { "22.20.0": changed } });
    expect(await source(LIST, next)).toEqual(LIST);
  });

  test("[보안] holds a version on through lists that are without it, and takes no other in its place", async () => {
    if (node === undefined) throw new Error("no node in the list");
    const second = { ...node, tag: "v24.0.0" };
    const without = later({ node: { "24.0.0": second } });
    const held = { ...LIST.tools, node: { "22.20.0": node, "24.0.0": second } };
    const changed = { ...node, files: { "linux-x64": file("another") } };
    const back = {
      generated_at: new Date(
        Date.parse(without.generated_at) + 1000,
      ).toISOString(),
      tools: { node: { "22.20.0": changed, "26.0.0": second } },
    };
    expect(await source(LIST, without, back)).toEqual({
      generated_at: without.generated_at,
      tools: held,
    });
    // And is not stopped by what one of them was without.
    const on = { ...back, tools: { node: { "26.0.0": second } } };
    expect(await source(LIST, without, on)).toEqual({
      generated_at: on.generated_at,
      tools: { ...held, node: { ...held.node, "26.0.0": second } },
    });
  });

  test("[보안] stays when it and the server's are more than a list can hold", async () => {
    const first = { ...LIST, tools: { just: halfAListOfVersions(50) } };
    const second = later({ just: halfAListOfVersions(51) });
    const current = await source(first, second);
    expect(current?.generated_at).toBe(first.generated_at);
    expect(Object.keys(current?.tools.just ?? {})).toHaveLength(
      Object.keys(first.tools.just).length,
    );
  }, 60_000);
});
