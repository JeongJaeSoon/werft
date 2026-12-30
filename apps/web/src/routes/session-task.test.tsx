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

describe("a task's closing rules and closed reason", () => {
  test("an open task shows when its workspace is set aside, from what, and its own rules", async () => {
    show({
      task: {
        ...open,
        closing: {
          event_rules: true,
          idle_days: 10,
          quiet_after_limit_days: 3,
        },
      },
    });
    const box = await screen.findByRole("region", { name: "종료 조건" });
    expect(box.textContent).toContain(
      "마지막 활동 기준으로 12월 13일 15:00쯤 작업 공간을 내려 둡니다.",
    );
    // The task's own days, not today's defaults.
    expect(box.textContent).toContain(
      "활동 없이 10일이 지나면 작업 공간을 내려 둡니다.",
    );
    // Set aside, it stays open; a resume with no input sets it aside again.
    expect(box.textContent).toContain(
      "내려 둔 작업도 닫히지 않고, 다음 입력 때 몇 초 안에 작업 공간을 되살립니다. 다시 시작한 뒤 입력이 없으면 작업 공간은 다시 내려 둡니다.",
    );
    expect(box.textContent).not.toContain("쯤 닫힙니다");
    expect(box.textContent).toContain("상한 40턴·2시간 · 지금 12턴·35분");
    expect(box.textContent).toContain(
      "작업이 된 뒤에 PR이 병합되면, 또는 병합되지 않고 닫혀 열린 PR이 없으면 함께 닫힙니다.",
    );
    // Short of its limits, the quiet rule does not apply yet.
    expect(box.textContent).not.toContain("상한에 닿아서");
  });

  test("past its limits the quiet rule shows; with event rules off, no pull request line", async () => {
    show({
      task: {
        ...open,
        closing: { ...open.closing, event_rules: false },
        turns: 40,
        limits_reached: true,
        estimated_close_rule: "quiet_after_limit",
      },
    });
    const box = await screen.findByRole("region", { name: "종료 조건" });
    expect(box.textContent).toContain(
      "상한에 닿아서, 활동 없이 7일이 지나면 작업 공간을 내려 둡니다.",
    );
    expect(box.textContent).not.toContain("PR이");
  });

  test("waiting on a recovery decision, it closes on its date, with no set-aside lines; past its limits the quiet rule is left out", async () => {
    show({
      admission_state: "recovery_required",
      task: { ...open, turns: 40, limits_reached: true },
    });
    const box = await screen.findByRole("region", { name: "종료 조건" });
    expect(box.textContent).toContain(
      "마지막 활동 기준으로 12월 13일 15:00쯤 닫힙니다.",
    );
    expect(box.textContent).toContain("활동 없이 14일이 지나면 닫힙니다.");
    expect(box.textContent).not.toContain("내려 둡니다");
    expect(box.textContent).not.toContain("내려 둔 작업");
    expect(box.textContent).not.toContain("상한에 닿아서");
  });

  test.each([9, 3])(
    "past its limits with %d quiet days against 3 idle days, the quiet rule is left out",
    async (quiet) => {
      show({
        task: {
          ...open,
          closing: {
            ...open.closing,
            idle_days: 3,
            quiet_after_limit_days: quiet,
          },
          turns: 40,
          limits_reached: true,
        },
      });
      const box = await screen.findByRole("region", { name: "종료 조건" });
      expect(box.textContent).toContain(
        "활동 없이 3일이 지나면 작업 공간을 내려 둡니다.",
      );
      expect(box.textContent).not.toContain("상한에 닿아서");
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
    expect(screen.queryByRole("region", { name: "닫힌 이유" })).toBeNull();
  });

  test("with no estimate the rules show without a date", async () => {
    show({
      admission_state: "recovery_required",
      task: { ...open, estimated_close_at: null, estimated_close_rule: null },
    });
    const box = await screen.findByRole("region", { name: "종료 조건" });
    expect(box.textContent).not.toContain("쯤");
    expect(box.textContent).toContain("활동 없이 14일이 지나면 닫힙니다.");
  });

  test("a task set aside, its estimate null, shows its rules and how it comes back, with no date", async () => {
    show({
      admission_state: "active",
      task: { ...open, estimated_close_at: null, estimated_close_rule: null },
    });
    const box = await screen.findByRole("region", { name: "종료 조건" });
    expect(box.textContent).not.toContain("쯤");
    expect(box.textContent).toContain(
      "활동 없이 14일이 지나면 작업 공간을 내려 둡니다.",
    );
    expect(box.textContent).toContain(
      "다음 입력 때 몇 초 안에 작업 공간을 되살립니다.",
    );
  });

  test.each([
    [
      "completed",
      "pull_request_event",
      // "세션을 닫음" above it says as much.
      null,
      "PR이 병합되어 닫혔습니다.",
    ],
    [
      "cancelled",
      "pull_request_event",
      "작업을 취소했습니다.",
      "PR이 병합되지 않고 닫혀서 닫혔습니다.",
    ],
    [
      "abandoned",
      "idle_rule",
      "오랫동안 활동이 없어 작업을 닫았습니다.",
      "닫는 조건에 따라 저절로 닫혔습니다.",
    ],
    [
      "cancelled",
      "requester",
      "작업을 취소했습니다.",
      "사람이 직접 닫았습니다.",
    ],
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
      expect(finished.textContent).toContain("세션을 닫음");
      expect(finished.nextElementSibling?.textContent ?? null).toBe(
        [line, byLine].filter((part) => part !== null).join(" ") || null,
      );
      expect(screen.queryByRole("region", { name: "닫힌 이유" })).toBeNull();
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
    const box = await screen.findByRole("region", { name: "닫힌 이유" });
    expect(box.textContent).toBe(
      "작업이 실패로 닫혔습니다.운영자가 닫았습니다.",
    );
  });

  test("above the chat an open task says only what changes soon: its workspace within a day, or its conversation's deletion", async () => {
    const soon = () => screen.queryByRole("region", { name: "곧 바뀌는 것" });
    const at = (hours: number) =>
      new Date(Date.now() + hours * 3_600_000).toISOString();
    const shown = async (session: Partial<SessionDetail>) => {
      show(session, "");
      await screen.findByRole("tab", { name: "상세" });
      const words = soon()?.textContent ?? null;
      cleanup();
      return words;
    };
    expect(
      await shown({ task: { ...open, estimated_close_at: at(48) } }),
    ).toBeNull();
    expect(
      await shown({ task: { ...open, estimated_close_at: at(23) } }),
    ).toContain("쯤 작업 공간을 내려 둡니다.");
    expect(await shown({ deleted_after: null })).toBeNull();
  });

  test.each([
    [
      "ko",
      "이 세션을 오래 쓰지 않아, 12월 31일 12:00 이후에 세션과 대화 기록이 지워집니다.",
      "그 전에 이 세션에 메시지를 보내면 지워지지 않고",
      "그 전에 이 세션의 Slack 스레드에 글을 쓰면 지워지지 않고",
      "닫힌 세션에는 메시지를 보낼 수 없으니",
    ],
    [
      "en",
      "It and its conversation are deleted after Dec 31, 12:00.",
      "Send it a message before then to keep it.",
      "Write in its Slack thread before then to keep it.",
      "A closed session takes no messages",
    ],
    [
      "ja",
      "12月31日 12:00 を過ぎるとセッションと会話の記録が削除されます。",
      "それまでにこのセッションにメッセージを送ると削除されず",
      "それまでにこのセッションの Slack スレッドに書き込むと削除されず",
      "閉じたセッションにはメッセージを送れないため",
    ],
  ] as const)(
    "%s: a session to be deleted says the date and what keeps it, alone where its workspace goes too",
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
      const soon = new Date(Date.now() + 3_600_000).toISOString();
      const open_ = await told({ task: { ...open, estimated_close_at: soon } });
      expect(open_).toContain(message);
      expect(open_).not.toContain(
        sessionTask[locale]["session.task.soon.workspace"].split("{at}")[1],
      );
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
      "작업이 닫혔습니다.PR이 병합되어 닫혔습니다.",
    ],
    [
      "waiting on a recovery decision, on its time rules",
      "abandoned",
      "idle_rule",
      "오랫동안 활동이 없어 작업을 닫았습니다.닫는 조건에 따라 저절로 닫혔습니다.",
    ],
  ] as const)(
    "a task closed %s reads as failed in the head, and only as closed below it",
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
      const box = await screen.findByRole("region", { name: "닫힌 이유" });
      expect(box.textContent).toBe(line);
      const head = (await screen.findByRole("heading", { level: 1 })).closest(
        "header",
      );
      expect(head?.textContent).toContain("실패");
      expect(head?.textContent).not.toContain("마침");
      expect(head?.textContent).not.toContain("보관됨");
      expect(
        document.querySelector("[data-slot=session-finished]")?.textContent,
      ).toMatch(/^세션을 닫음 · /);
    },
  );

  test("a session that is no task, or from a server before the field, shows neither", async () => {
    for (const task of [null, undefined]) {
      show(task === null ? { task } : {});
      await screen.findByRole("heading", {
        name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
      });
      expect(screen.queryByRole("region", { name: "종료 조건" })).toBeNull();
      expect(screen.queryByRole("region", { name: "닫힌 이유" })).toBeNull();
    }
  });
});
