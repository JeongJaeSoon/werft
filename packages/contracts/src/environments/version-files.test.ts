import { describe, expect, test } from "bun:test";
import { choose, FILES_IN_ORDER } from "./choose-tools.ts";
import { type Asked, type Unread, VERSION_FILES } from "./version-files.ts";

const read = (name: string, text: string, lock?: string) => {
  const file = VERSION_FILES.find((one) => one.name === name);
  if (file === undefined) throw new Error(`no ${name}`);
  return file.read(text, lock);
};

test.each<[string, string, readonly (Asked | Unread)[]]>([
  [
    ".werft/config.yaml",
    'version: 1\ntools:\n  node: "22"\n  actionlint: 1.7\n',
    [
      { tool: "node", version: "22" },
      { tool: "actionlint", because: "not_a_version" },
    ],
  ],
  [
    "mise.toml",
    '[tools]\nnodejs = "24"\npython = ["3.13", "3.12"]\njust = { version = "1.60.0", os = ["linux"] }\n"core:bun" = "1.5"\n',
    [
      { tool: "node", version: "24" },
      { tool: "python", version: "3.13" },
      { tool: "python", because: "second_version" },
      { tool: "just", version: "1.60.0" },
      { tool: "bun", version: "1.5" },
    ],
  ],
  [".mise.toml", '[tools]\nuv = "0.14"\n', [{ tool: "uv", version: "0.14" }]],
  ["mise.toml", '[env]\nX = "1"\n', []],
  ["mise.toml", "[tools", [{ tool: "mise.toml", because: "unreadable" }]],
  [
    ".tool-versions",
    "# ours\nnodejs 22.20.0\npython 3.12.1 3.11.0 # both\n\n",
    [
      { tool: "node", version: "22.20.0" },
      { tool: "python", version: "3.12.1" },
      { tool: "python", because: "second_version" },
    ],
  ],
  [".nvmrc", "v22.20.0\n", [{ tool: "node", version: "22.20.0" }]],
  [".nvmrc", "\n", []],
  [".node-version", "22\n", [{ tool: "node", version: "22" }]],
  [
    ".python-version",
    "cpython-3.13.1\n3.12\n",
    [
      { tool: "python", version: "3.13.1" },
      { tool: "python", because: "second_version" },
    ],
  ],
  [".ruby-version", "ruby-3.4.7\n", [{ tool: "ruby", version: "3.4.7" }]],
  [".bun-version", "bun-v1.5.0\n", [{ tool: "bun", version: "1.5.0" }]],
  [".deno-version", "2.9\n", [{ tool: "deno", version: "2.9" }]],
  [".dvmrc", "2.9.10\n", [{ tool: "deno", version: "2.9.10" }]],
  [
    "package.json",
    '{"packageManager":"pnpm@10.34.11+sha512.abc"}',
    [{ tool: "pnpm", version: "10.34.11" }],
  ],
  [
    "package.json",
    '{"packageManager":"https://example.test/pnpm.tgz"}',
    [{ tool: "packageManager", because: "not_a_version" }],
  ],
  ["package.json", '{"engines":{"node":">=22"}}', []],
  ["package.json", "not json", []],
])("%s is read as it is written: %j", (name, text, asked) => {
  expect(read(name, text)).toEqual(asked);
});

test("a mise.lock says which release of a shorter version", () => {
  const lock =
    '[[tools.node]]\nversion = "22.9.0"\nbackend = "core:node"\n\n[[tools.python]]\nversion = "3.12.0"\nbackend = "core:python"\n';
  expect(
    read("mise.toml", '[tools]\nnode = "22"\npython = "3.13"\n', lock),
  ).toEqual([
    { tool: "node", version: "22.9.0" },
    { tool: "python", version: "3.13" },
  ]);
});

