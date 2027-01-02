import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import {
  ENGINE_REQUEST_FAILED,
  type HandoffMessageView,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_REQUEST_DENIED_REASON,
  type TurnSummary,
} from "@werft-ai/contracts";
import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import { withQueryScope } from "@werft-ai/core";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { SessionEventFrame } from "../sessions.ts";
import { withRestarts } from "./session-chat-lines.ts";
import { cutTurnWords } from "./session-steps.ts";
import type { SessionWatching } from "./session-watching.ts";

const { render, act } = await setupDom();
// After setupDom: session-chat loads @werft-ai/ui, whose Radix decides at
// import time whether a DOM exists, for every later file in the run too.
const { chatItems, destinationOf, SessionChat } = await import(
  "./session-chat.tsx"
);
const { WerftProvider } = await import("../provider.tsx");
const { CHAT_INDENT } = await import("@werft-ai/ui");

const CLIENT = withQueryScope({} as ApiClient, {
  actor: "someone",
  workspace: "somewhere",
});
const DELETED_AT = "2026-11-23T02:00:00.000Z";

const turn = (
  turn_id: string,
  message: string,
  source_deleted_at: string | null,
): TurnSummary => ({
  turn_id,
  session_id: "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  status: "completed",
  message,
  channel: "slack",
  created_by: null,
  requester: null,
  routine: null,
  slack_permalink: null,
  slack_channel: null,
  source_deleted_at,
  terminal_reason: null,
  error_code: null,
  prepended_turn_id: null,
  checkpoint_revision: null,
  context: null,
  timing: null,
  created_at: `2026-11-23T01:0${turn_id}:00.000Z`,
  started_at: null,
  ended_at: null,
});

const frame = (
  id: string,
  turnId: string,
  minute: string,
  payload: SessionEventFrame["payload"],
): SessionEventFrame => ({
  id,
  turnId,
  attemptId: null,
  occurredAt: `2026-11-23T01:0${minute}:00.000Z`,
  payload,
});

// As streamed before the delete: the text is in the frames themselves.
const EVENTS: SessionEventFrame[] = [
  frame("1", "1", "1", {
    event: "assistant",
    data: { type: "assistant", text: "Secret answer" },
  }),
  frame("2", "1", "1", {
    event: "tool_use",
    data: {
      type: "assistant",
      tool_call: { id: "tu-1", name: "Read", input: { path: "secret" } },
    },
  }),
  frame("3", "1", "1", {
    event: "tool_result",
    data: {
      tool_result: {
        tool_call_id: "tu-1",
        is_error: false,
        text: "Secret file",
      },
    },
  }),
  frame("4", "2", "2", {
    event: "assistant",
    data: { type: "assistant", text: "Second answer" },
  }),
];

describe("a long answer the record keeps in parts", () => {
  const answer = `# 답\n\n${"아주 긴 답 ".repeat(10_000)}\n\n끝`;
  const part = (id: number, text: string): SessionEventFrame =>
    frame(`${id}`, "1", "1", {
      event: "assistant",
      data: {
        type: "assistant",
        text,
        ...(id === 1 ? {} : { continues: true as const }),
      },
    });
  // Parted beside a space, which a part shown alone would lose.
  const parts = [
    part(1, answer.slice(0, 20_001)),
    part(2, answer.slice(20_001, 40_002)),
    part(3, answer.slice(40_002)),
  ];
  const replies = (frames: SessionEventFrame[]) =>
    chatItems(frames, undefined, ({ key }) => key).flatMap((item) =>
      item.kind === "reply" ? [item.text] : [],
    );

  test("is one reply with every letter of it, a part sent twice or a line of the server's between them too", () => {
    expect(answer.length).toBeGreaterThan(60_000);
    expect(replies(parts)).toEqual([answer]);
    const [first, second, third] = parts as [
      SessionEventFrame,
      SessionEventFrame,
      SessionEventFrame,
    ];
    const status = frame("s", "1", "1", {
      event: "status",
      data: { phase: "running" },
    } as SessionEventFrame["payload"]);
    expect(replies([first, second, second, status, third])).toEqual([answer]);
  });

  test("grows as its parts come, and shows a part whose start is gone as it is", () => {
    expect(replies(parts.slice(0, 2))).toEqual([
      answer.slice(0, 40_002).trim(),
    ]);
    expect(replies(parts.slice(2))).toEqual([answer.slice(40_002).trim()]);
    // An answer of another turn is no start of it.
    const other = frame("0", "0", "1", {
      event: "assistant",
      data: { type: "assistant", text: "Before" },
    });
    expect(replies([other, ...parts.slice(2)])).toEqual([
      "Before",
      answer.slice(40_002).trim(),
    ]);
  });
});

const shape = (items: ReturnType<typeof chatItems>) =>
  items.map((item) =>
    item.kind === "user"
      ? ["user", item.turn.message, item.turn.source_deleted_at]
      : item.kind === "reply"
        ? ["reply", item.text, item.withheld ?? false]
        : item.kind === "notice"
          ? ["notice", item.text]
          : item.kind === "reminder"
            ? ["reminder", item.state, item.due, item.live ?? false]
            : item.kind === "reminded"
              ? ["reminded", item.text]
              : item.kind === "settled"
                ? ["settled", item.settled.outcome]
                : item.kind !== "tool"
                  ? [item.kind]
                  : [
                      "tool",
                      item.name,
                      item.input,
                      item.result,
                      item.withheld ?? false,
                    ],
  );

describe("a refused destination's address", () => {
  test("brackets an IPv6 host, so its port does not read as part of it", () => {
    expect(
      [
        { host: "2001:db8::1", port: 443 },
        { host: "fe80::1%en0", port: 8443 },
        { host: "203.0.113.7", port: 80 },
        { host: "api.example.com", port: 443 },
      ].map(destinationOf),
    ).toEqual([
      "[2001:db8::1]:443",
      "[fe80::1%en0]:8443",
      "203.0.113.7:80",
      "api.example.com:443",
    ]);
  });
});

describe("chatItems with lines no event carries", () => {
  test("a refused destination goes in at the time it was refused", () => {
    expect(
      shape(
        chatItems(
          EVENTS,
          [turn("1", "Ask", null), turn("2", "Follow-up", null)],
          () => "",
          [
            {
              kind: "notice",
              id: "denial:1:api.example.com:443",
              at: "2026-11-23T01:01:30.000Z",
              text: "Blocked destination: api.example.com:443 (not on the allow list)",
            },
          ],
        ),
      ),
    ).toEqual([
      ["user", "Ask", null],
      ["reply", "Secret answer", false],
      [
        "tool",
        "Read",
        { path: "secret" },
        { text: "Secret file", error: false },
        false,
      ],
      [
        "notice",
        "Blocked destination: api.example.com:443 (not on the allow list)",
      ],
      ["user", "Follow-up", null],
      ["reply", "Second answer", false],
    ]);
  });
});

test("a decided request stands where it was decided", () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={CLIENT} locale="en" renderLink={() => null}>
        <SessionChat
          state="open"
          events={EVENTS}
          turns={[turn("1", "Ask", null), turn("2", "Follow-up", null)]}
          settled={[
            {
              request: {
                request_id: "req_1",
                turn_id: "1",
                attempt_id: "att_1",
                kind: "permission",
                tool: "Bash",
                input: { command: "ls" },
                created_at: "2026-11-23T01:01:10.000Z",
                expires_at: "2026-11-23T02:01:10.000Z",
              },
              outcome: "denied",
              decided_at: "2026-11-23T01:01:30.000Z",
              decided_by: null,
            },
          ]}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const text = view.container.textContent ?? "";
  const at = ["Secret answer", "Denied", "Follow-up"].map((words) =>
    text.indexOf(words),
  );
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});

test("a session started over is one line between the request left behind and the next", () => {
  const status = {
    admission_state: "active",
    phase: "queued",
    context_reset_turn_id: "1",
  };
  const events = (data: Record<string, unknown>) => [
    {
      ...frame("1", "1", "1", {
        event: "status",
        data,
      } as SessionEventFrame["payload"]),
      turnId: null,
      occurredAt: "2026-11-23T01:01:30.000Z",
    },
  ];
  const said = (data: Record<string, unknown>) =>
    shape(
      chatItems(
        events(data),
        [turn("1", "Ask", null), turn("2", "Ask again", null)],
        ({ key }) => key,
      ),
    );
  const asks = [
    ["user", "Ask", null],
    ["user", "Ask again", null],
  ];
  expect(said({ ...status, stopped_before_answer: true })).toEqual([
    asks[0],
    ["notice", "session.event.startedOver"],
    asks[1],
  ] as ReturnType<typeof said>);
  expect(said(status)).toEqual(asks as ReturnType<typeof said>);
});

describe("chatItems for a turn whose Slack message was deleted", () => {
  const format = () => "";

  test("with no deleted message every line reads as streamed", () => {
    expect(
      shape(
        chatItems(
          EVENTS,
          [turn("1", "Secret ask", null), turn("2", "Follow-up", null)],
          format,
        ),
      ),
    ).toEqual([
      ["user", "Secret ask", null],
      ["reply", "Secret answer", false],
      [
        "tool",
        "Read",
        { path: "secret" },
        { text: "Secret file", error: false },
        false,
      ],
      ["user", "Follow-up", null],
      ["reply", "Second answer", false],
    ]);
  });

  test("the withheld turn shows placeholders, even for text it streamed before; the next turn reads as streamed", () => {
    expect(
      shape(
        chatItems(
          EVENTS,
          [turn("1", "", DELETED_AT), turn("2", "Follow-up", null)],
          format,
        ),
      ),
    ).toEqual([
      ["user", "", DELETED_AT],
      ["reply", "", true],
      ["tool", "Read", {}, { text: "", error: false }, true],
      ["user", "Follow-up", null],
      ["reply", "Second answer", false],
    ]);
  });
  test("frames marked withheld show placeholders without the turns read, an error too", () => {
    const marked = [
      ...EVENTS.slice(0, 3),
      frame("5", "1", "1", {
        event: "error",
        data: { message: "Withheld: this turn's Slack message was deleted" },
      }),
    ].map((item) => ({ ...item, sourceDeletedAt: DELETED_AT }));
    expect(shape(chatItems(marked, undefined, format))).toEqual([
      ["reply", "", true],
      ["tool", "Read", {}, { text: "", error: false }, true],
      ["reply", "", true],
    ]);
  });

  test.each([
    ["later_request", "files"],
    ["source_emptied", "emptied"],
  ])(
    "[보안] a turn whose files are withheld as %s keeps what was said, and its tools say why their words are not shown",
    (filesWithheld, why) => {
      const marked = [
        EVENTS[0]!,
        {
          ...frame("2", "1", "1", {
            event: "tool_use",
            data: {
              type: "assistant",
              tool_call: { id: "tu-1", name: "Read", input: {} },
            },
          }),
          filesWithheld,
        },
      ];
      expect(shape(chatItems(marked, undefined, format))).toEqual([
        ["reply", "Secret answer", false],
        ["tool", "Read", {}, null, why as "files"],
      ]);
    },
  );

  test("a frame marked withheld hides the instruction of turns read before the delete", () => {
    const later = {
      ...frame("5", "1", "2", {
        event: "tool_result",
        data: {
          tool_result: { tool_call_id: "tu-1", is_error: false, text: "" },
        },
      }),
      sourceDeletedAt: DELETED_AT,
    };
    expect(
      shape(
        chatItems(
          [later],
          [turn("1", "Secret ask", null), turn("2", "Follow-up", null)],
          format,
        ),
      ),
    ).toEqual([
      ["user", "", DELETED_AT],
      ["user", "Follow-up", null],
    ]);
  });

  test("one frame marked withheld hides the frames of its turn streamed before it", () => {
    const later = {
      ...frame("5", "1", "2", {
        event: "tool_result",
        data: {
          tool_result: { tool_call_id: "tu-1", is_error: false, text: "" },
        },
      }),
      sourceDeletedAt: DELETED_AT,
    };
    expect(
      shape(
        chatItems(
          [...EVENTS.slice(0, 2), later, EVENTS[3]!],
          undefined,
          format,
        ),
      ),
    ).toEqual([
      ["reply", "", true],
      ["tool", "Read", {}, { text: "", error: false }, true],
      ["reply", "Second answer", false],
    ]);
  });
});

