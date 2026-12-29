import { describe, expect, test } from "bun:test";
import type { WorkerEvent } from "@werft-ai/contracts";
import { withheldTextFor } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { keptByRules } from "./event-words.ts";

const staff = { name: "사번", regex: /staff-\d{4}/g };
const HIDDEN = "[가린 값: 사번]";

let sequence = 0;
const event = (name: WorkerEvent["event"], data: unknown) =>
  ({
    event: name,
    data,
    source_sequence: ++sequence,
    occurred_at: "2026-12-28T00:00:00.000Z",
  }) as WorkerEvent;

const said = (text: string, parent: string | null = null) =>
  event("assistant", {
    type: "assistant",
    parent_tool_use_id: parent,
    message: { content: [{ type: "text", text }] },
  });

const textsOf = (events: readonly WorkerEvent[]) =>
  events.map(
    ({ data }) =>
      (data as unknown as { message: { content: { text: string }[] } }).message
        .content[0]?.text,
  );

const kept = (
  events: WorkerEvent[],
  before: WorkerEvent[] = [],
  rules = companyRules(staff),
) => keptByRules(rules, events, before);

describe("the words of an event", () => {
  test("are masked, and what its readers go by is left", async () => {
    // A rule that matches the ids and the names of the stream as well.
    const wide = companyRules({ name: "사번", regex: /staff-\d{4}|Bash/g });
    const sent = event("assistant", {
      type: "assistant",
      parent_tool_use_id: "staff-1111",
      message: {
        id: "staff-1111",
        model: "staff-1111",
        content: [
          { type: "text", text: "담당자 staff-1234" },
          {
            type: "tool_use",
            id: "staff-1111",
            name: "Bash",
            input: { command: "담당 staff-1234", id: "담당 staff-1234" },
          },
        ],
      },
    });
    const [now] = await kept([sent], [], wide);
    expect(now?.data as unknown).toEqual({
      type: "assistant",
      parent_tool_use_id: "staff-1111",
      message: {
        id: "staff-1111",
        model: "staff-1111",
        content: [
          { type: "text", text: `담당자 ${HIDDEN}` },
          {
            type: "tool_use",
            id: "staff-1111",
            name: "Bash",
            input: { command: `담당 ${HIDDEN}`, id: `담당 ${HIDDEN}` },
          },
        ],
      },
    });
    expect(now?.sent_as).toEqual(sent.data);
  });

  test("are none in a picture's own bytes, which stay whole", async () => {
    const [now] = await kept([
      event("tool_result", {
        content: [
          {
            source: { type: "base64", data: "staff-1234", note: "staff-1234" },
          },
          { data: "담당 staff-1234" },
        ],
      }),
    ]);
    expect(now?.data as unknown).toEqual({
      content: [
        {
          source: {
            type: "base64",
            data: "staff-1234",
            note: HIDDEN,
          },
        },
        { data: `담당 ${HIDDEN}` },
      ],
    });
  });

  test("of a state are the fields made for people", async () => {
    const [now] = await kept([
      event("status", {
        state: "staff-1234",
        message: "담당 staff-1234",
        unknown_field: "staff-1234",
      }),
    ]);
    expect(now?.data as unknown).toEqual({
      state: "staff-1234",
      message: `담당 ${HIDDEN}`,
      unknown_field: "staff-1234",
    });
  });

  test("leave an event nothing was found in as it was sent", async () => {
    const sent = said("아무것도 없음");
    const [now] = await kept([sent]);
    expect(now).toBe(sent);
  });
});

describe("a value over the pieces of an answer", () => {
  test("is hidden in each piece it reaches", async () => {
    expect(
      textsOf(
        await kept(
          ["첫 줄\n", "담당 staff-", "12", "34 입니다", "\n끝 줄"].map((text) =>
            said(text),
          ),
        ),
      ),
    ).toEqual([
      "첫 줄\n",
      `담당 ${HIDDEN}`,
      HIDDEN,
      `${HIDDEN} 입니다`,
      "\n끝 줄",
    ]);
  });

  test("is hidden in what comes after a piece already stored", async () => {
    expect(
      textsOf(await kept([said("34 입니다")], [said("staff-12")])),
    ).toEqual([`${HIDDEN} 입니다`]);
  });

  test("leaves the texts of an event with two of them apart", async () => {
    const two = event("assistant", {
      message: {
        content: [
          { type: "text", text: "34 하나" },
          { type: "text", text: "둘" },
        ],
      },
    });
    const [, now] = await kept([said("담당 staff-12"), two]);
    expect(now).toBe(two);
  });

  test("is not looked for over two agents' answers", async () => {
    const texts = ["담당 staff-12", "34 입니다"];
    const [first = "", second = ""] = texts;
    expect(textsOf(await kept([said(first), said(second, "tool-1")]))).toEqual(
      texts,
    );
  });
});

test("the half lines beside what was left out of a text are left out as well", async () => {
  const [now] = await kept([
    said(
      "첫 줄\n담당 staff-12\n... [90 of 200 characters truncated] ...\n34 입니다\n끝 줄",
    ),
  ]);
  const [text] = textsOf(now ? [now] : []);
  expect(text).toBe(
    "첫 줄\n…\n... [90 of 200 characters truncated] ...\n…\n끝 줄",
  );
});

describe("an event that could not be checked", () => {
  const failing = {
    names: new Set<string>(),
    find: async (texts: readonly string[]) => {
      if (texts.some((text) => text.includes("무거운")))
        throw new Error("late");
      return texts.map(() => []);
    },
  };

  test("keeps none of its words, and the next is kept", async () => {
    const heavy = "무거운 글";
    const [first, second] = await keptByRules(
      failing,
      [
        event("tool_result", { tool_use_id: "call-1", content: heavy }),
        event("tool_result", { tool_use_id: "call-2", content: "다음 글" }),
      ],
      [],
    );
    expect(first?.data as unknown).toEqual({
      tool_use_id: "call-1",
      content: withheldTextFor(heavy),
    });
    expect(second?.data as unknown).toEqual({
      tool_use_id: "call-2",
      content: "다음 글",
    });
  });

  test("is every piece of an answer whose joined text could not be", async () => {
    const pieces = ["무거", "운 글"];
    expect(
      textsOf(
        await keptByRules(
          failing,
          pieces.map((text) => said(text)),
          [],
        ),
      ),
    ).toEqual(pieces.map(withheldTextFor));
  });
});
