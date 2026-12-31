import { expect, test } from "bun:test";
import { werftMcpParts } from "../api/routes/extensions/builtin/werft-mcp.ts";
import { werftMcpStores } from "./werft-mcp-stores.ts";

type Files = Parameters<typeof werftMcpStores>[5];

/** The names of the built-in server's tools about files, with these behind them. */
const fileTools = (files: unknown) =>
  werftMcpParts(
    { version: "test" },
    werftMcpStores(
      {
        access: { channelGuests: {}, guestPauses: {} },
        db: {},
        workspaceMcp: {},
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      files as Files,
    ),
  )
    .flatMap(({ tools }) => (tools ?? []).map(({ name }) => name))
    .filter((name) => name.includes("file"))
    .sort();

test("the built-in server has the tools for files an install that keeps them has", () => {
  expect(fileTools({ fileSender: {}, threadFiles: {} })).toEqual([
    "open_thread_file",
    "send_files",
    "thread_files",
  ]);
  expect(fileTools({})).toEqual([]);
});
