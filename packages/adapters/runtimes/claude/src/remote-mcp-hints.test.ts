import { describe, expect, test } from "bun:test";
import { ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { MCP_TOOL_HINTS, unlistableToolHint } from "@werft-ai/contracts";

// The relay reads a server's tools with the SDK's client; the console says a
// server is unreadable by contracts' rule. The two must agree.
const VALUES: readonly unknown[] = [
  true,
  false,
  undefined,
  "true",
  1,
  0,
  null,
  [],
  {},
];

const sdkReads = (annotations: Record<string, unknown>) =>
  ListToolsResultSchema.safeParse({
    tools: [{ name: "t", inputSchema: { type: "object" }, annotations }],
  }).success;

describe("annotations the relay's SDK refuses", () => {
  test("contracts' rule and the SDK agree on what annotations may be", () => {
    const table = [true, false, null, "x", 1, [], {}, undefined].map(
      (annotations) => [
        JSON.stringify(annotations) ?? "absent",
        ListToolsResultSchema.safeParse({
          tools: [
            {
              name: "t",
              inputSchema: { type: "object" },
              ...(annotations === undefined ? {} : { annotations }),
            },
          ],
        }).success,
        unlistableToolHint({ name: "t", annotations }) === null,
      ],
    );
    for (const [, sdk, contracts] of table) expect(contracts).toBe(sdk);
    expect(table.map(([value, sdk]) => [value, sdk])).toEqual([
      ["true", false],
      ["false", false],
      ["null", false],
      ['"x"', false],
      ["1", false],
      ["[]", false],
      ["{}", true],
      ["absent", true],
    ]);
  });
});

describe("a tool hint the relay's SDK refuses", () => {
  test("contracts' rule and the SDK agree on every hint and value", () => {
    const table = MCP_TOOL_HINTS.flatMap((hint) =>
      VALUES.map((value) => {
        const annotations = value === undefined ? {} : { [hint]: value };
        return [
          hint,
          JSON.stringify(value) ?? "absent",
          sdkReads(annotations),
          unlistableToolHint({ name: "t", annotations }) === null,
        ];
      }),
    );
    for (const [, , sdk, contracts] of table) expect(contracts).toBe(sdk);
    expect(
      table
        .filter(([hint]) => hint === "readOnlyHint")
        .map(([, value, sdk]) => [value, sdk]),
    ).toEqual([
      ["true", true],
      ["false", true],
      ["absent", true],
      ['"true"', false],
      ["1", false],
      ["0", false],
      ["null", false],
      ["[]", false],
      ["{}", false],
    ]);
  });
});
