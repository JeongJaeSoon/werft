import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import type { SessionSummary } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { AgentSessionRowMessages } from "./agent-session-row.tsx";

// The relative and exact times below read in this zone at this instant.
const zone = process.env.TZ;
process.env.TZ = "Asia/Tokyo";
setSystemTime(new Date("2026-10-03T00:00:00.000Z"));
afterAll(() => {
  setSystemTime();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { AgentSessionRow } = await import("./agent-session-row.tsx");
const { GridTable } = await import("@werft-ai/ui");

const AGENT_ID = "00000000-0000-4000-8000-0000000000a1";
const session = (id: string, rest: Partial<SessionSummary>) =>
  ({
    id,
    title: null,
    agent: {
      id: AGENT_ID,
      name: "agent",
      release_version_no: 2,
      release_label: "2026-10-30_14:30:28",
    },
    created_by: null,
    channel: "web",
    revision: 1,
    admission_state: "active",
    status: "idle",
    runtime: null,
    repository_id: null,
    current_turn_id: null,
    queued_turn_count: 0,
    model: "model-default",
    last_event_at: null,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    ...rest,
  }) as SessionSummary;

// The words apps/web passes in Korean.
const MESSAGES: AgentSessionRowMessages = {
  open: (name) => `세션 열기: ${name}`,
  titleDeleted: "Slack에서 삭제됨",
  status: (status) =>
    ({ running: "진행 중", idle: "쉬는 중", cut_off: "하던 일이 끊김" })[
      status as string
    ] ?? status,
  wait: (reason) =>
    reason === "waiting_for_slot" ? "작업 자리를 기다리는 중" : undefined,
  statusAxis: "작업 상태",
  admission: (state) =>
    ({ active: "열림", paused: "일시 정지됨" })[state as string] ?? state,
  admissionAxis: "세션 상태",
  release: "릴리스",
  none: "없음",
  lastEvent: "최근 이벤트",
  created: "만든 시각",
};

/** The row as apps/web's agent overview draws it, popover ids left out. */
function drawn(row: SessionSummary): string {
  const { container, unmount } = render(
    <GridTable
      aria-label="최근 세션"
      columns="1fr"
      narrowAt={640}
      narrowColumns="1fr"
    >
      <AgentSessionRow
        session={row}
        locale="ko"
        messages={MESSAGES}
        renderLink={({ children, ...link }) => (
          <a {...link} href={`/sessions/${row.id}`}>
            {children}
          </a>
        )}
      />
    </GridTable>,
  );
  const html =
    container
      .querySelector('[data-slot="grid-table-row"]')
      ?.outerHTML.replace(/_r_[0-9a-z]+_/g, "ID") ?? "";
  unmount();
  return html;
}

const ROW = (status: string) =>
  `<div role="row" data-slot="grid-table-row" class="relative grid grid-cols-subgrid items-center gap-4 border-b px-[var(--werft-row-padding-x)] last:rounded-b-card last:border-b-0 min-h-[var(--werft-row-min-height)] py-[var(--werft-grid-row-padding-y)] text-control has-[[data-slot=grid-table-row-opener]]:cursor-pointer has-[[data-slot=grid-table-row-opener]]:hover:bg-hover" data-status="${status}">`;
const TITLE_CELL =
  '<div role="cell" data-slot="grid-table-cell" data-align="start" data-lines="true" class="flex min-w-0 flex-col items-start gap-[var(--werft-row-line-gap)] leading-5 [&amp;>:not([data-slot=grid-table-row-opener])]:max-w-full [&amp;>:not([data-slot=grid-table-row-opener])]:[overflow-wrap:anywhere] [&amp;>:not([data-slot=grid-table-row-opener])~*]:truncate [&amp;>:not([data-slot=grid-table-row-opener])~*]:leading-4">';
const OPENER = (name: string, id: string) =>
  `<a aria-label="세션 열기: ${name}" title="${id}" class="absolute inset-0 z-0 cursor-pointer rounded-none border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 absolute inset-0 z-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2" data-slot="grid-table-row-opener" href="/sessions/${id}"></a>`;
const CELL =
  '<div role="cell" data-slot="grid-table-cell" data-align="start" class="flex min-w-0 items-center gap-2">';
const NARROW_HIDDEN =
  'data-hide-narrow="true" class="flex min-w-0 items-center gap-2 [@container(max-width:640px)]:hidden';
const ACTIVE = `<div role="cell" data-slot="grid-table-cell" data-align="start" ${NARROW_HIDDEN}"><span class="werft-status whitespace-nowrap" data-axis="admission" data-state="active" data-tone="positive"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-square werft-status__icon" aria-hidden="true" focusable="false"><rect width="18" height="18" x="3" y="3" rx="2"></rect></svg><span class="werft-visually-hidden">세션 상태: </span><span class="werft-status__text">열림</span></span></div>`;
const RELEASE = (value: string) =>
  `<div role="cell" data-slot="grid-table-cell" data-align="start" ${NARROW_HIDDEN} text-muted-foreground"><span class="sr-only">릴리스: </span>${value}</div>`;
const TIME = (label: string, at: string, shown: string, exact: string) =>
  `<div role="cell" data-slot="grid-table-cell" data-align="start" class="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-caption text-muted-foreground"><span class="sr-only">${label} </span><time datetime="${at}" tabindex="0" class="rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 relative truncate focus-visible:-outline-offset-2!" aria-describedby="ID" type="button" aria-haspopup="false" data-state="closed" data-slot="popover-trigger">${shown}</time><span id="ID" hidden="">${exact}</span></div>`;
const CREATED = TIME(
  "만든 시각",
  "2026-10-01T00:00:00.000Z",
  "10/1",
  "2026년 10월 1일 09:00:00 GMT+9",
);
const DOT =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-circle-small werft-status__icon" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="6"></circle></svg>';
const STATUS = (state: string, tone: string, icon: string, text: string) =>
  `${CELL}<span class="werft-status" data-axis="session" data-state="${state}" data-tone="${tone}">${icon}<span class="werft-visually-hidden">작업 상태: </span><span class="werft-status__text">${text}</span></span></div>`;

// Each row's markup as apps/web drew it before the row moved here, read
// from the agent overview's recent sessions table.
describe("AgentSessionRow", () => {
  test("제목이 있는 세션: 제목과 짧은 id, 릴리스 이름, 최근 이벤트", () => {
    const id = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
    expect(
      drawn(
        session(id, {
          title: "배포 점검",
          status: "running",
          last_event_at: "2026-10-02T00:00:00.000Z",
        }),
      ),
    ).toBe(
      `${ROW("running")}${TITLE_CELL}${OPENER("배포 점검", id)}<span class="max-w-full truncate font-medium text-link" title="배포 점검">배포 점검</span><code data-slot="code" class="font-mono font-normal text-caption text-muted-foreground">0f8b6a52</code></div>${STATUS("running", "progress", '<span class="werft-status__spinner" data-animated="true" aria-hidden="true"></span>', "진행 중")}${ACTIVE}${RELEASE("10월 30일 14:30")}${TIME("최근 이벤트", "2026-10-02T00:00:00.000Z", "어제 09:00", "2026년 10월 2일 09:00:00 GMT+9")}</div>`,
    );
  });

  test("이름 없는 릴리스는 버전 번호를 말하지 않고 칸을 비우고, 제목 없는 세션은 짧은 id로", () => {
    const id = "1a2b3c4d-3d1e-4c7a-9b2f-5e6d7c8a9b02";
    expect(
      drawn(
        session(id, {
          admission_state: "paused",
          agent: {
            id: AGENT_ID,
            name: "agent",
            release_version_no: 2,
            release_label: null,
          },
        } as Partial<SessionSummary>),
      ),
    ).toBe(
      `${ROW("idle")}${TITLE_CELL}${OPENER("1a2b3c4d", id)}<span class="max-w-full truncate font-medium text-link" title="${id}">1a2b3c4d</span></div>${STATUS("idle", "neutral", DOT, "쉬는 중")}<div role="cell" data-slot="grid-table-cell" data-align="start" ${NARROW_HIDDEN}"><span class="werft-status whitespace-nowrap" data-axis="admission" data-state="paused" data-tone="caution"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-square werft-status__icon" aria-hidden="true" focusable="false"><rect width="18" height="18" x="3" y="3" rx="2"></rect></svg><span class="werft-visually-hidden">세션 상태: </span><span class="werft-status__text">일시 정지됨</span></span></div><div role="cell" data-slot="grid-table-cell" data-align="start" ${NARROW_HIDDEN} text-muted-foreground"></div>${CREATED}</div>`,
    );
  });

  test("a session whose last turn was cut off waits for someone to write again", () => {
    const id = "2b3c4d5e-3d1e-4c7a-9b2f-5e6d7c8a9b03";
    expect(
      drawn(session(id, { status: "idle", last_turn_cut_off: true })),
    ).toBe(
      `${ROW("idle")}${TITLE_CELL}${OPENER("2b3c4d5e", id)}<span class="max-w-full truncate font-medium text-link" title="${id}">2b3c4d5e</span></div>${STATUS("cut_off", "attention", DOT, "하던 일이 끊김")}${ACTIVE}${RELEASE("10월 30일 14:30")}${CREATED}</div>`,
    );
  });

  test("원본에서 지운 제목과 릴리스 없는 세션", () => {
    const id = "3c4d5e6f-3d1e-4c7a-9b2f-5e6d7c8a9b04";
    expect(
      drawn(
        session(id, {
          title_deleted_at: "2026-10-01T01:00:00.000Z",
          agent: null,
        }),
      ),
    ).toBe(
      `${ROW("idle")}${TITLE_CELL}${OPENER("Slack에서 삭제됨", id)}<span class="max-w-full truncate font-medium text-link" title="Slack에서 삭제됨">Slack에서 삭제됨</span><code data-slot="code" class="font-mono font-normal text-caption text-muted-foreground">3c4d5e6f</code></div>${STATUS("idle", "neutral", DOT, "쉬는 중")}${ACTIVE}${RELEASE("없음")}${CREATED}</div>`,
    );
  });

  test("오래 기다리는 세션은 기다리는 까닭을 상태 자리에", () => {
    const id = "4d5e6f70-3d1e-4c7a-9b2f-5e6d7c8a9b05";
    expect(
      drawn(
        session(id, {
          status: "queued",
          wait_reason: "waiting_for_slot",
          waiting_since: "2026-10-01T00:00:00.000Z",
        }),
      ),
    ).toBe(
      `${ROW("queued")}${TITLE_CELL}${OPENER("4d5e6f70", id)}<span class="max-w-full truncate font-medium text-link" title="${id}">4d5e6f70</span></div>${STATUS("queued", "neutral", DOT, "작업 자리를 기다리는 중")}${ACTIVE}${RELEASE("10월 30일 14:30")}${CREATED}</div>`,
    );
  });
});
