import { expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import type {
  WebPageRead,
  WebPageReader,
} from "../../ports/web-page-reader.ts";
import type { WerftMcpCall } from "../part.ts";
import { webReadPart } from "./web-read.ts";

const ADDRESS = "https://page.example/a?id=1";
const CALLER = { sessionId: "s", attemptId: "a" };

/** The tools over a reader that answers so, and what it was asked. */
function tools(page: WebPageRead) {
  const asked: Parameters<WebPageReader["read"]>[] = [];
  const part = webReadPart({
    readsFor: async (sessionId) => sessionId === CALLER.sessionId,
    read: async (...input) => {
      asked.push(input);
      return page;
    },
  });
  const named = (name: string) => {
    const tool = part.tools?.find((one) => one.name === name);
    if (tool === undefined) throw new Error("no such tool");
    return tool;
  };
  return {
    asked,
    named,
    call: async (name: string) =>
      JSON.stringify(
        await named(name).call({ address: ADDRESS }, CALLER as WerftMcpCall),
      ),
  };
}

test("[보안] one tool reads as it is, and the other asks a person and says what they were shown", async () => {
  const { asked, named, call } = tools({ outcome: "asks", address: ADDRESS });
  const confirmed = "read_web_page_confirmed";
  expect(await named(confirmed).asksPerson?.(CALLER as WerftMcpCall)).toBe(
    true,
  );
  expect(named("read_web_page").asksPerson).toBeUndefined();
  for (const name of ["read_web_page", confirmed]) {
    const other = { ...CALLER, sessionId: "other" } as WerftMcpCall;
    expect(await named(name).availableTo?.(other)).toBe(false);
    expect(await named(name).availableTo?.(CALLER as WerftMcpCall)).toBe(true);
    await call(name);
  }
  const tool = `mcp__werft__${confirmed}`;
  expect(asked).toEqual([
    [CALLER, ADDRESS],
    [
      CALLER,
      ADDRESS,
      { tool, inputHash: approvalInputHash(tool, { address: ADDRESS }) },
    ],
  ]);
});

test("the person is told why a page was not read, and how it is", async () => {
  const said = (page: WebPageRead) => tools(page).call("read_web_page");
  const write = "write the address in the conversation";
  expect(await said({ outcome: "refused", why: "not_met" })).toContain(write);
  expect(await said({ outcome: "refused", why: "not_allowed" })).toContain(
    write,
  );
  const asks = await said({ outcome: "asks", address: ADDRESS });
  expect(asks).toContain("read_web_page_confirmed");
  expect(asks).toContain(ADDRESS);
  expect(asks).toContain("In a scheduled run nobody is asked");
});
