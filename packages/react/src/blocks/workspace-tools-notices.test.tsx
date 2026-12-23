import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type SessionDetail,
  type TurnSummary,
  WORKSPACE_TOOLS_NOTICES,
  WORKSPACE_TOOLS_SKIPPED_REASONS,
} from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { SessionEventFrame } from "../sessions.ts";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { SessionChat } = await import("./session-chat.tsx");
const { SessionRecord } = await import("./session-record.tsx");

const ENDED = "2026-12-19T01:01:00.000Z";

const turnWith = (patch: Record<string, unknown>) =>
  ({
    turn_id: "1",
    message: "티켓 만들어줘",
    channel: "slack",
    created_by: { user_id: "u1", display_name: "김도현" },
    terminal_reason: null,
    created_at: "2026-12-19T01:00:00.000Z",
    started_at: "2026-12-19T01:00:00.000Z",
    ended_at: ENDED,
    ...patch,
  }) as TurnSummary;

const REPLY: SessionEventFrame = {
  id: "1",
  turnId: "1",
  attemptId: null,
  occurredAt: "2026-12-19T01:00:30.000Z",
  payload: {
    event: "message",
    data: { type: "assistant", content: [{ type: "text", text: "답입니다" }] },
  } as SessionEventFrame["payload"],
};

function shown(patch: Record<string, unknown>, locale: "ko" | "en" | "ja") {
  const turns = [turnWith(patch)];
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={{} as never}
        locale={locale}
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <div data-part="chat">
          <SessionChat events={[REPLY]} state="open" turns={turns} />
        </div>
        <div data-part="record">
          <SessionRecord
            session={
              { status: "idle", admission_state: "active" } as SessionDetail
            }
            events={[REPLY]}
            turns={turns}
            requests={[]}
            now={Date.parse("2026-12-19T03:00:00.000Z")}
          />
        </div>
      </WerftProvider>
    </QueryClientProvider>,
  );
  const text = (part: string) =>
    container.querySelector(`[data-part=${part}]`)?.textContent ?? "";
  return { chat: text("chat"), record: text("record") };
}

describe("a turn that left the workspace's tools unused", () => {
  test("says why once under its answer, in the chat and in the record, in the words Slack uses", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      for (const reason of WORKSPACE_TOOLS_SKIPPED_REASONS) {
        const { chat, record } = shown(
          { workspace_tools_skipped: reason },
          locale,
        );
        const line = WORKSPACE_TOOLS_NOTICES[locale][reason];
        expect(chat.split(line)).toHaveLength(2);
        expect(record.split(line)).toHaveLength(2);
        expect(chat.indexOf(line)).toBeGreaterThan(chat.indexOf("답입니다"));
      }
    }
  });

  test("a turn without a reason, one still running, and a reason this console does not know say nothing", () => {
    const lines = Object.values(WORKSPACE_TOOLS_NOTICES.ko);
    for (const patch of [
      {},
      { workspace_tools_skipped: "requester", ended_at: null },
      { workspace_tools_skipped: "a_later_reason" },
    ]) {
      const { chat, record } = shown(patch, "ko");
      for (const line of lines) {
        expect(chat).not.toContain(line);
        expect(record).not.toContain(line);
      }
      expect(chat).not.toContain("undefined");
    }
  });
});
