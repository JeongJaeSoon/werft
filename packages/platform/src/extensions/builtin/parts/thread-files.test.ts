import { expect, test } from "bun:test";
import type {
  SessionThread,
  ThreadFileReader,
} from "../../../surface/ports/thread-files.ts";
import { threadFilesPart } from "./thread-files.ts";

const CALL = { sessionId: "session-1", attemptId: "att-1", requestId: "req-1" };

function world(
  read: Awaited<ReturnType<ThreadFileReader["read"]>>,
  has: readonly string[] = [],
  reachable = true,
) {
  const tools =
    threadFilesPart({
      store: {
        threadOf: async () => (reachable ? ({} as SessionThread) : null),
      },
      reader: { read: async () => read },
      has: async (_session, id) => has.includes(id),
    }).tools ?? [];
  const run = async (name: string, args: object) => {
    const answer = await tools
      .find((tool) => tool.name === name)
      ?.call(args, CALL);
    return { text: answer?.content[0]?.text ?? "", refused: answer?.isError };
  };
  return { tools, run };
}

test("the thread's files come with who posted them, the closed ones as a count", async () => {
  const { run } = world({
    files: [
      {
        id: "F1",
        name: "매출.xlsx",
        post: { ts: "1792800000.000100", slackUserId: "U1" },
      },
    ],
    closed: 2,
    more: false,
  });
  expect(JSON.parse((await run("thread_files", {})).text)).toEqual({
    files: [
      {
        id: "F1",
        name: "매출.xlsx",
        posted_by: "<@U1>",
        posted_at: "2026-10-24T00:00:00.000Z",
      },
    ],
    closed: 2,
    why_closed: expect.any(String),
  });
});

test("a thread not read is no thread without files", async () => {
  expect(await world(null).run("thread_files", {})).toMatchObject({
    refused: true,
  });
});

test("a file is opened when the session has it by then, and refused otherwise", async () => {
  const { run } = world(null, ["F1"]);
  const opened = await run("open_thread_file", { id: "F1" });
  expect(opened.text).toContain("$HOME/attachments/F1/");
  expect(opened.refused).toBeUndefined();
  expect(await run("open_thread_file", { id: "F2" })).toMatchObject({
    refused: true,
  });
});

test("neither tool is there for a session with no thread to read files of", async () => {
  const there = (reachable: boolean) =>
    Promise.all(
      world(null, [], reachable).tools.map((tool) => tool.availableTo?.(CALL)),
    );
  expect(await there(true)).toEqual([true, true]);
  expect(await there(false)).toEqual([false, false]);
});
