import { describe, expect, test } from "bun:test";
import type { TurnSummary } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { SessionEventFrame } from "../sessions.ts";

await setupDom();
// After setupDom: session-chat loads @werft-ai/ui, whose Radix decides at
// import time whether a DOM exists, for every later file in the run too.
const { chatItems, destinationOf } = await import("./session-chat.tsx");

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
  slack_permalink: null,
  slack_channel: null,
  source_deleted_at,
  terminal_reason: null,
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

const shape = (items: ReturnType<typeof chatItems>) =>
  items.map((item) =>
    item.kind === "user"
      ? ["user", item.turn.message, item.turn.source_deleted_at]
      : item.kind === "reply"
        ? ["reply", item.text, item.withheld ?? false]
        : item.kind === "notice"
          ? ["notice", item.text]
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
      ["reply", "", false],
      ["user", "Follow-up", null],
    ]);
    expect(items[2]).toMatchObject({ error: true, ownershipLost: "1" });
    expect(items.filter((item) => "ownershipLost" in item)).toHaveLength(1);
  });

  test("each cut-off reason is marked apart: the lost lease, the gone worker, the emergency stop", () => {
    const marks = (terminal_reason: string) => {
      const [, cut] = chatItems(
        [],
        [
          {
            ...turn("1", "Run the ten steps", null),
            status: "failed",
            terminal_reason,
            ended_at: "2026-11-23T01:01:30.000Z",
          },
        ],
        () => "",
      );
      return cut;
    };
    expect(marks("worker_ownership_lost")).toMatchObject({
      ownershipLost: "1",
      workerGone: false,
      emergencyStopped: false,
    });
    expect(marks("worker_gone")).toMatchObject({
      ownershipLost: "1",
      workerGone: true,
      emergencyStopped: false,
    });
    expect(marks("emergency_stopped")).toMatchObject({
      ownershipLost: "1",
      workerGone: false,
      emergencyStopped: true,
    });
    // Cut off like the others, so it carries the same action to go on.
    expect(marks("storage_unavailable")).toMatchObject({
      ownershipLost: "1",
      workerGone: false,
      emergencyStopped: false,
    });
  });

  test("a reason with words of its own reads in them; a lost lease has none", () => {
    const words = (terminal_reason: string) => {
      const [, cut] = chatItems(
        [],
        [
          {
            ...turn("1", "Run the ten steps", null),
            status: "failed",
            terminal_reason,
            ended_at: "2026-11-23T01:01:30.000Z",
          },
        ],
        () => "",
      );
      return cut?.kind === "reply" ? cut.cutOffWords : null;
    };
    expect(words("storage_unavailable")).toBe(
      "session.event.storageUnavailable",
    );
    expect(words("worker_gone")).toBe("session.event.workerGone");
    expect(words("worker_ownership_lost")).toBeUndefined();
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
      ["reply", "", false],
      ["user", "Follow-up", null],
    ]);
    expect(items[2]).toMatchObject({
      error: true,
      workspaceQuotaExceeded: true,
    });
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
      ],
      [],
      format,
    );
    expect(shape(items)).toEqual([
      ["notice", "session.event.backgroundTasksStopped.seatHandover(npm, tsc)"],
      ["notice", "session.event.backgroundTasksStopped(sleep)"],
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

  test("a park and an expiry are each a notice line; a lost wait is none", () => {
    expect(
      chatItems(
        [waited("5", "parked"), waited("6", "lost"), waited("7", "expired")],
        [],
        (part) => part.key,
      ),
    ).toMatchObject([
      { kind: "notice", id: "5", text: "session.event.inputWaitParked" },
      { kind: "notice", id: "7", text: "session.event.inputWaitExpired" },
    ]);
  });
});

describe("chatItems for a pause for heavy token use (T14)", () => {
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

  test("is one notice line, marked for the way to name an admin", () => {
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

describe("SessionChat's sides for a person's instruction", async () => {
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { WerftProvider } = await import("../provider.tsx");
  const { SessionChat } = await import("./session-chat.tsx");
  const VIEWER = "0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f50";
  const OTHER = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

  const render = (
    created_by: TurnSummary["created_by"],
    viewerUserId: string | undefined,
    permalink: string | null = null,
    channel: TurnSummary["channel"] = "slack",
  ) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider
          client={{} as never}
          locale="ko"
          renderLink={({ children }) => <a href="/">{children}</a>}
        >
          <SessionChat
            events={[]}
            state="open"
            turns={[
              {
                ...turn("1", "결제 점검해줘", null),
                created_by,
                channel,
                slack_permalink: permalink,
              },
            ]}
            viewerUserId={viewerUserId}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );

  const person = (user_id: string) => ({ user_id, display_name: "김도현" });

  test("the viewer's own turn is on the right, with no channel", () => {
    const html = render(person(VIEWER), VIEWER);
    expect(html).toContain('data-side="self"');
    expect(html).not.toContain("Slack");
  });

  test("another person's turn is on the left with their name and channel", () => {
    const html = render(person(OTHER), VIEWER);
    expect(html).toContain('data-side="other"');
    expect(html).toContain("김도현");
    expect(html).toContain("Slack");
  });

  test("an unknown viewer claims no turn", () => {
    expect(render(person(VIEWER), undefined)).toContain('data-side="other"');
  });

  test("a turn with no recorded sender is not the viewer's", () => {
    const html = render(null, VIEWER);
    expect(html).toContain('data-side="other"');
    expect(html).toContain("Slack");
  });

  test("no viewer and no recorded sender do not match each other", () => {
    expect(render(null, undefined)).toContain('data-side="other"');
  });

  test("another person's turn with no channel names no source", () => {
    const html = render(person(OTHER), VIEWER, null, null);
    expect(html).toContain('data-side="other"');
    expect(html).not.toContain("session.channel");
    expect(html).not.toContain("Slack");
  });
});
