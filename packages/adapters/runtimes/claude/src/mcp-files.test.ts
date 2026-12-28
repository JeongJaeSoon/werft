import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { sha256Hex } from "@werft-ai/system/mcp-confirm";
import {
  createFakeGoogleMcp,
  serveFakeMcp,
} from "@werft-ai/testkit/fakes/google-mcp";
import type { McpAsk } from "./mcp-ask.ts";
import {
  fillFileArguments,
  saveResultFiles,
  WORKSPACE_FILES_MAX_BYTES,
  withFileHints,
} from "./mcp-files.ts";
import { askThrough, remoteMcpRelay } from "./remote-mcp.ts";

const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

let root = "";
let workspaceRoot = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mcp-files-")));
  workspaceRoot = join(root, "workspace");
  mkdirSync(workspaceRoot);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const tool: Tool = {
  name: "create_file",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "The title." },
      base64Content: { type: "string" },
      parts: { type: "array", items: { $ref: "#/$defs/part" } },
    },
    $defs: {
      part: {
        anyOf: [
          { type: "null" },
          {
            type: "object",
            properties: {
              "a/b": { type: "string", contentEncoding: "base64" },
            },
          },
        ],
      },
    },
  },
  outputSchema: { type: "object" },
};

test("every place that takes base64 says how to send a file, and no other", () => {
  const hinted = JSON.parse(JSON.stringify(withFileHints(tool)));
  const { properties, $defs } = hinted.inputSchema;
  expect(properties.base64Content.description).toContain("workspace-file:");
  expect($defs.part.anyOf[1].properties["a/b"].description).toContain(
    "workspace-file:",
  );
  expect(properties.title).toEqual({
    type: "string",
    description: "The title.",
  });
  expect(hinted).not.toHaveProperty("outputSchema");
});

test("a file named where no content goes is refused, not sent as a name", async () => {
  await expect(
    fillFileArguments(
      tool,
      { title: "workspace-file:a.txt" },
      { workspaceRoot },
    ),
  ).rejects.toThrow("/title takes no file");
});

test("a call without a file is left as it is", async () => {
  const args = { title: "a", base64Content: "aGk=", parts: [{ n: 1 }, null] };
  expect(await fillFileArguments(tool, args, { workspaceRoot })).toEqual({
    args,
    contents: [],
  });
});

for (const [what, path, why] of [
  ["a path above the workspace", "../outside.txt", 'has a \\"..\\" segment'],
  ["an absolute path elsewhere", "/etc/hosts", "is absolute"],
  [
    "a path that leaves and comes back",
    "a/../../workspace/a.txt",
    'has a \\"..\\" segment',
  ],
  ["the repository's own state", ".git/config", "is not read for a call"],
  ["a file whose name holds secrets", ".env", "is not read for a call"],
] as const) {
  test(`${what} is refused`, async () => {
    writeFileSync(join(root, "outside.txt"), "outside");
    writeFileSync(join(workspaceRoot, "a.txt"), "inside");
    await expect(
      fillFileArguments(
        tool,
        { base64Content: `workspace-file:${path}` },
        { workspaceRoot },
      ),
    ).rejects.toThrow(why);
  });
}

test("a file the file tools ask about or refuse is not read for a call", async () => {
  const names = [
    ".envrc",
    ".env.ci",
    ".env-prod",
    ".env.production.save",
    "web.env.preview",
    ".ENVRC",
  ];
  const paths = names.flatMap((name) => [name, `app/${name}`, `${name}/a.txt`]);
  for (const path of [...paths, join(workspaceRoot, "app/.envrc")]) {
    const sent = await fillFileArguments(
      tool,
      { base64Content: `workspace-file:${path}` },
      { workspaceRoot },
    ).catch((error: Error) => error.message);
    expect([path, sent]).toEqual([
      path,
      expect.stringContaining("is not read for a call"),
    ]);
  }
});