describe("chatItems for a turn its worker's lost lease cut off", () => {
  test("says so where the turn ended, naming the turn, for that turn alone", () => {
    const lost: TurnSummary = {
      ...turn("1", "Run the ten steps", null),
      status: "failed",
      terminal_reason: "worker_ownership_lost",
      ended_at: "2026-11-23T01:01:30.000Z",
    };
    const other: TurnSummary = {
      ...turn("2", "Follow-up", null),
      status: "failed",
      terminal_reason: "runtime_error",
      ended_at: "2026-11-23T01:06:00.000Z",
    };
    const items = chatItems([EVENTS[0]!], [lost, other], () => "");
    expect(shape(items)).toEqual([
      ["user", "Run the ten steps", null],
      ["reply", "Secret answer", false],
      ["cut"],
      ["user", "Follow-up", null],
    ]);
    expect(items[2]).toMatchObject({ turn: { turn_id: "1" } });
  });

  test.each([
    ["agent_deleted", "failed", "session.event.agentDeleted"],
    ["conversation_hidden", "failed", "session.event.conversationHidden"],
    ["permission_revoked", "interrupted", "session.event.permissionRevoked"],
    ["source_deleted", "interrupted", "session.event.sourceDeleted"],
    [
      "code_channel_archived",
      "interrupted",
      "session.event.codeChannelArchived",
    ],
  ] as const)(
    "a turn ended for %s says so, running or still queued, and offers no way on",
    (terminal_reason, ended, text) => {
      const items = chatItems(
        [],
        [ended, "cancelled" as const].map((status, index) => ({
          ...turn(String(index + 1), "Run the ten steps", null),
          status,
          terminal_reason,
          ended_at: "2026-11-23T01:01:30.000Z",
        })),
        ({ key }) => key,
      );
      expect(items.filter((item) => item.kind !== "user")).toMatchObject(
        ["ended:1", "ended:2"].map((id) => ({ kind: "notice", id, text })),
      );
    },
  );

  // An open session reads as idle after a stop: its turn is what tells of it.
  test.each([
    ["interrupted", "error_during_execution", ["session.event.turnStopped"]],
    ["cancelled", "stop_requested", ["session.event.turnCancelled"]],
    ["cancelled", "taken_along", ["session.event.takenAlong"]],
    ["interrupted", "request_denied", []],
    ["interrupted", "input_wait_parked", []],
    ["interrupted", "input_wait_expired", []],
    ["interrupted", "slot_yielded", []],
    ["interrupted", "ran_long", []],
    ["interrupted", "worker_drained", []],
  ] as const)("a turn %s for %s adds the lines %j", (status, reason, lines) => {
    const items = chatItems(
      [],
      [
        {
          ...turn("1", "Run the ten steps", null),
          status,
          terminal_reason: reason,
          ended_at: "2026-11-23T01:01:30.000Z",
        },
      ],
      ({ key }) => key,
    );
    expect(
      items.flatMap((item) => (item.kind === "notice" ? [item.text] : [])),
    ).toEqual([...lines]);
  });

  test("what came while the work was stopped goes with nobody's next message where nobody writes", () => {
    const said = (ended: boolean, by_agent: boolean) =>
      chatItems(
        [],
        [
          {
            ...turn("1", "Run the ten steps", null),
            requester: {
              kind: "user",
              id: "u-1",
              name: "Mina",
              auth_method: null,
              carried: false,
              ...(by_agent ? { by_agent } : {}),
            },
          },
          {
            ...turn("2", "Checks finished", null),
            status: "cancelled",
            terminal_reason: "taken_along",
          },
        ],
        ({ key }) => key,
        [],
        ended,
      ).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
    expect(said(false, false)).toEqual(["session.event.takenAlong"]);
    expect(said(true, false)).toEqual(["session.event.takenAlongUnwritten"]);
    expect(said(false, true)).toEqual(["session.event.takenAlongUnwritten"]);
  });

  test.each([
    ["worker_ownership_lost", "session.event.workerOwnershipLost"],
    ["worker_gone", "session.event.workerGone"],
    ["emergency_stopped", "session.event.emergencyStopped"],
    ["storage_unavailable", "session.event.storageUnavailable"],
  ])("a turn cut off for %s reads in words of its own", (reason, words) => {
    const cut = {
      ...turn("1", "Run the ten steps", null),
      status: "failed" as const,
      terminal_reason: reason,
    };
    expect(shape(chatItems([], [cut], () => ""))).toEqual([
      ["user", "Run the ten steps", null],
      ["cut"],
    ]);
    expect(cutTurnWords(cut, (key) => key)).toBe(words);
  });

  test("a storage outage's notice reads in each language as the product says it", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    expect(
      (["ko", "en", "ja"] as const).map(
        (locale) => defaultMessages[locale]["session.event.storageUnavailable"],
      ),
    ).toEqual([
      "저장 서버에 닿지 못해 이 요청이 멈췄습니다. 이 요청에서 바뀐 파일은 저장되지 않았습니다.",
      "Stopped because the storage server couldn't be reached. Files changed in this request weren't saved.",
      "保存サーバーに接続できず、この依頼は止まりました。この依頼で変更したファイルは保存されていません。",
    ]);
  });

  test("a gone worker's notice reads in each language as the product says it", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    expect(
      (["ko", "en", "ja"] as const).map((locale) => [
        defaultMessages[locale]["session.event.workerGone"],
        defaultMessages[locale]["session.event.workerGoneNote"],
      ]),
    ).toEqual([
      [
        "하던 턴이 끊겼습니다.",
        "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
      ],
      [
        "The turn was cut off.",
        "Work done after the last save may still be there.",
      ],
      [
        "作業中のターンが途切れました。",
        "最後の保存の後に行った作業は残っている場合があります。",
      ],
    ]);
  });
});

describe("chatItems for a turn stopped by the workspace limit", () => {
  const format = () => "";

  test("says so after the turn's replies, for that turn alone", () => {
    const stopped: TurnSummary = {
      ...turn("1", "Write a big file", null),
      status: "failed",
      terminal_reason: "workspace_quota_exceeded",
      ended_at: "2026-11-23T01:01:30.000Z",
    };
    const other: TurnSummary = {
      ...turn("2", "Follow-up", null),
      status: "failed",
      terminal_reason: "runtime_error",
      ended_at: "2026-11-23T01:06:00.000Z",
    };
    const items = chatItems([EVENTS[0]!], [stopped, other], format);
    expect(shape(items)).toEqual([
      ["user", "Write a big file", null],
      ["reply", "Secret answer", false],
      ["overQuota"],
      ["user", "Follow-up", null],
    ]);
  });
});
describe("chatItems for what the engine said after its turn ended", () => {
  const format = () => "";
  // As the API streams it: the turn's own event, then one marked after_turn.
  // The client's payload type leaves the mark out, so it rides on a value
  // rather than a literal.
  const afterTurn = {
    type: "assistant" as const,
    text: "The build passed.",
    after_turn: true,
  };
  const after: SessionEventFrame[] = [
    frame("1", "1", "1", {
      event: "assistant",
      data: { type: "assistant", text: "Started the build." },
    }),
    frame("2", "1", "3", {
      event: "assistant",
      data: afterTurn,
    }),
  ];

  test("shows it as the agent's next message in the turn, with no line before it", () => {
    expect(
      shape(chatItems(after, [turn("1", "Build it", null)], format)),
    ).toEqual([
      ["user", "Build it", null],
      ["reply", "Started the build.", false],
      ["reply", "The build passed.", false],
    ]);
  });

  test("says under the one a day kept from Slack that it was not posted, and under no other", () => {
    const answered = (id: string, minute: string, text: string) => [
      frame(id, "1", minute, {
        event: "assistant",
        data: { ...afterTurn, text },
      }),
      frame(`${id}-end`, "1", minute, {
        event: "result",
        data: { type: "result" },
      }),
    ];
    const events = [
      ...answered("2", "3", "The build passed."),
      ...answered("4", "5", "The tests passed."),
    ];
    const asked = turn("1", "Build it", null);
    const late = { ...asked, slack_late_answers: ["2-end"] };
    expect(shape(chatItems(events, [late], format))).toEqual([
      ["user", "Build it", null],
      ["reply", "The build passed.", false],
      ["lateForSlack"],
      ["reply", "The tests passed.", false],
    ]);
    expect(shape(chatItems(events, [asked], format))).toEqual([
      ["user", "Build it", null],
      ["reply", "The build passed.", false],
      ["reply", "The tests passed.", false],
    ]);
  });

  test("says at the end of a turn that an emergency stop kept a post of it from the thread, and of no other", () => {
    const asked = turn("1", "Build it", null);
    const kept = { ...asked, thread_posts_stopped: true as const };
    expect(shape(chatItems(after, [kept], (part) => part.key))).toEqual([
      ["user", "Build it", null],
      ["reply", "Started the build.", false],
      ["notice", "session.event.threadPostsStopped"],
      ["reply", "The build passed.", false],
    ]);
    expect(shape(chatItems(after, [asked], format))).toEqual([
      ["user", "Build it", null],
      ["reply", "Started the build.", false],
      ["reply", "The build passed.", false],
    ]);
    const deleted = { ...kept, message: "", source_deleted_at: DELETED_AT };
    expect(
      chatItems(after, [deleted], format).some(({ kind }) => kind === "notice"),
    ).toBe(false);
  });

  test.each(["checking", "not_in_channel", "not_checked"] as const)(
    "says of a post held for its person's place in a private channel: %s",
    (why) => {
      const held = {
        ...turn("1", "Build it", null),
        thread_post_held: why,
      };
      expect(
        shape(chatItems(after, [held], (part) => part.key)),
      ).toContainEqual(["notice", `session.event.threadPostHeld.${why}`]);
    },
  );

  test("says of a post an emergency stop kept back in each language", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    expect(
      (["ko", "en", "ja"] as const).map(
        (locale) => defaultMessages[locale]["session.event.threadPostsStopped"],
      ),
    ).toEqual([
      "긴급 정지로 스레드에 올라가지 않은 글이 있습니다. 정지를 풀어도 저절로 올라가지 않습니다.",
      "A message was not posted to the thread because of an emergency stop. It will not be posted automatically after the stop is lifted.",
      "緊急停止のため、スレッドに投稿されなかったメッセージがあります。停止が解除されても自動では投稿されません。",
    ]);
  });

  test("has the files of its answer that Slack did not get once, under it", () => {
    const end = (id: string, minute: string) =>
      frame(id, "1", minute, { event: "result", data: { type: "result" } });
    const [first, later] = after as [SessionEventFrame, SessionEventFrame];
    const events = [first, end("1-end", "2"), later, end("2-end", "4")];
    const files = [{ path: "out/a.csv", reason: "unchecked" as const }];
    const asked = turn("1", "Build it", null);
    const kinds = (one: typeof asked) =>
      chatItems(events, [one], format).map((item) =>
        item.kind === "unsentFiles" ? item.files : item.kind,
      );
    expect(kinds({ ...asked, unsent_files: files })).toEqual([
      "user",
      "reply",
      files,
      "reply",
    ]);
    expect(
      kinds({ ...turn("1", "", DELETED_AT), unsent_files: files }),
    ).toEqual(["user", "reply"]);
  });

  test("holds it back with the rest of a turn whose Slack message was deleted", () => {
    expect(
      shape(chatItems(after, [turn("1", "", DELETED_AT)], format)),
    ).toEqual([
      ["user", "", DELETED_AT],
      ["reply", "", true],
    ]);
  });
});

