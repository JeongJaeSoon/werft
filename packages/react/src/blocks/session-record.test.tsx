import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { SessionDetail, TurnSummary } from "@werft-ai/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { WerftProvider } from "../provider.tsx";
import type { SessionEventFrame } from "../sessions.ts";
import { SessionRecord } from "./session-record.tsx";
import type { SessionStep } from "./session-steps.ts";

const NOW = Date.parse("2026-12-20T03:00:00.000Z");
const SET = "2026-12-20T06:00:00.000Z";

function render(
  props: {
    session?: Record<string, unknown>;
    steps?: readonly SessionStep[];
    events?: readonly SessionEventFrame[];
  } = {},
  locale: "ko" | "en" | "ja" = "ko",
) {
  const session = {
    id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
    title: "Weekly report",
    title_deleted_at: null,
    status: "idle",
    task: null,
    wakeup: null,
    agent: { id: "ag1", name: "Werft" },
    ...props.session,
  } as unknown as SessionDetail;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={{} as ApiClient}
        locale={locale}
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        <SessionRecord
          session={session}
          steps={{ steps: props.steps ?? [], focus: null, current: false }}
          events={props.events ?? []}
          now={NOW}
        />
      </WerftProvider>
    </QueryClientProvider>,
  ).replace(/<!-- -->/g, "");
}

const turn = (extra: Partial<TurnSummary>): TurnSummary => ({
  turn_id: "t1",
  session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  status: "completed",
  message: "go",
  channel: "web",
  created_by: null,
  requester: null,
  slack_permalink: null,
  source_deleted_at: null,
  terminal_reason: null,
  prepended_turn_id: null,
  checkpoint_revision: null,
  context: null,
  timing: null,
  created_at: "2026-12-20T01:00:00.000Z",
  started_at: "2026-12-20T01:00:00.000Z",
  ended_at: null,
  ...extra,
});

const stepOf = (
  read: TurnSummary,
  extra: Partial<SessionStep> = {},
): SessionStep => ({
  turn: read,
  number: 1,
  state: "done",
  requests: [],
  toolCalls: 0,
  toolCallsPartial: false,
  ...extra,
});

const notice = (subtype: string, at: string): SessionEventFrame => ({
  id: `evt-${subtype}`,
  occurredAt: "2026-12-20T02:00:00.000Z",
  turnId: "t1",
  attemptId: null,
  payload: { event: "system", data: { type: "system", subtype, at } },
});

/** Every kind of line the log draws. */
const SCENE = {
  session: { status: "stopped" },
  steps: [
    stepOf(
      turn({
        turn_id: "a",
        requester: {
          kind: "routine",
          id: "x",
          auth_method: null,
          carried: false,
        },
        created_at: "2026-12-20T00:00:00.000Z",
      }),
    ),
    stepOf(
      turn({
        turn_id: "b",
        status: "failed",
        ended_at: "2026-12-20T01:10:00.000Z",
      }),
      { state: "failed", toolCalls: 2, number: 2 },
    ),
    stepOf(turn({ turn_id: "c", ended_at: "2026-12-20T01:30:00.000Z" }), {
      number: 3,
      requests: [
        {
          kind: "permission",
          request_id: "p1",
          turn_id: "c",
          attempt_id: "a1",
          created_at: "2026-12-20T02:00:00.000Z",
          expires_at: "2099-01-01T00:00:00.000Z",
          tool: "Bash",
          input: {},
        },
        {
          kind: "question",
          request_id: "q1",
          turn_id: "c",
          attempt_id: "a1",
          created_at: "2026-12-20T02:10:00.000Z",
          expires_at: "2099-01-01T00:00:00.000Z",
          questions: [
            {
              question_id: "q",
              prompt: "Which?",
              options: [],
              multi_select: false,
              allow_free_text: true,
            },
          ],
        },
      ],
    }),
  ],
  events: [
    notice("wakeup_set", SET),
    notice("wakeup_fired", "2026-12-19T06:00:00.000Z"),
  ],
} satisfies Parameters<typeof render>[0];

const lines = (html: string) => html.split("<li").slice(1);
const lineOf = (html: string, icon: string) =>
  lines(html).find((line) => line.includes(`data-icon="${icon}"`)) ?? "";

describe("the log's lines, as the design draws them", () => {
  const html = render({
    ...SCENE,
    session: { ...SCENE.session, wakeup: { state: "next", at: SET } },
  });

  test("each line is a 16px icon column, an 8px gap and a text column", () => {
    for (const line of lines(html)) {
      expect(line).toContain(
        "grid grid-cols-[var(--werft-space-4)_minmax(0,1fr)] gap-x-2 py-1.5",
      );
    }
  });

  test("each icon is 14px, 1.5 thin and quiet, and hidden from a reader", () => {
    for (const line of lines(html)) {
      expect(line).toMatch(
        /<svg[^>]*stroke-width="1\.5"[^>]*class="[^"]*mt-0\.75 size-3\.5 text-muted-foreground"[^>]*data-icon="\w+" aria-hidden="true"/,
      );
    }
  });

  test("a system event wears a grey Badge and the quiet words; a person's line does not", () => {
    const watch = lineOf(html, "eye");
    const message = lineOf(html, "message");
    expect(watch).toMatch(
      /data-slot="badge"[^>]*class="[^"]*border-\(color:--werft-tone-neutral-border\)[^"]*mr-1\.5"/,
    );
    expect(watch).toContain(
      "min-w-0 text-control leading-5 [overflow-wrap:anywhere] text-muted-foreground",
    );
    expect(message).not.toContain('data-slot="badge"');
    expect(message).not.toContain(
      "[overflow-wrap:anywhere] text-muted-foreground",
    );
  });

  test("the line under is 12px and subtle, its state a dot in the quiet colour", () => {
    const watch = lineOf(html, "eye");
    expect(watch).toContain(
      'class="col-start-2 text-caption text-subtle-foreground leading-4"',
    );
    expect(watch).toMatch(
      /data-slot="status-text" data-status="run" class="[^"]*text-muted-foreground"/,
    );
  });

  test("each kind has its icon and its tag", () => {
    const kinds = lines(html).map(
      (line) =>
        `${/data-icon="(\w+)"/.exec(line)?.[1]} ${/data-slot="badge"[^>]*>([^<]*)</.exec(line)?.[1] ?? "-"}`,
    );
    expect([...new Set(kinds)].sort()).toEqual([
      "alert 세션",
      "check 세션",
      "clock 리마인드",
      "eye 지켜보기",
      "help 질문",
      "message -",
      "repeat 루틴",
      "shield 승인",
      "wrench -",
    ]);
  });

  test("a state with no time or person after it ends the line", () => {
    expect(lineOf(html, "check")).toMatch(/끝남<\/span><\/div><\/li>/);
    expect(html).not.toMatch(/ · <\/div>/);
  });
});

describe("the section", () => {
  test("is named by its head, and says so when nothing was logged", () => {
    const html = render();
    const id = /<h2 id="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`aria-labelledby="${id}"`);
    expect(html).toContain('data-slot="session-record"');
    expect(html).toContain(">기록</h2>");
    expect(html).toContain("아직 기록이 없습니다.");
  });

  test.each([
    ["ko", "기록", "오늘", "세션 시작"],
    ["en", "Log", "Today", "Session started"],
    ["ja", "記録", "今日", "セッション開始"],
  ] as const)("reads in %s", (locale, head, today, start) => {
    const html = render({ steps: [stepOf(turn({}))] }, locale);
    expect(html).toContain(`>${head}</h2>`);
    expect(html).toContain(`>${today}</h3>`);
    expect(html).toContain(start);
  });
});