test("text a server answers with stays, also where a plain word reads as base64", async () => {
  const result: CallToolResult = {
    content: [
      { type: "text", text: "word" },
      {
        type: "text",
        text: JSON.stringify({ mimeType: "text/plain", content: "word" }),
      },
      {
        type: "text",
        text: JSON.stringify({
          mimeType: "application/vnd.google-apps.document",
          content: "Hello123",
        }),
      },
      {
        type: "text",
        text: JSON.stringify({ mimeType: XLSX, content: "Invoice1" }),
      },
      {
        type: "text",
        text: JSON.stringify({
          files: [],
          nextPageToken: randomBytes(3_000).toString("base64url"),
          next_cursor: randomBytes(3_000).toString("base64"),
        }),
      },
      { type: "text", text: "0123456789abcdef".repeat(200) },
      { type: "image", data: "aGk=", mimeType: "image/png" },
    ],
  };
  expect(await saveResultFiles(result, "read", { workspaceRoot })).toEqual(
    result,
  );
  expect(readdirSync(workspaceRoot)).toEqual([]);
});

test("a file that cannot be saved is said to be lost, and its bytes stay out", async () => {
  const data = randomBytes(3_000).toString("base64");
  const saved = await saveResultFiles(
    { content: [{ type: "text", text: data }] },
    "download",
    { workspaceRoot: join(root, "gone") },
  );
  const text = JSON.stringify(saved.content);
  expect(text).toContain("could not be saved");
  expect(text).not.toContain(data.slice(0, 40));
});