describe("chatItems for background work stopped while idle", () => {
  const format = (part: {
    key: string;
    params?: Readonly<Record<string, string | number>>;
  }) => `${part.key}(${part.params?.commands ?? ""})`;
  const stopped = (id: string, minute: string, data: Record<string, unknown>) =>
    frame(id, "1", minute, {
      event: "system",
      data: { type: "system", subtype: "background_tasks_stopped", ...data },
    });

  test("is one line at its time, even when it arrives after later lines", () => {
    const items = chatItems(
      [
        ...EVENTS.filter((event) => event.id === "1" || event.id === "4"),
        // Streamed last, it happened between turn 1's reply and turn 2.
        {
          ...stopped("5", "1", { commands: ["bash", "sleep"] }),
          occurredAt: "2026-11-23T01:01:30.000Z",
        },
      ],
      [turn("1", "Start a loop", null), turn("2", "Follow-up", null)],
      format,
    );
    expect(shape(items)).toEqual([
      ["user", "Start a loop", null],
      ["reply", "Secret answer", false],
      ["notice", "session.event.backgroundTasksStopped(bash, sleep)"],
      ["user", "Follow-up", null],
      ["reply", "Second answer", false],
    ]);
    // It shows its own time, not the line before it.
    expect(items[2]?.at).toBe("2026-11-23T01:01:30.000Z");
  });

  test("says the work was stopped for a waiting person when the event says so", () => {
    const items = chatItems(
      [
        stopped("5", "1", {
          commands: ["npm", "tsc"],
          reason: "seat_handover",
        }),
        stopped("6", "2", { commands: ["sleep"] }),
        stopped("7", "2", { commands: ["bun"], reason: "session_paused" }),
        stopped("8", "2", { commands: ["bun"], reason: "asker_gone" }),
      ],
      [],
      format,
    );
    expect(shape(items)).toEqual([
      ["notice", "session.event.backgroundTasksStopped.seatHandover(npm, tsc)"],
      ["notice", "session.event.backgroundTasksStopped(sleep)"],
      ["notice", "session.event.backgroundTasksStopped.sessionPause(bun)"],
      ["notice", "session.event.backgroundTasksStopped.unexplained(bun)"],
    ]);
  });

  test("names only the checked commands, whatever else the event carries", () => {
    const items = chatItems(
      [
        stopped("5", "1", {
          commands: ["bash", "rm -rf /", "sleep"],
          engine_event: { name: "x".repeat(500), category: "other" },
        }),
      ],
      [],
      format,
    );
    expect(shape(items)).toEqual([
      ["notice", "session.event.backgroundTasksStopped(bash, sleep)"],
    ]);
  });

  test.each([
    { commands: [], reason: "worker_gone" },
    { commands: [], reason: "asker_gone" },
  ])("says only that work stopped early: %o", (data) => {
    expect(shape(chatItems([stopped("5", "1", data)], [], format))).toEqual([
      ["notice", "session.event.backgroundTasksStopped.workerGone()"],
    ]);
  });

  test("draws nothing for an event with no command it could name", () => {
    expect(
      chatItems(
        [stopped("5", "1", { commands: [] }), stopped("6", "1", {})],
        [],
        format,
      ),
    ).toEqual([]);
  });
});

test.each([
  [
    "held after repeated server shutdowns",
    { subtype: "turn_drain_held" },
    "session.event.drainHeld",
  ],
  [
    "started on a new workspace, its last one gone,",
    { subtype: "workspace_started_over" },
    "session.event.workspaceStartedOver",
  ],
  [
    "started on a new workspace, its checkpoint damaged,",
    { subtype: "workspace_started_over", checkpoint_damaged: true },
    "session.event.workspaceStartedOver.damaged",
  ],
])("a session %s says so as a notice line", (_, said, text) => {
  expect(
    chatItems(
      [
        frame("5", "1", "1", {
          event: "system",
          data: { type: "system", ...said },
        }),
      ],
      [],
      (part) => part.key,
    ),
  ).toMatchObject([{ kind: "notice", id: "5", text }]);
});

describe("chatItems for a turn's wait on an answer", () => {
  const waited = (id: string, stage: string) =>
    frame(id, "1", "1", {
      event: "system",
      data: {
        type: "system",
        subtype: "input_wait",
        stage,
        request_ids: [`toolu_${id}`],
      },
    });

  test("an expiry is a notice line; a park, which the open request says itself, and a lost wait are none", () => {
    expect(
      chatItems(
        [
          waited("5", "parked"),
          waited("6", "lost"),
          waited("7", "expired"),
          waited("8", "ended"),
          waited("9", "unused"),
        ],
        [],
        (part) => part.key,
      ),
    ).toMatchObject([
      { kind: "notice", id: "7", text: "session.event.inputWaitExpired" },
      { kind: "notice", id: "8", text: "session.event.inputWaitEnded" },
      { kind: "notice", id: "9", text: "session.event.inputWaitUnused" },
    ]);
  });
});

describe("chatItems for a pause for heavy token use", () => {
  const status = (id: string, data: Record<string, unknown>) =>
    frame(id, "1", "2", {
      event: "status",
      data: { phase: "idle", ...data },
    } as SessionEventFrame["payload"]);

  test("is one notice line at the pause, saying how to go on; no other status is a line", () => {
    expect(
      chatItems(
        [
          status("5", { admission_state: "active" }),
          status("6", {
            admission_state: "pausing",
            pause_reason: "heavy_token_use",
          }),
          status("7", {
            admission_state: "pausing",
            pause_reason: "awaiting_input",
          }),
        ],
        [],
        (part) => part.key,
      ),
    ).toEqual([
      {
        kind: "notice",
        id: "6",
        at: "2026-11-23T01:02:00.000Z",
        text: "session.event.heavyTokenUsePaused",
      },
    ]);
  });

  test("reads in each language as the product says it", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    expect(
      (["ko", "en", "ja"] as const).map(
        (locale) =>
          defaultMessages[locale]["session.event.heavyTokenUsePaused"],
      ),
    ).toEqual([
      "토큰을 많이 써서 일시 정지했습니다. 계속하려면 메시지를 남겨 주세요.",
      "Paused because this work has used a lot of tokens. Send a message to keep going.",
      "トークンを多く使ったため一時停止しました。続けるにはメッセージを残してください。",
    ]);
  });
});

describe("chatItems for paths a restore left out", () => {
  test("is one notice line naming them", () => {
    expect(
      chatItems(
        [
          frame("5", "1", "1", {
            event: "system",
            data: {
              type: "system",
              subtype: "workspace_paths_not_restored",
              restored_revision: 2,
              paths: ["dist/", "node_modules/"],
              count: 3,
            },
          }),
        ],
        [],
        (part) =>
          `${part.key}(${part.params?.paths ?? ""}|${part.params?.count ?? ""})`,
      ),
    ).toMatchObject([
      {
        kind: "notice",
        id: "5",
        text: "session.event.workspacePathsNotRestored(dist/, node_modules/|3)",
      },
    ]);
  });
});

describe("chatItems for paths a restore left out when none may be shown", () => {
  test("is one notice line with the count, not the raw key", () => {
    expect(
      chatItems(
        [
          frame("6", "1", "1", {
            event: "system",
            data: {
              type: "system",
              subtype: "workspace_paths_not_restored",
              restored_revision: 2,
              paths: ["a b.txt"],
              count: 2,
            },
          }),
        ],
        [],
        (part) => `${part.key}(${part.params?.count ?? ""})`,
      ),
    ).toMatchObject([
      {
        kind: "notice",
        id: "6",
        text: "session.event.workspacePathsNotRestoredUnnamed(2)",
      },
    ]);
  });
});

describe("chatItems for stash entries a restore did not bring back", () => {
  test("is one notice line with the count of each reason", () => {
    expect(
      chatItems(
        [
          frame("7", "1", "1", {
            event: "system",
            data: {
              type: "system",
              subtype: "workspace_stash_not_restored",
              restored_revision: 2,
              ignored: 1,
              over_limit: 2,
              skipped: 0,
            },
          }),
        ],
        [],
        (part) =>
          `${part.key}(${part.params?.count}|${part.params?.ignored}|${part.params?.overLimit}|${part.params?.skipped})`,
      ),
    ).toMatchObject([
      {
        kind: "notice",
        id: "7",
        text: "session.event.workspaceStashNotRestored(3|1|2|0)",
      },
    ]);
  });
});

test("old events whose file was lost are one notice in their place", () => {
  const lost = frame("5", "1", "1", {
    event: "system",
    data: { type: "system", subtype: "archived_events_lost", event_count: 9 },
  });
  expect(
    chatItems([{ ...lost, turnId: null }], [], ({ key, params }) =>
      JSON.stringify({ key, params }),
    ),
  ).toMatchObject([
    {
      kind: "notice",
      text: '{"key":"session.event.archivedEventsLost","params":{"count":"9"}}',
    },
  ]);
});

describe("chatItems for a restore that went back to an earlier checkpoint", () => {
  const fallback = (id: string, data: Record<string, unknown>) =>
    frame(id, "1", "1", {
      event: "system",
      data: {
        type: "system",
        subtype: "checkpoint_restore_fallback",
        ...data,
      },
    });

  test("is one notice line saying what was lost", () => {
    expect(
      chatItems(
        [
          fallback("5", {
            attempt_id: "att-2",
            pointer_revision: 3,
            restored_revision: 2,
            skipped: [{ revision: 3, reason: "manifest object is missing" }],
          }),
        ],
        [],
        (part) => part.key,
      ),
    ).toMatchObject([
      { kind: "notice", text: "session.event.checkpointRestoreFallback" },
    ]);
  });

  test("is one line however many attempts record the same step back, and another step back is its own", () => {
    const step = (id: string, pointer: number, restored: number) =>
      fallback(id, {
        attempt_id: `att-${id}`,
        pointer_revision: pointer,
        restored_revision: restored,
      });
    const items = chatItems(
      [step("5", 6, 5), step("6", 6, 5), step("7", 6, 4), step("8", 7, 4)],
      [],
      (part) => part.key,
    );
    expect(items.map((item) => item.id)).toEqual(["5", "7", "8"]);
  });

  test("is no line for an event of that name without the revision it restored", () => {
    expect(chatItems([fallback("6", {})], [], (part) => part.key)).toEqual([]);
  });
});

describe("chatItems for a request no one may answer", () => {
  const refused = (id: string, place: string) =>
    frame(id, "1", "1", {
      event: "system",
      data: {
        type: "system",
        subtype: "no_approver",
        request_id: `toolu_${id}`,
        place,
      },
    });

  test("is one notice line, marked for the way to name a manager", () => {
    const items = chatItems(
      [refused("5", "private_channel"), refused("6", "scheduled")],
      [],
      (part) => part.key,
    );
    expect(items).toMatchObject([
      {
        kind: "notice",
        text: "session.event.noApproverChannel",
        noApprover: true,
      },
      { kind: "notice", text: "session.event.noApprover", noApprover: true },
    ]);
  });

  test("is no line for an engine's own system event of that name", () => {
    expect(
      chatItems(
        [
          frame("7", "1", "1", {
            event: "system",
            data: { type: "system", subtype: "no_approver" },
          }),
        ],
        [],
        (part) => part.key,
      ),
    ).toEqual([]);
  });
});

test("a pull request found later is a notice of the platform's, with its way to GitHub", () => {
  const url = "https://github.com/acme/app/pull/8";
  const { container, unmount } = draw(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={CLIENT}
        locale="ko"
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionChat
          events={[
            frame("5", "1", "1", {
              event: "system",
              data: {
                type: "system",
                subtype: "pull_request_found",
                number: 8,
                url,
              },
            }),
          ]}
          state="open"
          turns={[]}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const link = container.querySelector("[data-slot=chat-notice] a");
  expect(link?.getAttribute("href")).toBe(url);
  expect(link?.textContent).toContain("PR을 열었습니다: #8");
  unmount();
});

test("the conversation says an MCP server could not be connected, and why", () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={CLIENT}
        locale="ko"
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionChat
          events={[
            frame("5", "1", "1", {
              event: "system",
              data: {
                type: "system",
                subtype: "mcp_server_left_out",
                server: "tracker",
                reason: "not_allowed",
              },
            }),
          ]}
          state="open"
          turns={[]}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const notice = view.container.querySelector("[data-slot=chat-notice]");
  expect(notice?.textContent).toContain("MCP 서버 tracker");
  expect(notice?.textContent).toContain("Werft 설정에서");
  view.unmount();
});

describe("chatItems for a push or a pull request that did not happen", () => {
  const failed = (data: Record<string, unknown>) =>
    chatItems(
      [
        frame("5", "1", "1", {
          event: "system",
          data: {
            type: "system",
            subtype: "github_action_failed",
            result: "push_failed",
            repository: "acme/demo",
            branch: "agent/s-1",
            reason: "attribution_mismatch",
            ...data,
          },
        }),
      ],
      [],
      (part) => `${part.key} ${JSON.stringify(part.params ?? {})}`,
    );

  test("is one notice line: what, where and why", () => {
    expect(failed({})).toMatchObject([
      {
        kind: "notice",
        text: 'session.event.githubFailed.push_failed {"repository":"acme/demo","branch":"agent/s-1"} · session.githubFailure.attribution_mismatch {}',
      },
    ]);
  });

  test("names the files whose names kept a push back", () => {
    const [item] = failed({
      reason: "secret_found",
      files: ["apps/server.pem", "id_rsa"],
    });
    expect(item).toMatchObject({
      text: expect.stringContaining(
        'session.githubFailure.secret_found {} · session.githubFailure.files {"files":"apps/server.pem, id_rsa"}',
      ),
    });
  });

  test("a code this build does not know is a cause not found, never the code", () => {
    const [item] = failed({ result: "pr_failed", reason: "new_code" });
    expect(JSON.stringify(item)).toContain("session.githubFailure.unknown");
    expect(JSON.stringify(item)).not.toContain("new_code");
  });
});