test("[보안] no command a file holds is run to read its version", async () => {
  const ran = `${process.env.TMPDIR ?? "/tmp"}/ran-${crypto.randomUUID()}`;
  const touch = `touch ${ran}`;
  const hostile: Record<string, string> = {
    ".werft/config.yaml": `tools:\n  node: "{{ exec(command='${touch}') }}"\n`,
    "mise.toml": `[env]\nX = "{{ exec(command='${touch}') }}"\n[hooks]\nenter = "${touch}"\n[tasks.build]\nrun = "${touch}"\n[tools]\nnode = { version = "{{ exec(command='${touch}') }}", postinstall = "${touch}" }\n`,
    ".mise.toml": `[tools]\nnode = "{% set x = exec(command='${touch}') %}"\n`,
    "package.json": `{"packageManager":"pnpm@$(${touch})","scripts":{"preinstall":"${touch}"}}`,
  };
  for (const { name, read: parse } of VERSION_FILES) {
    const text = hostile[name] ?? `$(${touch})\n\`${touch}\`\nnode $(${touch})`;
    const { wanted } = choose([{ file: name, asked: parse(text) }]);
    expect(wanted).toEqual([]);
  }
  expect(await Bun.file(ran).exists()).toBe(false);
  for (const name of [".werft/config.yaml", "mise.toml", ".mise.toml"]) {
    expect(read(name, hostile[name] ?? "")).toEqual([
      { tool: "node", because: "runs_code" },
    ]);
  }
});

describe("which file's version counts", () => {
  const said: Record<string, readonly Asked[]> = Object.fromEntries(
    FILES_IN_ORDER.map((name, index) => [
      name,
      [{ tool: "node", version: `${index + 1}.0.0` }],
    ]),
  );
  test.each(FILES_IN_ORDER.map((name, index) => [name, index] as const))(
    "%s, over every file after it",
    (name, index) => {
      // Given last first: the order is not the reader's.
      const files = FILES_IN_ORDER.slice(index)
        .reverse()
        .map((file) => ({ file, asked: said[file] ?? [] }));
      expect(choose(files).wanted).toMatchObject([
        { tool: "node", version: `${index + 1}.0.0`, file: name },
      ]);
    },
  );

  test("there is a place in the order for every file that is read", () => {
    expect(VERSION_FILES.map(({ name }) => name).sort()).toEqual(
      [...FILES_IN_ORDER].sort(),
    );
  });
});

test("[보안] only a listed tool and a plain version go on", () => {
  const asked = [
    { tool: "terraform", version: "1.9.0" },
    { tool: "toString", version: "1.0.0" },
    { tool: "node", version: "22; touch x" },
    { tool: "python", version: "../3.13" },
    { tool: "deno", version: "latest" },
    { tool: "bun", version: ">=1.5" },
    { tool: "uv", version: "0.14.0\nx" },
    { tool: "ruby", version: "3.4.7" },
  ];
  const { wanted, skipped } = choose([{ file: "mise.toml", asked }]);
  expect(wanted.map(({ tool }) => tool)).toEqual(["ruby"]);
  expect(
    skipped.map((one) => [one.tool, one.kind === "skipped" && one.because]),
  ).toEqual([
    ["terraform", "not_listed"],
    ["toString", "not_listed"],
    ["node", "not_a_version"],
    ["python", "not_a_version"],
    ["deno", "not_a_version"],
    ["bun", "not_a_version"],
    ["uv", "not_a_version"],
  ]);
});

test("a file that names no version leaves the tool to the next one", () => {
  const { wanted, skipped } = choose([
    { file: ".nvmrc", asked: [{ tool: "node", version: "lts/*" }] },
    { file: "mise.toml", asked: [{ tool: "node", because: "runs_code" }] },
    { file: ".node-version", asked: [{ tool: "node", version: "22" }] },
  ]);
  expect(wanted).toMatchObject([{ version: "22", file: ".node-version" }]);
  expect(skipped).toEqual([]);
});