// The walk that never follows a link addresses folders through procfs.
describe.skipIf(process.platform !== "linux")("files of the workspace", () => {
  test("a file goes out as its bytes, with the digest of what is sent at its place", async () => {
    const bytes = randomBytes(5_000);
    mkdirSync(join(workspaceRoot, "out"));
    writeFileSync(join(workspaceRoot, "out/b.xlsx"), bytes);
    const content = bytes.toString("base64");
    for (const named of [
      "out/b.xlsx",
      "./out/b.xlsx",
      join(workspaceRoot, "out/b.xlsx"),
    ]) {
      expect(
        await fillFileArguments(
          tool,
          {
            base64Content: `workspace-file:${named}`,
            parts: [{ "a/b": `workspace-file:${named}` }],
          },
          { workspaceRoot },
        ),
      ).toEqual({
        args: { base64Content: content, parts: [{ "a/b": content }] },
        contents: [
          { at: "/base64Content", sha256: sha256Hex(content) },
          { at: "/parts/0/a~1b", sha256: sha256Hex(content) },
        ],
      });
    }
  });

  test("a link is refused, as the file and as a folder on the way", async () => {
    writeFileSync(join(root, "outside.txt"), "outside");
    symlinkSync(join(root, "outside.txt"), join(workspaceRoot, "link.txt"));
    symlinkSync(root, join(workspaceRoot, "up"));
    for (const path of ["link.txt", "up/outside.txt"]) {
      await expect(
        fillFileArguments(
          tool,
          { base64Content: `workspace-file:${path}` },
          { workspaceRoot },
        ),
      ).rejects.toThrow("mcp_file_not_sent");
    }
  });

  test("the files of one call are held to their size together", async () => {
    writeFileSync(
      join(workspaceRoot, "half"),
      Buffer.alloc(WORKSPACE_FILES_MAX_BYTES / 2 + 1),
    );
    const half = "workspace-file:half";
    await fillFileArguments(tool, { base64Content: half }, { workspaceRoot });
    await expect(
      fillFileArguments(
        tool,
        { base64Content: half, parts: [{ "a/b": half }] },
        { workspaceRoot },
      ),
    ).rejects.toThrow("mcp_file_not_sent");
  });

  test("an answer's file is saved once under a name that stays in downloads, beside one already there", async () => {
    mkdirSync(join(workspaceRoot, "downloads"));
    writeFileSync(join(workspaceRoot, "downloads/b.xlsx"), "mine");
    const bytes = randomBytes(300);
    const file = {
      title: "../b.xlsx",
      mimeType: XLSX,
      content: bytes.toString("base64"),
    };
    const saved = await saveResultFiles(
      {
        content: [{ type: "text", text: JSON.stringify(file) }],
        structuredContent: file,
      },
      "download",
      { workspaceRoot },
    );
    expect(readdirSync(workspaceRoot)).toEqual(["downloads"]);
    const [name] = readdirSync(join(workspaceRoot, "downloads")).filter(
      (one) => one !== "b.xlsx",
    );
    expect(name).toMatch(/b( \(2\))?\.xlsx$/);
    expect(
      readFileSync(join(workspaceRoot, "downloads", String(name))),
    ).toEqual(bytes);
    expect(readFileSync(join(workspaceRoot, "downloads/b.xlsx"), "utf8")).toBe(
      "mine",
    );
    expect(JSON.stringify(saved)).toContain(`downloads/${name}`);
    expect(JSON.stringify(saved)).not.toContain(file.content);
  });

  test.each([
    ["with a line feed", 76, "\n"],
    ["with a carriage return too", 76, "\r\n"],
    ["in shorter lines", 64, "\n"],
  ])("content broken into lines %s is saved whole", async (_name, at, end) => {
    const bytes = randomBytes(5_000);
    const lines = bytes.toString("base64").match(RegExp(`.{1,${at}}`, "g"));
    const content = (lines ?? []).join(end);
    for (const text of [
      JSON.stringify({ title: "b.pdf", mimeType: "application/pdf", content }),
      `${content}${end}`,
    ]) {
      rmSync(join(workspaceRoot, "downloads"), {
        recursive: true,
        force: true,
      });
      const saved = await saveResultFiles(
        { content: [{ type: "text", text }] },
        "download",
        { workspaceRoot },
      );
      const [name] = readdirSync(join(workspaceRoot, "downloads"));
      expect(
        readFileSync(join(workspaceRoot, "downloads", String(name))),
      ).toEqual(bytes);
      expect(JSON.stringify(saved).length).toBeLessThan(500);
    }
  });

  test("a long name is cut between letters, not inside one", async () => {
    await saveResultFiles(
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              title: `${"a".repeat(79)}😀.pdf`,
              mimeType: "application/pdf",
              content: randomBytes(90).toString("base64"),
            }),
          },
        ],
      },
      "download",
      { workspaceRoot },
    );
    expect(readdirSync(join(workspaceRoot, "downloads"))).toEqual([
      `${"a".repeat(79)}.pdf`,
    ]);
  });

  test("nothing is saved through a downloads folder that is a link", async () => {
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(workspaceRoot, "downloads"));
    const saved = await saveResultFiles(
      {
        content: [
          {
            type: "resource",
            resource: {
              uri: "file:///a.pdf",
              mimeType: "application/pdf",
              blob: randomBytes(30).toString("base64"),
            },
          },
        ],
      },
      "download",
      { workspaceRoot },
    );
    expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
    expect(JSON.stringify(saved.content)).toContain("could not be saved");
  });

  test("a spreadsheet goes up and comes back byte for byte, and the model sees neither", async () => {
    const google = createFakeGoogleMcp({ accepts: () => true });
    const server = serveFakeMcp((request) => google.handle("drive", request));
    try {
      const relay = remoteMcpRelay({
        name: "drive",
        url: `${server.url}/mcp`,
        token: randomUUID(),
        tools: ["create_file", "download_file_content"].map(
          (name) => `mcp__drive__${name}`,
        ),
        files: { workspaceRoot },
      });
      const asks: McpAsk[] = [];
      askThrough(
        { drive: relay },
        {
          ask: async (ask) => {
            asks.push(ask);
            return { choice: "ALLOW_ONCE" };
          },
        },
      );
      const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
      await relay.instance.connect(relaySide);
      const engine = new Client({ name: "engine", version: "1" });
      await engine.connect(engineSide);
      await engine.listTools();
      const bytes = randomBytes(40_000);
      writeFileSync(join(workspaceRoot, "b.xlsx"), bytes);
      const input = {
        title: "b.xlsx",
        contentMimeType: XLSX,
        base64Content: "workspace-file:b.xlsx",
      };
      await engine.callTool({
        name: "create_file",
        arguments: input,
        _meta: { "claudecode/toolUseId": "toolu_1" },
      });
      const [stored] = [...google.files.values()];
      expect(Buffer.from(stored?.bytes ?? [])).toEqual(bytes);
      // A person is shown the path; the digest holds the bytes they agree to.
      expect(asks[0]?.input).toEqual(input);
      expect(asks[0]?.confirm.contents).toEqual([
        {
          at: "/base64Content",
          sha256: sha256Hex(bytes.toString("base64")),
        },
      ]);

      const result = await engine.callTool({
        name: "download_file_content",
        arguments: { fileId: stored?.id },
      });
      expect(readFileSync(join(workspaceRoot, "downloads/b.xlsx"))).toEqual(
        bytes,
      );
      expect(JSON.stringify(result).length).toBeLessThan(2_000);
    } finally {
      await server.stop();
    }
  });
});