describe("chatItems for a repository's commands", () => {
  const system = (id: string, data: Record<string, unknown>) =>
    frame(id, "1", "1", { event: "system", data: { type: "system", ...data } });

  test.each([
    ["command_failed", undefined, "command_failed"],
    ["refused", undefined, "refused"],
    ["refused", "it deletes files", "refused.reason"],
    ["no_result", undefined, "no_result"],
    ["succeeded", undefined, null],
  ])("says what came of them in one line (%s, %s)", (outcome, reason, key) => {
    expect(
      shape(
        chatItems(
          [
            system("1", {
              subtype: "repository_command_result",
              repository: "web",
              moment: "resume",
              outcome,
              reason,
            }),
          ],
          [],
          (part) => part.key,
        ),
      ),
    ).toEqual(key ? [["notice", `session.event.commandResult.${key}`]] : []);
  });

  test("says in the conversation that they stopped", () => {
    expect(
      shape(
        chatItems(
          [
            system("2", {
              subtype: "repository_commands_stopped",
              repository: "web",
              reason: "no_result",
            }),
          ],
          [],
          (part) => part.key,
        ),
      ),
    ).toEqual([["notice", "session.event.commandsStopped"]]);
  });

  test("says what came of the repository's tool versions, once until it changes", () => {
    const told = (id: string, because: string) =>
      system(id, {
        subtype: "tool_versions",
        outcomes: [
          {
            kind: "kept",
            tool: "node",
            file: ".nvmrc",
            asked: "22",
            version: "26.15.1",
            because,
          },
        ],
      });
    expect(
      shape(
        chatItems(
          [
            told("1", "too_slow"),
            told("2", "too_slow"),
            told("3", "no_such_version"),
          ],
          [],
          (part) => part.key,
        ),
      ),
    ).toEqual([
      [
        "notice",
        "session.event.toolKept.too_slow · session.event.toolImageRuns",
      ],
      [
        "notice",
        "session.event.toolKept.no_such_version · session.event.toolImageRuns",
      ],
    ]);
  });

  test("says when a session starts with other repository settings", () => {
    const reasons = [
      "config_previous",
      "config_default",
      "docker_blocked",
      "docker_unavailable",
      "tool_image_unavailable",
    ];
    expect(
      shape(
        chatItems(
          reasons.map((reason, index) =>
            system(String(index + 1), {
              subtype: "repository_environment",
              reason,
              repositories: ["web"],
            }),
          ),
          [],
          (part) => part.key,
        ),
      ),
    ).toEqual(
      [
        "configPrevious",
        "configDefault",
        "configBlocked",
        "configUnavailable",
        "configTools",
      ].map((key) => ["notice", `session.event.${key}`]),
    );
  });
});

describe("chatItems for a turn that asked for several tools and was stopped before some", () => {
  const call = (id: string, name: string) =>
    frame(`use-${id}`, "1", "1", {
      event: "tool_use",
      data: { type: "assistant", tool_call: { id, name, input: {} } },
    });
  const failure = (id: string, text: string, notRun?: true) =>
    frame(`result-${id}`, "1", "1", {
      event: "tool_result",
      data: {
        tool_result: {
          tool_call_id: id,
          is_error: true,
          text,
          ...(notRun ? { not_run: true } : {}),
        },
      },
    });
  const calls = (events: SessionEventFrame[]) =>
    chatItems(events, [turn("1", "Long work", null)], () => "").flatMap(
      (item) =>
        item.kind === "tool"
          ? [[item.name, item.result, item.notRun ?? false]]
          : [],
    );

  test("every call the turn was stopped before is not run, not failed", () => {
    expect(
      calls([
        call("tu-a", "Bash"),
        call("tu-b", "Edit"),
        call("tu-c", "Write"),
        failure("tu-a", "The tool use was rejected", true),
        failure("tu-b", "The tool use was rejected", true),
        failure("tu-c", "The tool use was rejected", true),
      ]),
    ).toEqual([
      ["Bash", { text: "The tool use was rejected", error: false }, true],
      ["Edit", { text: "The tool use was rejected", error: false }, true],
      ["Write", { text: "The tool use was rejected", error: false }, true],
    ]);
  });

  test("a call that ran and failed before the stop stays failed beside the ones not run", () => {
    expect(
      calls([
        call("tu-a", "Bash"),
        call("tu-b", "Edit"),
        call("tu-c", "Write"),
        failure("tu-a", "exit 1"),
        failure("tu-b", "The tool use was rejected", true),
        failure("tu-c", "The tool use was rejected", true),
      ]),
    ).toEqual([
      ["Bash", { text: "exit 1", error: true }, false],
      ["Edit", { text: "The tool use was rejected", error: false }, true],
      ["Write", { text: "The tool use was rejected", error: false }, true],
    ]);
  });

  test("an error result with no mark is a failure, as from a worker that sends none", () => {
    expect(
      calls([
        call("tu-a", "Bash"),
        failure("tu-a", "The tool use was rejected"),
      ]),
    ).toEqual([
      ["Bash", { text: "The tool use was rejected", error: true }, false],
    ]);
  });
});

describe("a call that a stop cut", async () => {
  const { WerftProvider } = await import("../provider.tsx");
  const { SessionChat } = await import("./session-chat.tsx");
  const PERSON = "error_during_execution";
  const stopped = (terminal_reason: string | null): TurnSummary => ({
    ...turn("1", "Long work", null),
    status: "interrupted",
    terminal_reason,
    ended_at: "2026-11-23T01:02:00.000Z",
  });
  const call = (id: string, name = "Bash", input = {}) =>
    frame(`use-${id}`, "1", "1", {
      event: "tool_use",
      data: { type: "assistant", tool_call: { id, name, input } },
    });
  const result = (id: string, is_error = true) =>
    frame(`result-${id}`, "1", "1", {
      event: "tool_result",
      data: { tool_result: { tool_call_id: id, is_error, text: `said ${id}` } },
    });
  const interrupting = (turnId = "1") =>
    frame(`stop-${turnId}`, turnId, "1", {
      event: "status",
      data: { phase: "interrupting" },
    });
  const outcomes = (events: SessionEventFrame[], turns?: TurnSummary[]) =>
    chatItems(events, turns, () => "").flatMap((item) =>
      item.kind === "tool"
        ? [item.stopped ? "stopped" : item.result?.error ? "failed" : "ended"]
        : [],
    );

  test.each([PERSON, "aborted_streaming", "aborted_tools", "turn_stopped"])(
    "is stopped when a person stopped its turn, which ended for %s",
    (reason) => {
      expect(
        outcomes([call("a"), interrupting(), result("a")], [stopped(reason)]),
      ).toEqual(["stopped"]);
    },
  );

  test("is told from one that failed before the stop and one that ended well", () => {
    expect(
      outcomes(
        [
          call("a"),
          call("b"),
          call("c"),
          result("a"),
          interrupting(),
          result("b"),
          result("c", false),
        ],
        [stopped(PERSON)],
      ),
    ).toEqual(["failed", "stopped", "ended"]);
  });

  test.each([
    ["the platform took it back", stopped("permission_revoked")],
    ["its message was deleted", stopped("source_deleted")],
    ["its requester was disabled", stopped("requester_disabled")],
    ["it goes on in a new turn", stopped("ran_long")],
    ["its reason is not known", stopped(null)],
    ["its reason is one not known here", stopped("something_new")],
    ["it failed", { ...stopped(PERSON), status: "failed" as const }],
    ["it still runs", { ...stopped(null), status: "running" as const }],
  ])("stays failed when its turn ended so: %s", (_, ended) => {
    expect(outcomes([call("a"), interrupting(), result("a")], [ended])).toEqual(
      ["failed"],
    );
  });

  test("stays failed with no word of the stop in its own turn, or no turn read", () => {
    expect(outcomes([call("a"), result("a")], [stopped(PERSON)])).toEqual([
      "failed",
    ]);
    expect(
      outcomes([call("a"), interrupting("2"), result("a")], [stopped(PERSON)]),
    ).toEqual(["failed"]);
    expect(outcomes([call("a"), interrupting(), result("a")])).toEqual([
      "failed",
    ]);
  });

  const show = (
    locale: "ko" | "en" | "ja",
    events: SessionEventFrame[],
    closed: Partial<Parameters<typeof SessionChat>[0]> = {},
  ) =>
    draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale={locale}
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            state="open"
            turns={[stopped(PERSON)]}
            events={events}
            {...closed}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
  const rows = (view: ReturnType<typeof show>) =>
    [...view.container.querySelectorAll("[data-slot=chat-tool-item]")].map(
      (row) => ({
        text: row.querySelector("summary")?.textContent,
        red: row.hasAttribute("data-failed"),
      }),
    );
  const group = (view: ReturnType<typeof show>) =>
    view.container.querySelector("[data-slot=chat-tool-group] > summary")
      ?.textContent;

  test.each([
    ["ko", "멈춤"],
    ["en", "Stopped"],
    ["ja", "停止"],
  ] as const)(
    "says so in words in %s, with what it wrote kept",
    (locale, word) => {
      const view = show(locale, [call("a"), interrupting(), result("a")]);
      expect(group(view)).toEndWith(word);
      expect(rows(view)).toEqual([
        { text: expect.stringMatching(new RegExp(`${word}$`)), red: false },
      ]);
      expect(view.container.textContent).toContain("said a");
      view.unmount();
    },
  );

  const emergency = {
    ...stopped("emergency_stopped"),
    status: "failed" as const,
  };

  test("is stopped too when an emergency stop ended its turn, which one of another turn or one with a result is not", () => {
    const events = [
      call("a"),
      result("a", false),
      call("b"),
      result("b"),
      call("c"),
      call("d"),
      frame("use-e", "2", "1", {
        event: "tool_use",
        data: {
          type: "assistant",
          tool_call: { id: "e", name: "Bash", input: {} },
        },
      }),
    ];
    const next = {
      ...turn("2", "Go on", null),
      status: "running" as const,
    };
    expect(outcomes(events, [emergency, next])).toEqual([
      "ended",
      "failed",
      "stopped",
      "stopped",
      "ended",
    ]);
    expect(outcomes([call("a")], [stopped("execution_gone")])).toEqual([
      "ended",
    ]);
  });

  test.each([
    ["ko", "멈춤"],
    ["en", "Stopped"],
    ["ja", "停止"],
  ] as const)(
    "says so in words in %s after an emergency stop, which leaves it no result",
    (locale, word) => {
      const view = show(locale, [call("a")], { turns: [emergency] });
      expect(group(view)).toEndWith(word);
      expect(rows(view)).toEqual([
        { text: expect.stringMatching(new RegExp(`${word}$`)), red: false },
      ]);
      view.unmount();
    },
  );

  test.each([
    [
      "what it says it is for",
      { command: "ls", description: "read \u202Egpj" },
    ],
    ["what it was called on", { command: "cat \u202Egpj" }],
  ])("a line draws a character nobody could see in %s", (_, input) => {
    const view = show("ko", [call("a", "Bash", input), result("a", false)]);
    const line = view.container.querySelector(
      "[data-slot=chat-tool-item] summary",
    );
    expect(
      [...(line?.querySelectorAll("[data-slot=unseen-character]") ?? [])].map(
        (drawn) => drawn.getAttribute("data-code"),
      ),
    ).toEqual(["\\u{202e}"]);
    view.unmount();
  });

  test.each([
    ["ko", "실행 안 함", "실패"],
    ["en", "Not run", "Failed"],
    ["ja", "未実行", "失敗"],
  ] as const)(
    "calls a denial kept from running say so in %s, and none of them that it failed",
    (locale, notRun, failed) => {
      const skipped = (id: string) =>
        frame(`result-${id}`, "1", "1", {
          event: "tool_result",
          data: {
            tool_result: {
              tool_call_id: id,
              is_error: true,
              text: "The tool use was rejected",
              not_run: true,
            },
          },
        });
      const asked = [call("a"), call("b"), call("c")];
      const turns = [stopped("request_denied")];
      const denied = show(
        locale,
        [...asked, result("a", false), skipped("b"), skipped("c")],
        { turns },
      );
      expect(group(denied)).not.toContain(failed);
      const [ran, ...rest] = rows(denied);
      expect(ran?.text).not.toContain(notRun);
      expect(rest).toEqual(
        [0, 1].map(() => ({
          text: expect.stringMatching(new RegExp(`${notRun}$`)),
          red: false,
        })),
      );
      denied.unmount();

      const broke = show(
        locale,
        [...asked, result("a"), skipped("b"), skipped("c")],
        { turns },
      );
      expect(group(broke)).toEndWith(failed);
      expect(rows(broke).map(({ red }) => red)).toEqual([true, false, false]);
      broke.unmount();
    },
  );

  test.each([
    ["ko", "이어서 했습니다", "이어서 하다가 멈췄습니다"],
    ["en", "Carried on and finished", "Carried on, then stopped partway"],
    ["ja", "続きを終えました", "続きを進めましたが、途中で止まりました"],
  ] as const)(
    "the line of a cut-off turn says in %s how what went on came out",
    (locale, finished, brokeOff) => {
      const lineOf = (came_to: "finished" | "broke_off") => {
        const cut: TurnSummary = {
          ...stopped("worker_gone"),
          status: "failed",
          notices: [{ name: "cut_off", standing: "went_on", came_to }],
        };
        const view = show(locale, [], { turns: [cut] });
        const text = view.container.querySelector(
          "[data-slot=session-cut]",
        )?.textContent;
        view.unmount();
        return text;
      };
      expect(lineOf("finished")).toEndWith(finished);
      expect(lineOf("broke_off")).toEndWith(brokeOff);
    },
  );

  test.each([
    [
      "ko",
      "답은 나왔지만 작업 기록을 저장하지 못했습니다.",
      "이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다.",
    ],
    [
      "en",
      "The answer came, but the work behind it wasn't saved.",
      "Files it names or changed may not have been kept.",
    ],
    [
      "ja",
      "回答は出ましたが、作業の記録を保存できませんでした。",
      "この回答で触れたファイルや変更したファイルは残っていない場合があります。",
    ],
  ] as const)(
    "the line of a turn cut off once it had answered says in %s that its work was not saved, not that it was cut off",
    (locale, said, files) => {
      for (const reason of ["worker_gone", "storage_unavailable"]) {
        const cut: TurnSummary = {
          ...stopped(reason),
          status: "failed",
          answer_not_saved: true,
          notices: [{ name: "cut_off", standing: "went_on" }],
        };
        const view = show(locale, [], { turns: [cut] });
        const line = view.container.querySelector("[data-slot=session-cut]");
        expect(line?.textContent).toContain(said);
        expect(line?.textContent).toContain(files);
        view.unmount();
      }
    },
  );

  test("a group with a failure still says that first", () => {
    const view = show("ko", [
      call("a"),
      call("b"),
      result("a"),
      interrupting(),
      result("b"),
    ]);
    expect(group(view)).toEndWith("실패");
    expect(rows(view).map(({ red }) => red)).toEqual([true, false]);
    view.unmount();
  });

  test("one that wrote outside keeps the line that its outcome is not confirmed", () => {
    const view = show(
      "ko",
      [call("a", "mcp__tracker__create_issue"), interrupting(), result("a")],
      {
        finishedAt: "2026-11-23T01:05:00.000Z",
        unconfirmed: [
          { kind: "tool", server: "이슈 관리", tool: "create_issue" },
        ],
      },
    );
    expect(rows(view)).toEqual([
      { text: expect.stringMatching(/멈춤$/), red: false },
    ]);
    expect(
      view.container.querySelector("[data-slot=session-unconfirmed]")
        ?.textContent,
    ).toContain("MCP 서버 이슈 관리의 create_issue");
    view.unmount();
  });
});

