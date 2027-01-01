import { describe, expect, test } from "bun:test";
import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import {
  sessionTaskEn,
  sessionTaskJa,
  sessionTaskKo,
} from "../i18n/session-task.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "4c2e8f1a-7b3d-4e9a-8c1f-2d6b5a9e0f13";
const AT = "2026-11-29T06:00:00.000Z";

const detail = {
  id: SESSION_ID,
  revision: 3,
  admission_state: "paused",
  status: "idle",
  runtime: null,
  repository_id: null,
  current_turn_id: "1",
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: null,
  pending_request_count: 0,
  attention: null,
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: null,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: null,
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

const open: SessionTask = {
  closing: { event_rules: true, idle_days: 14, quiet_after_limit_days: 7 },
  limits: { turns: 40, hours: 2 },
  turns: 12,
  worked_ms: 35 * 60_000,
  limits_reached: false,
  last_activity_at: AT,
  estimated_close_at: "2026-12-13T06:00:00.000Z",
  estimated_close_rule: "idle",
  closed_reason: null,
  closed_by: null,
};

const sessionTask = { ko: sessionTaskKo, en: sessionTaskEn, ja: sessionTaskJa };

function show(
  session: Partial<SessionDetail>,
  search = "?tab=info",
  locale: keyof typeof sessionTask = "ko",
) {
  renderAt(
    `/sessions/${SESSION_ID}${search}`,
    {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/connections": () => json(200, { items: [] }),
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, { ...detail, ...session }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [], next_cursor: null }),
      [`GET /v1/sessions/${SESSION_ID}/events`]: (request: Request) =>
        new Promise<Response>((_, reject) =>
          request.signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    },
    locale,
  );
}

const regionText = async (name: string) =>
  (await screen.findByRole("region", { name })).textContent;

describe("where the workspace is", () => {
  const restoreFailed = {
    code: "RESTORE_FAILED",
    reason: "worker_failed",
    failures: 3,
    retry_at: null,
  } as const;
  test.each([
    ["on a worker", { workspace: "on" }, "켜져 있습니다."],
    [
      "at rest",
      { workspace: "saved", admission_state: "active" },
      "저장되어 있습니다. 다시 말하면 이어집니다.",
    ],
    [
      "stopped by a person",
      {
        workspace: "saved",
        admission_state: "paused",
        available_actions: ["resume"],
      },
      "저장되어 있습니다. 다시 시작하면 이어집니다.",
    ],
    [
      "held where words alone do not go on",
      {
        workspace: "saved",
        admission_state: "recovery_required",
        available_actions: ["abandon"],
      },
      "저장되어 있습니다.",
    ],
    [
      "saved and not opened",
      {
        workspace: "saved",
        admission_state: "recovery_required",
        attention: restoreFailed,
      },
      "저장되어 있지만 열지 못했습니다.",
    ],
    [
      "removed with its end",
      { workspace: "gone", admission_state: "closed", status: "stopped" },
      "삭제했습니다. 대화와 결과물은 남아 있습니다.",
    ],
  ] as const)("%s: one line in the details", async (_, session, line) => {
    show(session as Partial<SessionDetail>);
    expect(await regionText("작업 공간")).toBe(`작업 공간${line}`);
  });

  test.each([
    ["before the first worker", { workspace: null }],
    ["from a server before the field", {}],
  ])("%s: no line", async (_, session) => {
    show({ ...session, task: open });
    await regionText("종료 조건");
    expect(screen.queryByRole("region", { name: "작업 공간" })).toBeNull();
  });
});