describe("chatItems for a turn a budget refused", () => {
  const format = ({ key }: { key: string }) => key;
  // What the engine made of the proxy's 403, as the runtime mapper writes it.
  const engineAuthFailure = (id: string, turnId: string) =>
    frame(id, turnId, "2", {
      event: "error",
      data: {
        code: "authentication_failed",
        message: "Agent SDK assistant request failed",
      },
    });

  test("says the refusal once: the engine's authentication failure after it is left out", () => {
    for (const refusal of [
      { budget_owner: "team", reserve_cost_usd: "2.75" },
      { session_limit: "spend" },
    ]) {
      const items = chatItems(
        [
          frame("1", "1", "1", {
            event: "error",
            data: { code: "BUDGET_EXCEEDED", message: "refused", ...refusal },
          }),
          engineAuthFailure("2", "1"),
        ],
        undefined,
        format,
      );
      expect(shape(items)).toHaveLength(1);
      expect(shape(items)[0]?.[1]).toStartWith("session.event.error.");
    }
  });

  test("an authentication failure on a turn no budget refused is still said", () => {
    const items = chatItems(
      [
        frame("1", "1", "1", {
          event: "error",
          data: {
            code: "BUDGET_EXCEEDED",
            message: "refused",
            budget_owner: "team",
          },
        }),
        engineAuthFailure("2", "2"),
      ],
      undefined,
      format,
    );
    expect(shape(items)).toEqual([
      ["reply", "session.event.error.budgetAccountTeam", false],
      ["reply", "Agent SDK assistant request failed", false],
    ]);
  });
});

describe("chatItems for a call refused after a stop", () => {
  const format = ({ key }: { key: string }) => key;
  const refusedCall = frame("2", "1", "1", {
    event: "error",
    data: { code: "authentication_failed", message: ENGINE_REQUEST_FAILED },
  });
  const workStopped = (id: string, reason: string) =>
    frame(id, "1", "1", {
      event: "system",
      data: {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["npm"],
        reason,
      },
    });
  const ended = (
    status: TurnSummary["status"],
    terminal_reason: string | null,
  ): TurnSummary => ({
    ...turn("1", "Ask", null),
    status,
    terminal_reason,
    ended_at: "2026-11-23T01:01:30.000Z",
  });
  const STOPPED = "session.event.backgroundTasksStopped.turnInterrupt";
  const said = (items: ReturnType<typeof chatItems>) =>
    items.flatMap((item) => ("text" in item ? [item.text] : []));

  test.each([
    ["a denied request", "interrupted", TURN_REQUEST_DENIED_REASON],
    ["a person's stop", "interrupted", "aborted_tools"],
    ["a pause", "interrupted", TURN_INPUT_WAIT_PARKED_REASON],
    ["a stop of what an answered turn left", "completed", null],
  ] as const)(
    "%s says once that the work stopped, and no failure",
    (_name, status, reason) => {
      const notice = workStopped("3", "turn_interrupted");
      // The refusal can reach the stream on either side of the notice.
      for (const frames of [
        [refusedCall, notice],
        [notice, refusedCall],
      ]) {
        const words = said(chatItems(frames, [ended(status, reason)], format));
        expect(words.filter((text) => text === STOPPED)).toHaveLength(1);
        expect(words).not.toContain(ENGINE_REQUEST_FAILED);
      }
    },
  );

  test("a call that truly failed is still said", () => {
    const kept: [TurnSummary, SessionEventFrame[]][] = [
      [ended("failed", "api_error"), [refusedCall]],
      [
        ended("completed", null),
        [workStopped("1", "seat_handover"), refusedCall],
      ],
      [
        ended("interrupted", "aborted_tools"),
        [
          frame("2", "1", "1", {
            event: "error",
            data: { code: "overloaded", message: ENGINE_REQUEST_FAILED },
          }),
        ],
      ],
    ];
    for (const [of, frames] of kept)
      expect(said(chatItems(frames, [of], format))).toContain(
        ENGINE_REQUEST_FAILED,
      );
  });
});

describe("chatItems for a turn the model gave no answer", () => {
  const format = ({ key }: { key: string }) => key;
  const engineFailure = frame("1", "1", "1", {
    event: "error",
    data: { code: "overloaded", message: ENGINE_REQUEST_FAILED },
  });
  const failed = (error_code: string | null): TurnSummary => ({
    ...turn("1", "Ask", null),
    status: "failed",
    terminal_reason: "api_error",
    error_code,
    ended_at: "2026-11-23T01:01:30.000Z",
  });

  test.each([
    ["PROVIDER_BUSY", "session.event.modelFailed.busy"],
    ["PROVIDER_FAILED", "session.event.modelFailed.error"],
    ["PROVIDER_INTERRUPTED", "session.event.modelFailed.interrupted"],
    ["PROVIDER_REFUSED", "session.event.modelFailed.refused"],
    ["PROVIDER_UNREACHED", "session.event.modelFailed.unreached"],
  ])("%s is said once, in its own words", (code, words) => {
    const items = chatItems([engineFailure], [failed(code)], format);
    expect(shape(items)).toEqual([
      ["user", "Ask", null],
      ["reply", words, false],
    ]);
    expect(items[1]).toMatchObject({ error: true, modelFailed: true });
  });

  test("a turn with no code, or another's, keeps the engine's word", () => {
    for (const code of [null, "WORKER_OWNERSHIP_LOST"])
      expect(shape(chatItems([engineFailure], [failed(code)], format))).toEqual(
        [
          ["user", "Ask", null],
          ["reply", ENGINE_REQUEST_FAILED, false],
        ],
      );
  });

  test("what the platform says of the same turn stays beside it", () => {
    const budget = frame("2", "1", "1", {
      event: "error",
      data: { code: "MODEL_NOT_ALLOWED", message: "The model was cut" },
    });
    expect(
      shape(
        chatItems([engineFailure, budget], [failed("PROVIDER_BUSY")], format),
      ),
    ).toHaveLength(3);
  });

  test.each([
    ["ko", "모델이 붐벼 답하지 못했습니다"],
    ["en", "The model was too busy to answer"],
    ["ja", "モデルが混み合っていて回答できませんでした"],
  ] as const)("the screen says only that sentence in %s", (locale, words) => {
    const { container, unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={{} as never}
          locale={locale}
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[engineFailure]}
            state="open"
            turns={[failed("PROVIDER_BUSY")]}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    const said = container.textContent ?? "";
    expect(said.split(words)).toHaveLength(2);
    expect(said).not.toContain(`· ${words}`);
    expect(said).not.toContain(ENGINE_REQUEST_FAILED);
    unmount();
  });
});

describe("under an answer, the accounts used in place of the person's own", () => {
  const says = (id: string, turnId: string, minute: string) =>
    frame(id, turnId, minute, {
      event: "assistant",
      data: { type: "assistant", text: `Answer ${id}` },
    });
  const lines = (
    own_accounts_unused: TurnSummary["own_accounts_unused"],
    locale: "ko" | "en" | "ja" = "ko",
    over: Partial<TurnSummary> = {},
  ) => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale={locale}
          renderLink={({ to, id, children }) => (
            <a href={`/${to}/${id}`}>{children}</a>
          )}
        >
          <SessionChat
            events={[
              says("1", "1", "1"),
              says("2", "1", "2"),
              says("3", "2", "3"),
            ]}
            state="open"
            turns={[
              {
                ...turn("1", "first", null),
                ended_at: "2026-11-23T01:02:30.000Z",
                ...(own_accounts_unused && { own_accounts_unused }),
                ...over,
              },
              {
                ...turn("2", "second", null),
                ended_at: "2026-11-23T01:04:00.000Z",
              },
            ]}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    return [
      ...container.querySelectorAll('[data-slot="session-own-account"]'),
    ].map((line) => ({
      under: line
        .closest('[data-slot="chat-message"]')
        ?.querySelector('[data-slot="chat-bubble"]')
        ?.textContent?.trim(),
      text: line.textContent,
      links: [...line.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    }));
  };
  const HERE = ["/account/linked-accounts"];

  test("nothing when the turn used the account it always does", () => {
    expect(lines(undefined)).toEqual([]);
    expect(lines([])).toEqual([]);
  });

  test("servers with the same words share a line under the turn's last answer, and the last that asks to sign in links there", () => {
    expect(
      lines([
        { server: "docs", reason: "sign_in_again", used: "agent" },
        { server: "jira", reason: "not_connected", used: "agent" },
        { server: "mail", reason: "sign_in_again", used: "none" },
        { server: "wiki", reason: "not_connected", used: "agent" },
        { server: "chat", reason: "sign_in_again", used: "agent" },
      ]),
    ).toEqual([
      {
        under: "Answer 2",
        text: "docs, chat: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다",
        links: [],
      },
      {
        under: "Answer 2",
        text: "jira, wiki: 에이전트 계정으로 했습니다",
        links: [],
      },
      {
        under: "Answer 2",
        text: "mail에 다시 로그인해야 합니다 · 내 계정 열기",
        links: HERE,
      },
    ]);
  });

  test.each([
    [
      "ko",
      "mail: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했습니다 · 내 계정 열기",
      "mail: 워크스페이스 계정으로 했습니다",
    ],
    [
      "en",
      "mail: your own account needs signing in to again, so this was done on the workspace's account · Open my account",
      "mail: done on the workspace's account",
    ],
    [
      "ja",
      "mail: 個人のアカウントに再ログインが必要なため、ワークスペースのアカウントで行いました · アカウントを開く",
      "mail: ワークスペースのアカウントで行いました",
    ],
  ] as const)(
    "%s: the person is told why with the way to sign in, anyone else the account alone",
    (locale, own, others) => {
      expect(
        lines(
          [{ server: "mail", reason: "sign_in_again", used: "workspace" }],
          locale,
        ),
      ).toEqual([{ under: "Answer 2", text: own, links: HERE }]);
      expect(lines([{ server: "mail", used: "workspace" }], locale)).toEqual([
        { under: "Answer 2", text: others, links: [] },
      ]);
    },
  );

  test("none while the turn runs, nor once its message was deleted", () => {
    const unused = [{ server: "mail", used: "agent" as const }];
    expect(lines(unused, "ko", { ended_at: null })).toEqual([]);
    expect(lines(unused, "ko", { source_deleted_at: DELETED_AT })).toEqual([]);
  });
});

const draw = render;
describe("SessionChat's sides for an instruction, by who asked", async () => {
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { WerftProvider } = await import("../provider.tsx");
  const { SessionChat } = await import("./session-chat.tsx");

  const render = (
    created_by: TurnSummary["created_by"],
    channel: TurnSummary["channel"] = "slack",
  ) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            viewerUserId={person.user_id}
            turns={[
              {
                ...turn("1", "결제 점검해줘", null),
                created_by,
                channel,
              },
            ]}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );

  const person = {
    user_id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    display_name: "김도현",
  };

  test("the reader's turn is on the right with their name, with no word of where the session began", () => {
    for (const [channel, source] of [
      ["slack", "Slack"],
      ["web", "웹 콘솔"],
      ["api", "API"],
    ] as const) {
      const html = render(person, channel);
      expect(html).toContain('data-side="self"');
      expect(html).toContain("김도현");
      // The head says it, once for the session.
      expect(html).not.toContain(source);
    }
  });

  test("a message from another place says which, and one from the same keeps its way to Slack", () => {
    const payments = { name: "payments", is_private: false };
    const link = "https://example.slack.com/archives/C1/p1";
    const { container, unmount } = draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            turns={(
              [
                ["slack", payments],
                ["slack", payments],
                ["slack", { name: "orders", is_private: false }],
                ["web", null],
              ] as const
            ).map(([channel, slack_channel], at) => ({
              ...turn(String(at + 1), `글 ${at + 1}`, null),
              created_by: person,
              channel,
              slack_channel,
              slack_permalink: channel === "slack" ? link : null,
            }))}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    expect(
      [...container.querySelectorAll("[data-slot=chat-message]")].map(
        (message) => ({
          over: [...(message.querySelector("header")?.children ?? [])]
            .map((part) => part.textContent)
            .join("|"),
          when: message.querySelector("[data-slot=chat-when]")?.textContent,
          link: message.querySelector("a")?.getAttribute("href") ?? null,
        }),
      ),
    ).toEqual([
      {
        over: "김도현|10:01|Slack에서 보기(새 탭에서 열림)",
        when: undefined,
        link,
      },
      {
        over: "김도현|10:02",
        when: "Slack에서 보기(새 탭에서 열림)10:02",
        link,
      },
      {
        over: "김도현|10:03|Slack #orders(새 탭에서 열림)",
        when: undefined,
        link,
      },
      { over: "김도현|10:04|웹 콘솔", when: undefined, link: null },
    ]);
    unmount();
  });

  test("files sent with a message stand over it to download, their names' line left out; those handed over stand under the answer", () => {
    const file = "/v1/sessions/s-1/files/";
    const chat = (one: Partial<TurnSummary>) => {
      const { container, unmount } = draw(
        <QueryClientProvider client={new QueryClient()}>
          <WerftProvider
            client={CLIENT}
            locale="ko"
            renderLink={({ children, ...link }) => <a {...link}>{children}</a>}
          >
            <SessionChat
              sessionId="s-1"
              state="open"
              events={[
                frame("1", "1", "1", {
                  event: "assistant",
                  data: { type: "assistant", text: "정리했습니다." },
                }),
                frame("2", "1", "2", {
                  event: "result",
                  data: { type: "result" },
                }),
              ]}
              turns={[{ ...turn("1", "", null), created_by: person, ...one }]}
            />
          </WerftProvider>
        </QueryClientProvider>,
      );
      const read = {
        text: container.textContent ?? "",
        lists: [...container.querySelectorAll("[data-slot=file-cards]")].map(
          (list) => ({
            name: list.getAttribute("aria-label"),
            cards: [...list.querySelectorAll("[data-slot=file-card]")].map(
              (card) => card.textContent,
            ),
            links: [...list.querySelectorAll("a")].map((link) => [
              link.getAttribute("href"),
              link.getAttribute("download"),
              link.getAttribute("aria-label"),
            ]),
          }),
        ),
      };
      unmount();
      return read;
    };
    const shown = chat({
      message: "정리해 주세요\n\n📎 매출.csv",
      files: [{ id: "f1", name: "매출.csv", bytes: 2048 }],
      sent_files: [
        { id: "h1", path: "out/요약.pdf", bytes: 1024, state: "ready" },
        { id: "h2", path: "out/표.xlsx", bytes: null, state: "preparing" },
        { id: "h3", path: "out/원본.zip", bytes: null, state: "too_large" },
      ],
    });
    expect(shown.text).not.toContain("📎");
    expect(shown.lists).toEqual([
      {
        name: "붙인 파일",
        cards: [expect.stringContaining("매출.csv")],
        links: [[`${file}f1`, "매출.csv", "매출.csv 다운로드"]],
      },
      {
        name: "만든 파일",
        cards: [
          expect.stringContaining("요약.pdf"),
          expect.stringContaining("준비하는 중"),
          expect.stringContaining("보관할 수 있는 크기보다 큽니다"),
        ],
        // Only what is there can be downloaded.
        links: [[`${file}h1`, "요약.pdf", "요약.pdf 다운로드"]],
      },
    ]);
    expect(shown.text.indexOf("정리했습니다.")).toBeLessThan(
      shown.text.indexOf("요약.pdf"),
    );
    // Sent alone, a file needs no empty bubble.
    const alone = chat({
      message: "📎 a.csv",
      files: [{ id: "f1", name: "a.csv", bytes: 1 }],
    });
    expect(alone.text).not.toContain("📎");
    expect(alone.lists).toHaveLength(1);
  });

  test("a file not checked says what kept it from that, and one with no reason known none", async () => {
    const { UnsentFiles } = await import("./turn-words.tsx");
    const told = (why?: "locked" | "too_large" | "form") =>
      renderToStaticMarkup(
        <WerftProvider client={CLIENT} locale="ko" renderLink={() => null}>
          <UnsentFiles
            files={[
              {
                path: "out/a.zip",
                reason: "unchecked",
                ...(why && { unchecked_why: why }),
              },
            ]}
          />
        </WerftProvider>,
      );
    expect(told("locked")).toContain("암호가 걸려 있어");
    expect(told("too_large")).toContain("너무 커서");
    expect(told("form")).toContain("확인할 수 없는 형식입니다");
    expect(told()).toContain("비밀 값이 있는지 끝까지 확인하지 못했습니다");
  });

  test("the reader's own messages carry no name, and somebody else's a photo and a name once", () => {
    const reader = { user_id: crypto.randomUUID(), display_name: "박하린" };
    const { container, unmount } = draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            viewerUserId={reader.user_id}
            turns={[reader, person, person].map((created_by, at) => ({
              ...turn(String(at + 1), `글 ${at + 1}`, null),
              created_by,
            }))}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    expect(
      [...container.querySelectorAll("[data-slot=chat-message]")].map(
        (message) => [
          message.getAttribute("data-side"),
          message.hasAttribute("data-named"),
          message.querySelector("[data-slot=avatar]") !== null,
          // Read out in every one.
          message.querySelector("header")?.textContent,
        ],
      ),
    ).toEqual([
      ["self", false, false, "박하린10:01"],
      ["other", true, true, "김도현10:02"],
      ["other", false, false, "김도현10:03"],
    ]);
    unmount();
  });

  test("a tool line starts where the words do, and a day is said once where it turns", () => {
    const { container, unmount } = draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[
              frame("1", "1", "2", {
                event: "assistant",
                data: { type: "assistant", text: "읽어 보겠습니다" },
              }),
              frame("2", "1", "3", {
                event: "tool_use",
                data: {
                  type: "assistant",
                  tool_call: { id: "tu-1", name: "Read", input: {} },
                },
              }),
            ]}
            state="open"
            viewerUserId={person.user_id}
            turns={[
              { ...turn("1", "첫 글", null), created_by: person },
              {
                ...turn("2", "이튿날 글", null),
                created_by: person,
                created_at: "2026-11-24T01:02:00.000Z",
              },
            ]}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    const lines = [...container.querySelectorAll<HTMLElement>("li")].filter(
      (item) => !item.parentElement?.closest("li"),
    );
    expect(
      lines.map((item) => [
        item.querySelector("[data-slot=chat-day]")
          ? "day"
          : (item
              .querySelector("[data-slot=chat-message]")
              ?.getAttribute("data-side") ?? "tools"),
        item.classList.contains(CHAT_INDENT),
      ]),
    ).toEqual([
      ["day", false],
      ["self", false],
      ["other", false],
      ["tools", true],
      ["day", false],
      ["self", false],
    ]);
    expect(
      [...container.querySelectorAll("[data-slot=chat-day]")].map((day) =>
        day.textContent?.trim(),
      ),
    ).toEqual(["11월 23일", "11월 24일"]);
    unmount();
  });

  const asked = (kind: string, more: { name?: string; carried?: boolean }) => ({
    kind,
    id: crypto.randomUUID(),
    auth_method: null,
    carried: false,
    ...more,
  });
  const show = (
    parts: Partial<TurnSummary>,
    locale: "ko" | "en" | "ja" = "ko",
    routine?: { name: string | null; deleted?: boolean },
    watching?: Pick<SessionWatching, "continued">,
  ) => {
    const { container } = draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale={locale}
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            routine={routine}
            viewerUserId={person.user_id}
            watching={watching && { rows: [], reminders: [], ...watching }}
            turns={[
              { ...turn("1", "첫 글", null), created_by: person },
              { ...turn("2", "결제 점검해줘", null), ...parts },
            ]}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    // An instruction may hold a list of its own.
    const last = [...container.querySelectorAll<HTMLElement>("li")]
      .filter((item) => !item.parentElement?.closest("li"))
      .at(-1);
    if (!last) throw new Error("no instruction drawn");
    return last;
  };
  const side = (item: HTMLElement) =>
    item.querySelector("[data-side]")?.getAttribute("data-side") ?? null;
  const author = (item: HTMLElement) =>
    item.querySelector("header > span")?.textContent;

  test.each([
    ["ko", "API 키", "Slack 봇", "봇"],
    ["en", "API key", "Slack bot", "Bot"],
    ["ja", "API キー", "Slack ボット", "ボット"],
  ] as const)(
    "a key no person made and a Slack bot are on the left, named in words, in %s",
    (locale, key, bot, mark) => {
      const byKey = show({ requester: asked("api_key", {}) }, locale);
      expect([side(byKey), author(byKey)]).toEqual(["other", key]);
      // A bot that took a person's name still reads as a bot.
      const named = show(
        { requester: asked("slack_bot", { name: "김도현" }) },
        locale,
      );
      expect([side(named), author(named)]).toEqual(["other", `김도현 ${mark}`]);
      const unnamed = show({ requester: asked("slack_bot", {}) }, locale);
      expect([side(unnamed), author(unnamed)]).toEqual(["other", bot]);
    },
  );

  test.each([
    ["ko", "루틴 “주간 문의 요약”이 지시를 보냈습니다"],
    ["en", "Routine “주간 문의 요약” sent an instruction"],
    ["ja", "ルーティン「주간 문의 요약」が指示を送信しました"],
  ] as const)(
    "a routine's instruction to an open session is a centred line that opens to all its words, in %s",
    async (locale, words) => {
      const item = show(
        {
          requester: asked("routine", {}),
          routine: { id: crypto.randomUUID(), name: "주간 문의 요약" },
        },
        locale,
      );
      expect(side(item)).toBeNull();
      const line = item.querySelector("details");
      const summary = item.querySelector("summary");
      if (!line || !summary) throw new Error("no line");
      expect(summary.textContent).toStartWith(words);
      expect(line.open).toBe(false);
      const user = await setupUser();
      await user.click(summary);
      expect(line.open).toBe(true);
      expect(line.lastElementChild?.textContent).toBe("결제 점검해줘");
    },
  );

  test("a routine that is withheld or deleted is said so, with no name", () => {
    for (const [routine, words] of [
      [{ withheld: true }, "루틴이 지시를 보냈습니다"],
      [{ deleted: true }, "삭제된 루틴이 지시를 보냈습니다"],
      [null, "루틴이 지시를 보냈습니다"],
    ] as const) {
      const item = show({ requester: asked("routine", {}), routine });
      expect(item.querySelector("summary")?.textContent).toStartWith(words);
    }
  });

  test("what the platform sent to carry on is its line, though the person before it is still named on the turn", () => {
    for (const requester of [
      asked("user", { carried: true }),
      asked("slack_bot", { carried: true }),
      asked("routine", { carried: true }),
      asked("agent", {}),
    ]) {
      const item = show({ requester, created_by: person });
      expect(side(item)).toBeNull();
      expect(item.querySelector("summary")?.textContent).toStartWith(
        "Werft가 작업을 이어 가려고 보냈습니다",
      );
      expect(item.textContent).not.toContain("김도현");
      expect(item.querySelector("details > div")?.textContent).toBe(
        "결제 점검해줘",
      );
    }
  });

  test("a turn that went on by itself says from what in place of the platform's words", () => {
    const item = show({ requester: asked("agent", {}) }, "ko", undefined, {
      continued: new Map([["2", "PR #498의 CI가 끝나 이어서 함"]]),
    });
    expect(item.querySelector("summary")?.textContent).toStartWith(
      "PR #498의 CI가 끝나 이어서 함",
    );
    expect(item.textContent).not.toContain("Werft가 작업을 이어 가려고");
  });

  const brief = { goal: "웹훅 재시도를 고친다", done_when: "시험이 초록" };
  const packed = "## Request\n결제 봐줘\n## Goal\n웹훅 재시도를 고친다";

  test("a person's bubble holds their own words, not the goal packed around them for the agent", () => {
    const item = show({
      message: packed,
      requester: asked("user", {}),
      created_by: person,
      person_message: "결제 봐줘",
      brief,
    });
    expect(side(item)).toBe("self");
    expect(item.textContent).toContain("결제 봐줘");
    expect(item.textContent).not.toContain("## Goal");
    expect(item.textContent).not.toContain(brief.goal);
    // A server from before the field tells no part apart.
    expect(show({ message: packed }).textContent).toContain("## Goal");
  });

  test("files that could not be read stand under the message with why, folded or not, and go with it", () => {
    const over = {
      message: packed,
      requester: asked("user", {}),
      created_by: person,
      unread_files: [
        { name: "trace.zip", reason: "outsider" as const },
        { name: null, reason: "too_large" as const },
        { name: "21.csv", reason: "too_many" as const },
      ],
    };
    const unread = (item: Element) =>
      [...item.querySelectorAll("[data-slot='session-unread-files'] li")].map(
        (line) => line.textContent,
      );
    const said = [
      "trace.zip · 다른 조직 사람이 올린 파일은 열지 않습니다",
      "이름 없는 파일 · 64MB를 넘습니다",
      "21.csv · 메시지 하나에서 앞의 20개까지만 읽습니다",
    ];
    expect(unread(show(over))).toEqual(said);
    const folded = show({ ...over, person_message: null, brief });
    expect(folded.querySelector("details")?.open).toBe(false);
    expect(
      folded.querySelector("details [data-slot='session-unread-files']"),
    ).toBeNull();
    expect(unread(folded)).toEqual(said);
  });

  test("[보안] a turn whose files are not shown says why, once", () => {
    const said = (fields: Parameters<typeof show>[0]) =>
      show({
        message: packed,
        requester: asked("user", {}),
        created_by: person,
        ...fields,
      }).querySelector("[data-slot='session-withheld-files']")?.textContent;
    expect(said({})).toBeUndefined();
    expect(said({ files_withheld: "later_request" })).toStartWith(
      "관련된 요청의 글이 Slack에서 삭제되어",
    );
    // Nobody said that a request was deleted.
    expect(said({ files_withheld: "source_emptied" })).toStartWith(
      "원래 세션이 비워져",
    );
    // Its own message was deleted: its words say so.
    expect(
      said({ files_withheld: "later_request", source_deleted_at: DELETED_AT }),
    ).toBeUndefined();
  });

  test("work a person only started is a line naming them that opens to its goal, never their words", () => {
    const item = show({
      message: packed,
      requester: asked("user", {}),
      created_by: person,
      person_message: null,
      brief,
    });
    expect(side(item)).toBeNull();
    expect(item.querySelector("summary")?.textContent).toStartWith(
      "김도현님이 제안을 시작했습니다",
    );
    const opened = item.querySelector("details > div")?.textContent;
    expect(opened).toContain(brief.goal);
    expect(opened).toContain(brief.done_when);
    expect(item.textContent).not.toContain("## Request");
  });

  test("a turn whose source was deleted shows neither a person's words nor a goal", () => {
    const item = show({
      message: "",
      requester: asked("user", {}),
      created_by: person,
      source_deleted_at: "2026-11-24T00:00:00.000Z",
      person_message: "결제 봐줘",
      brief,
    });
    expect(item.textContent).not.toContain("결제 봐줘");
    expect(item.textContent).not.toContain(brief.goal);
  });

  test("a reminder that went to the thread is a line at its time, and one after the end stands below it", () => {
    const { container } = draw(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            finishedAt="2026-11-23T03:00:00.000Z"
            finishedNote={<p>PR이 병합되어 닫혔습니다.</p>}
            turns={[
              {
                ...turn("1", "첫 글", null),
                created_by: person,
                created_at: "2026-11-23T01:00:00.000Z",
              },
              {
                ...turn("2", "둘째 글", null),
                created_by: person,
                created_at: "2026-11-23T02:00:00.000Z",
              },
            ]}
            watching={{
              rows: [],
              continued: new Map(),
              reminders: [
                {
                  id: "a",
                  at: "2026-11-23T01:30:00.000Z",
                  text: "리뷰가 달렸는지 본다",
                },
                {
                  id: "b",
                  at: "2026-11-23T04:00:00.000Z",
                  text: "배포를 본다",
                },
              ],
            }}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    // The line that says the day is not one of them.
    const lines = [...container.querySelectorAll("ol > li, ul > li")]
      .filter((item) => !item.querySelector("[data-slot=chat-day]"))
      .map((item) => item.textContent ?? "");
    const at = (words: string) => lines.findIndex((l) => l.includes(words));
    expect([
      at("첫 글"),
      at("리뷰가 달렸는지 본다"),
      at("둘째 글"),
      at("PR이 병합되어 닫혔습니다."),
      at("배포를 본다"),
    ]).toEqual([0, 1, 2, 3, 4]);
  });

  test("a person's own turn, their key's too, is theirs; one of a kind not known stays on the left", () => {
    for (const kind of ["user", "api_key"]) {
      const item = show({ requester: asked(kind, {}), created_by: person });
      expect([side(item), author(item)]).toEqual(["self", "김도현"]);
    }
    // A routine opened the session: a later turn with no record is not its.
    for (const requester of [null, asked("newer_kind", {})]) {
      const item = show({ requester }, "ko", { name: "주간 문의 요약" });
      expect([side(item), author(item)]).toEqual(["other", "지시"]);
    }
  });

  test("a turn with no recorded sender is on the left", () => {
    expect(render(null)).toContain('data-side="other"');
  });

  test("a turn with no channel names no source", () => {
    const html = render(person, null);
    expect(html).toContain('data-side="self"');
    expect(html).not.toContain("session.channel");
    expect(html).not.toContain("Slack");
  });
});