describe("a task's closing rules and closed reason", () => {
  test.each(["ko", "en", "ja"] as const)(
    "%s: an open task says what ends it, with no date or days, and nothing when no pull request does",
    async (locale) => {
      const name = sessionTask[locale]["session.task.title"];
      show({ workspace: "saved", task: open }, undefined, locale);
      const words = await regionText(name);
      expect(words).toBe(
        name + sessionTask[locale]["session.task.rule.events"],
      );
      expect(words).not.toMatch(/\d/);
      cleanup();
      const quiet = {
        ...open,
        closing: { ...open.closing, event_rules: false },
      };
      show({ workspace: "saved", task: quiet }, undefined, locale);
      await regionText(sessionTask[locale]["session.workspace"]);
      expect(screen.queryByRole("region", { name })).toBeNull();
    },
  );

  test.each([
    ["its date", open, "12월 13일 15:00까지 정하지 않으면 종료됩니다."],
    [
      "nothing with no date",
      { ...open, estimated_close_at: null, estimated_close_rule: null },
      null,
    ],
  ] as const)(
    "waiting on a recovery decision, it says %s in the box where it is decided",
    async (_, task, line) => {
      show(
        {
          admission_state: "recovery_required",
          available_actions: ["start_fresh"],
          task,
        },
        "",
      );
      await screen.findByRole("button", { name: "새로 시작" });
      const box = document.querySelector("[data-slot=recovery-decisions]");
      expect(box?.textContent?.includes("정하지 않으면")).toBe(line !== null);
      if (line) expect(box?.textContent).toContain(line);
    },
  );

  test("a task whose close drains shows neither box", async () => {
    show({
      admission_state: "closing",
      task: { ...open, estimated_close_at: null, estimated_close_rule: null },
    });
    await screen.findByRole("heading", {
      name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
    });
    expect(screen.queryByRole("region", { name: "종료 조건" })).toBeNull();
    expect(screen.queryByRole("region", { name: "종료된 이유" })).toBeNull();
  });

  test.each([
    [
      "completed",
      "pull_request_event",
      // "세션 종료" above it says as much.
      null,
      "PR이 병합되어 종료됐습니다.",
    ],
    [
      "cancelled",
      "pull_request_event",
      "작업을 취소했습니다.",
      "PR이 병합되지 않고 닫혀 종료됐습니다.",
    ],
    [
      "abandoned",
      "idle_rule",
      "오랫동안 아무도 정하지 않아 종료됐습니다.",
      "저절로 종료됐습니다.",
    ],
    ["cancelled", "requester", "작업을 취소했습니다.", "사람이 종료했습니다."],
    ["completed", null, null, null],
  ] as const)(
    "a task closed %s by %s says why under the line that it finished, with no box above the chat",
    async (reason, by, line, byLine) => {
      show({
        admission_state: "closed",
        status: "stopped",
        task: {
          ...open,
          estimated_close_at: null,
          estimated_close_rule: null,
          closed_reason: reason,
          closed_by: by,
        },
      });
      const finished = await waitFor(() => {
        const found = document.querySelector("[data-slot=session-finished]");
        expect(found === null).toBe(false);
        return found as HTMLElement;
      });
      expect(finished.textContent).toContain("세션 종료");
      expect(finished.nextElementSibling?.textContent ?? null).toBe(
        [line, byLine].filter((part) => part !== null).join(" ") || null,
      );
      expect(screen.queryByRole("region", { name: "종료된 이유" })).toBeNull();
      expect(screen.queryByRole("region", { name: "종료 조건" })).toBeNull();
    },
  );

  test("a task closed as failed keeps its box above the chat", async () => {
    show({
      admission_state: "closed",
      status: "stopped",
      task: {
        ...open,
        estimated_close_at: null,
        estimated_close_rule: null,
        closed_reason: "failed",
        closed_by: "operator",
      },
    });
    expect(await regionText("종료된 이유")).toBe(
      "작업을 끝내지 못하고 종료됐습니다.운영자가 종료했습니다.",
    );
  });

  test("above the chat an open task says nothing of its workspace, however near its date", async () => {
    const at = new Date(Date.now() + 23 * 3_600_000).toISOString();
    show(
      { deleted_after: null, task: { ...open, estimated_close_at: at } },
      "",
    );
    await screen.findByRole("tab", { name: "상세" });
    expect(screen.queryByRole("region", { name: "곧 바뀌는 것" })).toBeNull();
  });

  test.each([
    [
      "ko",
      "이 세션을 오래 쓰지 않아 12월 31일 12:00 이후에 숨깁니다. 그 뒤 7일 안에 오너가 다시 보이게 하지 않으면",
      "그 전에 이 세션에 메시지를 보내면 숨기지 않고",
      "그 전에 이 세션의 Slack 스레드에 글을 쓰면 숨기지 않고",
      "종료된 세션에는 메시지를 보낼 수 없으니",
    ],
    [
      "en",
      "so it is hidden after Dec 31, 12:00.",
      "Send it a message before then to keep it.",
      "Write in its Slack thread before then to keep it.",
      "A session that has ended takes no messages",
    ],
    [
      "ja",
      "12月31日 12:00 を過ぎると非表示になります。",
      "それまでにこのセッションにメッセージを送ると非表示にならず",
      "それまでにこのセッションの Slack スレッドに書き込むと非表示にならず",
      "終了したセッションにはメッセージを送れないため",
    ],
  ] as const)(
    "%s: a session to be hidden says the date and what keeps it",
    async (locale, date, message, thread, none) => {
      const name = sessionTask[locale]["session.task.soon"];
      const told = async (session: Partial<SessionDetail>) => {
        show(
          { deleted_after: "2026-12-31T03:00:00.000Z", ...session },
          "",
          locale,
        );
        const boxes = await screen.findAllByRole("region", { name });
        const words = boxes.map((box) => box.textContent);
        cleanup();
        expect(words).toHaveLength(1);
        expect(words[0]).toContain(date);
        return words[0];
      };
      expect(await told({ task: open })).toContain(message);
      const closed = {
        admission_state: "closed",
        status: "stopped",
        task: { ...open, closed_reason: "completed", closed_by: "requester" },
      } as const;
      expect(await told({ ...closed, channel: "slack" })).toContain(thread);
      expect(await told({ ...closed, channel: "web" })).toContain(none);
    },
  );

  test("a session that waits on a recovery decision is not told it is deleted", async () => {
    show(
      {
        admission_state: "recovery_required",
        deleted_after: "2026-12-31T03:00:00.000Z",
      },
      "",
    );
    await screen.findByRole("tab", { name: "상세" });
    expect(screen.queryByRole("region", { name: "곧 바뀌는 것" })).toBeNull();
  });

  test.each([
    [
      "failed, on its pull request's merge",
      "completed",
      "pull_request_event",
      "PR이 병합되어 종료됐습니다.",
    ],
    [
      "waiting on a recovery decision, on its time rules",
      "abandoned",
      "idle_rule",
      "오랫동안 아무도 정하지 않아 종료됐습니다.저절로 종료됐습니다.",
    ],
  ] as const)(
    "a task closed %s reads as ended and unfinished in the head, and only as closed below it",
    async (_was, reason, by, line) => {
      show({
        admission_state: "closed",
        status: "stopped",
        closed_unfinished: true,
        task: {
          ...open,
          estimated_close_at: null,
          estimated_close_rule: null,
          closed_reason: reason,
          closed_by: by,
        },
      });
      const box = await screen.findByRole("region", { name: "종료된 이유" });
      expect(box.textContent).toBe(line);
      const head = (await screen.findByRole("heading", { level: 1 })).closest(
        "header",
      );
      expect(head?.textContent).toContain("종료됨끝내지 못함");
      expect(
        document.querySelector("[data-slot=session-finished]")?.textContent,
      ).toMatch(/^세션 종료 · /);
    },
  );

  test("a session that is no task, or from a server before the field, shows neither", async () => {
    for (const task of [null, undefined]) {
      show(task === null ? { task } : {});
      await screen.findByRole("heading", {
        name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
      });
      expect(screen.queryByRole("region", { name: "종료 조건" })).toBeNull();
      expect(screen.queryByRole("region", { name: "종료된 이유" })).toBeNull();
    }
  });
});