// 10:20 in Seoul, where the console tells time.
const DUE = "2026-11-23T01:20:00.000Z";
const LATER_DUE = "2026-11-23T01:30:00.000Z";
const inAttempt = (
  id: string,
  attemptId: string | null,
  minute: string,
  payload: SessionEventFrame["payload"],
): SessionEventFrame => ({ ...frame(id, "1", minute, payload), attemptId });
const wakeup = (
  id: string,
  attemptId: string | null,
  minute: string,
  data: Record<string, unknown>,
) =>
  inAttempt(id, attemptId, minute, {
    event: "system",
    data: { type: "system", after_turn: true, ...data },
  });
const said = (
  id: string,
  attemptId: string | null,
  minute: string,
  text: string,
) =>
  inAttempt(id, attemptId, minute, {
    event: "assistant",
    data: { type: "assistant", text },
  });
const noFormat = (part: { key: string }) => part.key;
const replies = (items: ReturnType<typeof chatItems>) =>
  items.flatMap((item) =>
    item.kind === "reply" ? [[item.text, item.reminder ?? false]] : [],
  );

describe("chatItems for wakeups the engine set itself (reminders)", () => {
  test("a wakeup set is one line saying when, the one a person may turn off", () => {
    const items = chatItems(
      [
        said("1", "a1", "1", "Started the build"),
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
      ],
      [],
      noFormat,
    );
    expect(shape(items)).toEqual([
      ["reply", "Started the build", false],
      ["reminder", "next", "2026-11-23T01:20:00.000Z", true],
    ]);
    expect(items[1]?.at).toBe("2026-11-23T01:02:00.000Z");
  });

  test("the answer a fired wakeup woke is headed as a reminder, and no other, with no cost of its own", () => {
    const items = chatItems(
      [
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
        wakeup("3", "a1", "3", { subtype: "wakeup_fired", at: DUE }),
        said("4", "a1", "3", "PR #482 아직 리뷰 전이에요"),
        said("5", "a1", "4", "Still waiting"),
      ],
      [],
      noFormat,
    );
    expect(replies(items)).toEqual([
      ["PR #482 아직 리뷰 전이에요", true],
      ["Still waiting", false],
    ]);
    expect(items.find((item) => item.id === "4")).toEqual({
      kind: "reply",
      id: "4",
      at: "2026-11-23T01:03:00.000Z",
      text: "PR #482 아직 리뷰 전이에요",
      error: false,
      reminder: true,
    });
    // It fired: nothing is left to turn off.
    expect(shape(items)[0]).toEqual([
      "reminder",
      "next",
      "2026-11-23T01:20:00.000Z",
      false,
    ]);
  });

  test("an answer after the due time with no fired notice has no header", () => {
    const items = chatItems(
      [
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
        {
          ...said("3", "a1", "3", "Background job done"),
          occurredAt: "2026-11-23T01:21:00.000Z",
        },
      ],
      [],
      noFormat,
    );
    expect(replies(items)).toEqual([["Background job done", false]]);
  });

  test("a fired notice heads no answer of another attempt", () => {
    const items = chatItems(
      [
        wakeup("3", "a1", "3", { subtype: "wakeup_fired", at: DUE }),
        said("4", "a2", "4", "A new attempt's answer"),
      ],
      [],
      noFormat,
    );
    expect(replies(items)).toEqual([["A new attempt's answer", false]]);
  });

  test("a dropped wakeup is one paused line with its reason, and the line that set it offers nothing more", () => {
    const items = chatItems(
      [
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
        wakeup("5", "a1", "5", {
          subtype: "wakeup_dropped",
          reason: "idle_exit",
          at: DUE,
        }),
      ],
      [],
      noFormat,
    );
    expect(shape(items)).toEqual([
      ["reminder", "next", "2026-11-23T01:20:00.000Z", false],
      ["reminder", "idle_exit", "2026-11-23T01:20:00.000Z", false],
    ]);
  });

  test("a later wakeup takes the earlier's place: only the newest may be turned off", () => {
    const items = chatItems(
      [
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
        wakeup("3", "a1", "3", { subtype: "wakeup_set", at: LATER_DUE }),
      ],
      [],
      noFormat,
    );
    expect(shape(items)).toEqual([
      ["reminder", "next", "2026-11-23T01:20:00.000Z", false],
      ["reminder", "next", "2026-11-23T01:30:00.000Z", true],
    ]);
  });

  test("an attempt that ended with a wakeup set is paused where the next attempt began", () => {
    const items = chatItems(
      [
        wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
        // A frame of no attempt says nothing of a1.
        said("3", null, "3", "From the platform"),
        said("6", "a2", "6", "Picked up again"),
      ],
      [],
      noFormat,
    );
    expect(shape(items)).toEqual([
      ["reminder", "next", "2026-11-23T01:20:00.000Z", false],
      ["reply", "From the platform", false],
      ["reminder", "ended", "2026-11-23T01:20:00.000Z", false],
      ["reply", "Picked up again", false],
    ]);
    expect(items[2]?.at).toBe("2026-11-23T01:06:00.000Z");
  });

  test("a session that ended with a wakeup set says it paused", () => {
    const events = [
      wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
      said("3", "a1", "3", "Done for now"),
    ];
    expect(shape(chatItems(events, [], noFormat, [], true))).toEqual([
      ["reminder", "next", "2026-11-23T01:20:00.000Z", false],
      ["reply", "Done for now", false],
      ["reminder", "ended", "2026-11-23T01:20:00.000Z", false],
    ]);
    expect(shape(chatItems(events, [], noFormat, [], false))).toEqual([
      ["reminder", "next", "2026-11-23T01:20:00.000Z", true],
      ["reply", "Done for now", false],
    ]);
  });

  test.each([
    { subtype: "wakeup_dropped", reason: "later", at: DUE },
    { subtype: "wakeup_dropped", reason: "toString", at: DUE },
    { subtype: "wakeup_dropped", at: DUE },
    { subtype: "later", at: DUE },
    { subtype: "toString", at: DUE },
    { subtype: "wakeup_set" },
    {
      subtype: "wakeup_set",
      at: DUE,
      engine_event: { name: "wakeup_set", category: "other" },
    },
  ])("draws no line for a notice it cannot read: %o", (data) => {
    expect(chatItems([wakeup("2", "a1", "2", data)], [], noFormat)).toEqual([]);
  });

  test("a fired notice it cannot read heads nothing", () => {
    const items = chatItems(
      [
        wakeup("3", "a1", "3", { subtype: "wakeup_fired" }),
        said("4", "a1", "3", "An answer"),
      ],
      [],
      noFormat,
    );
    expect(replies(items)).toEqual([["An answer", false]]);
  });
});

describe("the reminder words", () => {
  const REASONS = [
    "idle_exit",
    "drained",
    "parked",
    "turn_stopped",
    "budget",
    "repeated",
    "turned_off",
    "paused",
    "failed",
    "ended",
  ] as const;

  test("read in each language as the product says them", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    expect(
      (["ko", "en", "ja"] as const).map((locale) => [
        defaultMessages[locale]["session.chat.reminder"],
        defaultMessages[locale]["session.chat.reminder.watching"],
        defaultMessages[locale]["session.chat.reminder.next"],
        defaultMessages[locale]["session.chat.reminder.turnOff"],
        defaultMessages[locale]["session.chat.reminder.turnOffLabel"],
        defaultMessages[locale]["session.chat.reminder.paused"],
        defaultMessages[locale]["session.chat.reminder.paused.idle_exit"],
      ]),
    ).toEqual([
      [
        "리마인드",
        "지켜보는 중",
        "다음 리마인드 {time}",
        "끄기",
        "{time} 리마인드 끄기",
        "리마인드 멈춤",
        "작업이 쉬어 {time}의 다시 확인을 하지 못했습니다. 이어서 보려면 메시지를 보내 주세요.",
      ],
      [
        "Reminder",
        "Watching",
        "Next reminder {time}",
        "Turn off",
        "Turn off the {time} reminder",
        "Reminders paused",
        "The work went idle, so the {time} check did not happen. Send a message to pick it up again.",
      ],
      [
        "リマインド",
        "見守り中",
        "次のリマインド {time}",
        "オフにする",
        "{time}のリマインドをオフにする",
        "リマインド停止中",
        "作業が休止したため、{time}の再確認ができませんでした。続けるにはメッセージを送ってください。",
      ],
    ]);
  });

  test("name no ceiling, in any language", async () => {
    const { defaultMessages } = await import("../messages/index.ts");
    const words = (["ko", "en", "ja"] as const).flatMap((locale) =>
      Object.entries(defaultMessages[locale]).filter(([key]) =>
        key.startsWith("session.chat.reminder"),
      ),
    );
    // Ten paused reasons and six other words, in three languages.
    expect(words).toHaveLength(3 * (REASONS.length + 6));
    expect(
      words.filter(([, text]) =>
        /상한|한도|limit|cap|quota|full|上限/i.test(text),
      ),
    ).toEqual([]);
  });
});

test("a restart's line comes after all its earlier turns said, even later than it", () => {
  const said = (id: string, turnId: string, minute: string, text: string) =>
    frame(id, turnId, minute, {
      event: "assistant",
      data: { type: "assistant", text },
    });
  const restart = (at: string, through_turn_id: string | null) => ({
    at,
    through_turn_id: through_turn_id as SessionRestartItem["through_turn_id"],
    by: null,
    closed: false,
    stopped_turn: true,
    requests_cancelled: 0,
    items: [],
  });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={CLIENT}
        locale="ko"
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionChat
          state="open"
          turns={[turn("1", "처음 일", null), turn("4", "새로 할 일", null)]}
          events={[
            said("1", "1", "3", "멈추며 남긴 말"),
            said("2", "4", "5", "새 답"),
          ]}
          restarts={[
            restart("2026-11-23T01:06:00.000Z", "4"),
            restart("2026-11-23T01:02:00.000Z", "1"),
          ]}
          restartLine={({ at }) => <p>{at}</p>}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const words = [
    "처음 일",
    "멈추며 남긴 말",
    "2026-11-23T01:02:00.000Z",
    "새로 할 일",
    "새 답",
    "2026-11-23T01:06:00.000Z",
  ];
  const all = view.container.textContent ?? "";
  const places = words.map((word) => all.indexOf(word));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  view.unmount();
});

test("a pull request found after its turn failed is a line with a link to it", () => {
  const url = "https://github.com/acme/app/pull/8";
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={{} as ApiClient}
        locale="ko"
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionChat
          state="open"
          turns={[
            { ...turn("1", "PR 열어줘", null), status: "failed" as const },
          ]}
          events={[
            frame("1", "1", "2", {
              event: "system",
              data: {
                type: "system",
                subtype: "pull_request_found",
                number: 8,
                url,
              },
            }),
          ]}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  const link = view.getByRole("link", { name: "PR을 열었습니다: #8" });
  expect(link.getAttribute("href")).toBe(url);
  view.unmount();
});

test("a message whose turn the platform ran again is one bubble, unless the turn it repeats is not there", () => {
  const again = (turnId: string, of: string): TurnSummary => ({
    ...turn(turnId, "표 만들어줘", null),
    runs_again_turn_id: of,
  });
  const bubbles = (turns: TurnSummary[]) => {
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat state="open" turns={turns} events={[]} />
        </WerftProvider>
      </QueryClientProvider>,
    );
    const said = view.queryAllByText("표 만들어줘").length;
    view.unmount();
    return said;
  };
  const first: TurnSummary = {
    ...turn("1", "표 만들어줘", null),
    status: "failed",
    terminal_reason: "worker_gone",
  };
  expect(bubbles([first, again("2", "1")])).toBe(1);
  expect(bubbles([first, again("2", "1"), again("3", "2")])).toBe(1);
  // The same words sent by hand are another message.
  expect(bubbles([first, turn("2", "표 만들어줘", null)])).toBe(2);
  // An older page not read yet.
  expect(bubbles([again("2", "1")])).toBe(1);
});

test("where a session went on from its last save is one line, over the first message after it, and the cut it left is not told again", () => {
  const cut = (turnId: string, message: string): TurnSummary => ({
    ...turn(turnId, message, null),
    status: "failed",
    terminal_reason: "worker_gone",
  });
  const wentOn = (id: string, after: string, minute: string) =>
    frame(id, after, minute, {
      event: "system",
      data: {
        type: "system",
        subtype: "continued_from_save",
        saved_at: `2026-11-23T01:0${minute}:00.000Z`,
        after_turn_id: after,
      },
    });
  const shown = (turns: TurnSummary[], events: SessionEventFrame[]) => {
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat state="open" turns={turns} events={events} />
        </WerftProvider>
      </QueryClientProvider>,
    );
    const text = view.container.textContent ?? "";
    const lines = [
      ...view.container.querySelectorAll("[data-slot=session-went-on]"),
    ].map((line) => line.textContent);
    view.unmount();
    return { text, lines };
  };
  const events = [wentOn("1", "2", "2")];
  const before = [turn("1", "처음 일", null), cut("2", "끊긴 일")];
  const after = shown([...before, turn("3", "다음 말", null)], events);
  expect(after.lines).toHaveLength(1);
  expect(after.lines[0]).toMatch(/에 저장한 때부터 이어 감$/);
  const at = ["끊긴 일", "에 저장한 때부터 이어 감", "다음 말"].map((word) =>
    after.text.indexOf(word),
  );
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(after.text).not.toContain("끊겼습니다");
  // Cut off again on the turn that went on: each has its line.
  expect(
    shown(
      [...before, cut("3", "또 끊긴 일"), turn("4", "다음 말", null)],
      [...events, wentOn("2", "3", "3")],
    ).lines,
  ).toHaveLength(2);
  // With no message after it yet, the note over the composer says it.
  expect(shown(before, events).lines).toEqual([]);
  // One that went on from nowhere still says it was cut off.
  expect(shown(before, []).text).toContain("끊겼습니다");
});

test("in a session handed work, that line is over the words of the other agent's that came after it", () => {
  const word = (id: string, kind: "request" | "answer", minute: number) => ({
    kind: "exchanged" as const,
    id,
    at: `2026-11-23T01:0${minute}:00.000Z`,
    message: { kind } as HandoffMessageView,
  });
  const save = { after: 1, savedAt: "2026-11-23T01:01:00.000Z" };
  expect(
    withRestarts(
      [word("asked", "request", 1), word("answered", "answer", 3)],
      [],
      [{ ...save, at: "2026-11-23T01:02:00.000Z" }],
    ).map(({ id }) => id),
  ).toEqual(["asked", "went_on:1", "answered"]);
});

describe("SessionChat's reminder lines", () => {
  function chat(
    events: SessionEventFrame[],
    onTurnOff?: (attemptId: string | null) => void,
  ) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={CLIENT}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={events}
            state="open"
            {...(onTurnOff ? { onTurnOff } : {})}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
  }
  const WOKEN = [
    wakeup("2", "a1", "2", { subtype: "wakeup_set", at: DUE }),
    wakeup("3", "a1", "3", { subtype: "wakeup_fired", at: DUE }),
    said("4", "a1", "3", "PR #482 아직 리뷰 전이에요"),
    wakeup("5", "a1", "4", { subtype: "wakeup_set", at: LATER_DUE }),
  ];

  test("heads the woken answer with the word alone, beside its time, and no cost", () => {
    const view = chat(WOKEN);
    const answer = view
      .getByText("PR #482 아직 리뷰 전이에요")
      .closest("[data-slot='chat-message']");
    expect(answer?.querySelector("header")?.textContent).toBe(
      "에이전트10:03리마인드",
    );
    expect(answer?.textContent).not.toMatch(/\$|USD|비용/);
    view.unmount();
  });

  test("names the turn-off button by the line's time and keeps focus on the line", async () => {
    const onTurnOff = mock();
    const view = chat(WOKEN, onTurnOff);
    // Only the newest wakeup still set offers it.
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["끄기"]);
    const button = view.getByRole("button", {
      name: "10:30 리마인드 끄기",
    });
    await act(async () => button.focus());
    const user = await setupUser();
    await user.keyboard("{Enter}");
    expect(onTurnOff).toHaveBeenCalledTimes(1);
    expect(onTurnOff).toHaveBeenCalledWith("a1");
    expect(view.queryByRole("button")).toBeNull();
    expect(document.activeElement?.textContent).toBe("다음 리마인드 10:30");
    view.unmount();
  });

  test("offers no button without the way to turn reminders off", () => {
    const view = chat(WOKEN);
    expect(view.getByText("다음 리마인드 10:30")).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
    view.unmount();
  });

  test("says why a reminder paused", () => {
    const view = chat([
      wakeup("2", "a1", "2", {
        subtype: "wakeup_dropped",
        reason: "turned_off",
        at: DUE,
      }),
    ]);
    expect(
      view.getByText(
        "리마인드 멈춤 · 리마인드를 꺼서 10:20의 다시 확인을 하지 못했습니다. 이어서 보려면 메시지를 보내 주세요.",
      ),
    ).toBeTruthy();
    view.unmount();
  });
});
