import { describe, expect, test } from "bun:test";
import type {
  AuthMeResponse,
  ListSessionCleanupsResponse,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../i18n/execution-limits.ts";
import {
  sessionCleanupsEn,
  sessionCleanupsJa,
  sessionCleanupsKo,
} from "../i18n/session-cleanups.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/sessions/cleanups";
const LIST = "GET /v1/workspace/session-cleanups";
const DAY = 86_400_000;

type Item = ListSessionCleanupsResponse["items"][number];
type Counts = ListSessionCleanupsResponse["counts"];

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

/** An owner whose role gives the cleanup's list and restore, as the server's does. */
function cleanupAdmin(): AuthMeResponse {
  const self = me();
  return {
    ...self,
    permissions: [
      ...self.permissions,
      "session.workspace_list",
      "session.cleanup_restore",
    ],
  };
}

function itemOf(fields: Partial<Item> = {}): Item {
  return {
    session_id: crypto.randomUUID(),
    state: "notified",
    title: "릴리스 노트 초안",
    agent_id: null,
    requested_by_user_id: null,
    slack_permalink: null,
    last_used_at: iso(NOW - 24 * DAY),
    notified_at: iso(NOW - DAY),
    delete_after: iso(NOW + 6 * DAY),
    slack_notice: "sent",
    deleted_at: null,
    purge_after: null,
    restorable: false,
    deferred_at: null,
    deferred_reason: null,
    ...fields,
  };
}

const deletedOf = (fields: Partial<Item> = {}) =>
  itemOf({
    state: "deleted",
    deleted_at: iso(NOW - DAY),
    purge_after: iso(NOW + 6 * DAY),
    restorable: true,
    ...fields,
  });

const deferredOf = (fields: Partial<Item> = {}) =>
  itemOf({
    state: "restored",
    deleted_at: iso(NOW - 8 * DAY),
    purge_after: iso(NOW - DAY),
    deferred_at: iso(NOW - DAY),
    deferred_reason: "push_request_undecided",
    ...fields,
  });

const COUNTS: Counts = {
  notified: 0,
  deleted: 0,
  purging: 0,
  purged: 0,
  deferred: 0,
};

/** The three lists as the server answers them, by `state`. */
function server(lists: {
  notified?: () => Item[];
  deleted?: () => Item[];
  deferred?: () => Item[];
  counts?: () => Partial<Counts>;
}) {
  const of = (state: string) =>
    (state === "deleted"
      ? lists.deleted
      : state === "deferred"
        ? lists.deferred
        : lists.notified) ?? (() => []);
  return {
    "GET /v1/auth/me": () => json(200, cleanupAdmin()),
    [LIST]: (request: Request) => {
      const state = new URL(request.url).searchParams.get("state") ?? "";
      return json(200, {
        counts: { ...COUNTS, ...lists.counts?.() },
        items: of(state)(),
        next_cursor: null,
      });
    },
  };
}

const NO_COUNTS = {
  queued: 0,
  running: 0,
  needs_input: 0,
  idle: 0,
  failed: 0,
  stopped: 0,
  cut_off: 0,
};

const list = () =>
  screen.findByRole("list", { name: /곧 삭제할 세션|삭제한 세션|미룬 세션/ });
const tabs = () => screen.findByRole("navigation", { name: "정리 목록" });

describe("설정 › 안 쓰는 세션 정리 › 곧 삭제할 세션", () => {
  test("이 화면의 탭은 줄의 맨 끝이라, 열 때와 수가 도착했을 때 보이는 데까지 스크롤한다", async () => {
    const scrolled: (string | null)[] = [];
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.textContent);
    };
    const counts = Promise.withResolvers<Response>();
    try {
      renderAt(PAGE, {
        ...server({}),
        "GET /v1/sessions/counts": (request: Request) =>
          new URL(request.url).searchParams
            .get("admission_state")
            ?.includes("closed")
            ? json(200, { counts: NO_COUNTS, total: 0 })
            : counts.promise,
      });
      await screen.findByRole("tab", { name: "삭제 예정·삭제됨" });
      expect(scrolled).toEqual(["삭제 예정·삭제됨"]);
      counts.resolve(
        json(200, {
          counts: { ...NO_COUNTS, running: 12 },
          total: 12,
        }),
      );
      await screen.findByRole("tab", { name: /전체.*12/ });
      expect(scrolled).toEqual(["삭제 예정·삭제됨", "삭제 예정·삭제됨"]);
    } finally {
      Element.prototype.scrollIntoView = scroll;
    }
  });

  test("삭제할 날과 Slack 알림 결과를 보이고, 실패하면 이 목록으로만 알렸다고 적는다", async () => {
    const long = "아주 긴 제목 ".repeat(30).trim();
    renderAt(
      PAGE,
      server({
        notified: () => [
          itemOf({ title: long }),
          itemOf({ slack_notice: "failed", title: "실패한 알림" }),
          itemOf({ slack_notice: "no_thread", title: "웹에서 연 세션" }),
          itemOf({ slack_notice: "pending", delete_after: null, title: null }),
        ],
        counts: () => ({ notified: 4 }),
      }),
    );
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]?.textContent).toContain(long);
    expect(rows[0]?.textContent).toContain("Slack 알림 보냄");
    // Both days on one line; the time of day is each one's to tell on hover.
    const days = [...(rows[0]?.querySelectorAll("time") ?? [])];
    expect(days).toHaveLength(2);
    for (const day of days) expect(day.textContent).toMatch(/^\d+월 \d+일$/);
    expect(days[0]?.parentElement === days[1]?.parentElement).toBe(true);
    expect(rows[1]?.textContent).toContain("Slack 알림 실패");
    expect(rows[1]?.textContent).toContain(
      "Slack에 알리지 못해 이 목록으로만 알렸습니다.",
    );
    expect(rows[2]?.textContent).toContain("Slack 스레드 없음");
    // The label says it all: no second sentence.
    expect(rows[2]?.textContent).not.toContain("이 목록으로만 알렸습니다.");
    expect(rows[3]?.textContent).toContain("제목을 볼 수 없는 세션");
    expect(rows[3]?.textContent).toContain(
      "Slack 알림 결과를 확인한 뒤 삭제할 날을 정합니다",
    );
    // A session about to go is still the session: its title opens it.
    within(rows[0] as HTMLElement).getByRole("link", { name: long });
    expect(screen.queryByRole("button", { name: /되살리기/ })).toBe(null);
  });

  test("api가 더한 Slack 알림 값과 프로토타입 이름을 몰라도 화면이 그려지고, 그 줄은 배지만 빠진다", async () => {
    // The console only warns of a value outside the contract, as in production.
    renderAt(
      PAGE,
      server({
        notified: () => [
          itemOf({
            slack_notice: "queued_later" as never,
            title: "새 알림 값",
          }),
          ...["toString", "constructor", "__proto__"].map((name) =>
            itemOf({
              slack_notice: name as never,
              title: `이름 ${name}`,
            }),
          ),
          itemOf({ title: "알던 알림 값" }),
        ],
        counts: () => ({ notified: 5 }),
      }),
      "ko",
      "warn",
    );
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    within(rows[0] as HTMLElement).getByRole("link", { name: "새 알림 값" });
    for (const row of rows.slice(0, 4)) {
      expect(row.textContent).toContain("에 삭제합니다");
      expect(row.textContent).not.toContain("Slack 알림");
    }
    expect(rows[4]?.textContent).toContain("Slack 알림 보냄");
  });

  test("목록이 비면 언제 여기에 보이는지 적는다", async () => {
    renderAt(PAGE, server({}));
    await screen.findByText("곧 삭제할 세션이 없습니다.");
    screen.getByText(
      "쓰지 않은 기간이 정리 기간에 가까워진 세션은 Slack 스레드와 이 목록으로 알리고 여기에 보입니다.",
    );
  });
});

describe("설정 › 안 쓰는 세션 정리 › 삭제한 세션", () => {
  test("되살리기를 누르면 그 세션을 되살리고 목록을 다시 읽는다", async () => {
    const hidden = deletedOf({ title: "삭제한 세션 하나" });
    let deleted = [hidden];
    let failing = true;
    const { api } = renderAt(PAGE, {
      ...server({
        deleted: () => deleted,
        counts: () => ({ deleted: deleted.length }),
      }),
      [`POST /v1/workspace/session-cleanups/${hidden.session_id}/restore`]:
        () => {
          if (failing) return apiError(500, "INTERNAL", "boom");
          deleted = [];
          return json(200, {
            session_id: hidden.session_id,
            state: "restored",
            restored_at: iso(NOW),
          });
        },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("link", { name: /^삭제한 세션/ }));
    const row = within(await list()).getByRole("listitem");
    // Hidden, it reads as not found: the row names it without a link.
    expect(within(row).queryByRole("link", { name: "삭제한 세션 하나" })).toBe(
      null,
    );
    const restore = () =>
      user.click(
        within(row).getByRole("button", { name: "삭제한 세션 하나 되살리기" }),
      );
    await restore();
    await refusalNote();
    failing = false;
    await restore();
    await screen.findByText(
      "세션을 되살렸습니다. 삭제하기 전 상태로 다시 보입니다.",
    );
    await screen.findByText("삭제한 세션이 없습니다.");
    const asked = `/v1/workspace/session-cleanups/${hidden.session_id}/restore`;
    expect(
      api.calls.filter((call) => call.method === "POST").map((c) => c.path),
    ).toEqual([asked, asked]);
  });

  test("되살릴 수 없는 줄은 버튼이 꺼져 있고 까닭을 적으며, 눌러도 요청을 보내지 않는다", async () => {
    const purging = deletedOf({
      state: "purging",
      restorable: false,
      title: "지우는 중",
    });
    const expired = deletedOf({
      restorable: false,
      purge_after: iso(NOW - 60_000),
      title: "기간 지남",
    });
    const { api } = renderAt(
      `${PAGE}?tab=deleted`,
      server({
        deleted: () => [purging, expired],
        counts: () => ({ deleted: 1, purging: 1 }),
      }),
    );
    const user = await setupUser();
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("완전히 삭제하는 중");
    expect(rows[0]?.textContent).toContain(
      "완전히 삭제하는 중이라 되살릴 수 없습니다.",
    );
    expect(rows[1]?.textContent).toContain(
      "되살리기 기간이 지나 되살릴 수 없습니다.",
    );
    for (const [row, title] of [
      [rows[0], "지우는 중"],
      [rows[1], "기간 지남"],
    ] as const) {
      const button = within(row as HTMLElement).getByRole("button", {
        name: `${title} 되살리기`,
      });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.click(button);
    }
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
    // The tab counts every hidden session, those being purged too.
    within(await tabs()).getByRole("link", { name: /삭제한 세션.*2개/ });
  });

  for (const [status, code] of [
    [404, "NOT_FOUND"],
    [409, "REVISION_CONFLICT"],
    [500, "INTERNAL"],
  ] as const)
    test(`되살리기가 거절되고(${code}) 다시 읽은 목록에 그 줄이 없어도 이유는 화면에 남는다`, async () => {
      const hidden = deletedOf({ title: "먼저 되살린 세션" });
      let deleted = [hidden];
      renderAt(`${PAGE}?tab=deleted`, {
        ...server({ deleted: () => deleted }),
        [`POST /v1/workspace/session-cleanups/${hidden.session_id}/restore`]:
          () => {
            deleted = [];
            return apiError(status, code, "x");
          },
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", {
          name: "먼저 되살린 세션 되살리기",
        }),
      );
      await screen.findByText("삭제한 세션이 없습니다.");
      expect(await screen.findByRole("alert")).toBeDefined();
    });

  test("되살리는 사이 더는 되살릴 수 없게 되면 그렇다고 알리고 목록을 다시 읽는다", async () => {
    const hidden = deletedOf({ title: "막 지워지는 세션" });
    let deleted = [hidden];
    renderAt(`${PAGE}?tab=deleted`, {
      ...server({ deleted: () => deleted }),
      [`POST /v1/workspace/session-cleanups/${hidden.session_id}/restore`]:
        () => {
          deleted = [{ ...hidden, state: "purging", restorable: false }];
          return apiError(409, "REQUEST_STALE", "not restorable", false, {
            reason_code: "not_restorable",
            state: "purging",
          });
        },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "막 지워지는 세션 되살리기" }),
    );
    await screen.findByText(
      "이 세션은 더는 되살릴 수 없습니다. 목록을 다시 읽었습니다.",
    );
    await screen.findByText("완전히 삭제하는 중");
    expect(
      screen
        .getByRole("button", { name: "막 지워지는 세션 되살리기" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });
});

describe("설정 › 안 쓰는 세션 정리 › 미룬 세션", () => {
  test("까닭과 미룬 때, 세션으로 가는 링크를 보이고 버튼은 없다", async () => {
    renderAt(
      `${PAGE}?tab=deferred`,
      server({
        deferred: () => [
          deferredOf({ title: "push 기다림" }),
          deferredOf({
            title: "복구 기다림",
            deferred_reason: "recovery_required",
          }),
        ],
        counts: () => ({ notified: 3, deleted: 1, purging: 1, deferred: 2 }),
      }),
    );
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("push 요청 결정 대기");
    expect(rows[0]?.textContent).toContain(
      "결정을 기다리는 push 요청이 있어 정리를 미뤘습니다.",
    );
    expect(rows[0]?.textContent).toContain("에 미룸");
    expect(rows[1]?.textContent).toContain("복구 결정 대기");
    expect(rows[1]?.textContent).toContain(
      "복구 결정을 기다리고 있어 정리를 미뤘습니다.",
    );
    within(rows[0] as HTMLElement).getByRole("link", { name: "push 기다림" });
    expect(screen.queryByRole("button", { name: /되살리기/ })).toBe(null);
    const nav = await tabs();
    within(nav).getByRole("link", { name: /곧 삭제할 세션.*3개/ });
    within(nav).getByRole("link", { name: /삭제한 세션.*2개/ });
    within(nav).getByRole("link", { name: /미룬 세션.*2개/ });
  });

  test("api가 더한 미룬 까닭을 몰라도 줄이 남고 일반 문구를 적으며, 프로토타입 이름도 모르는 값으로 본다", async () => {
    renderAt(
      `${PAGE}?tab=deferred`,
      server({
        deferred: () => [
          deferredOf({
            title: "새 까닭",
            deferred_reason: "approval_undecided" as never,
          }),
          ...["toString", "constructor", "__proto__"].map((name) =>
            deferredOf({
              title: `이름 ${name}`,
              deferred_reason: name as never,
            }),
          ),
          deferredOf({ title: "알던 까닭" }),
        ],
        counts: () => ({ deferred: 5 }),
      }),
      "ko",
      "warn",
    );
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    for (const row of rows.slice(0, 4)) {
      expect(row.textContent).toContain(
        "이 세션은 정할 일이 남아 정리를 미뤘습니다.",
      );
      expect(row.textContent).not.toContain("결정 대기");
    }
    within(rows[0] as HTMLElement).getByRole("link", { name: "새 까닭" });
    expect(rows[4]?.textContent).toContain("push 요청 결정 대기");
  });

  test("다음 정리가 표시를 거둬 API가 빼면, 탭을 다시 열 때 목록과 수에서도 빠진다", async () => {
    let deferred = [deferredOf({ title: "곧 다시 알릴 세션" })];
    renderAt(
      `${PAGE}?tab=deferred`,
      server({
        deferred: () => deferred,
        counts: () => ({ deferred: deferred.length }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("link", { name: "곧 다시 알릴 세션" });
    within(await tabs()).getByRole("link", { name: /미룬 세션.*1개/ });
    // The next run told it again: its put-off marks went with that.
    deferred = [];
    await user.click(screen.getByRole("link", { name: /^곧 삭제할 세션/ }));
    await screen.findByText("곧 삭제할 세션이 없습니다.");
    await user.click(screen.getByRole("link", { name: /^미룬 세션/ }));
    await screen.findByText("미룬 세션이 없습니다.");
    expect(screen.queryByRole("link", { name: "곧 다시 알릴 세션" })).toBe(
      null,
    );
    within(await tabs()).getByRole("link", { name: "미룬 세션" });
  });
});

describe("세션 관리 › 삭제 예정·삭제됨의 권한", () => {
  test("목록 권한이 없으면 주소로 열어도 없는 화면이며 목록을 부르지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByText("찾을 수 없는 화면입니다");
    expect(
      api.calls.some((call) => call.path === "/v1/workspace/session-cleanups"),
    ).toBe(false);
  });

  test("세션 관리의 마지막 탭은 오너에게만 있고, 누르면 이 화면이 열린다", async () => {
    const user = await setupUser();
    const { history } = renderAt("/sessions", server({}));
    await user.click(
      await screen.findByRole("tab", { name: "삭제 예정·삭제됨" }),
    );
    await waitFor(() => expect(history.location.pathname).toBe(PAGE));
    cleanup();

    renderAt("/sessions", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findAllByRole("tab");
    expect(
      screen.queryByRole("tab", { name: "삭제 예정·삭제됨" }) === null,
    ).toBe(true);
  });
});

describe("세션 › 정리된 세션을 열면", () => {
  const opened = (details: unknown) => {
    const id = crypto.randomUUID();
    renderAt(`/sessions/${id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET /v1/sessions/${id}`]: () =>
        apiError(404, "NOT_FOUND", "Session not found", false, details),
    });
  };

  test("정리된 때를 적고, 빈 404 문구는 보이지 않는다", async () => {
    opened({
      reason_code: "cleaned_up",
      cleaned_up_at: "2026-12-10T03:00:00.000Z",
    });
    const line = await screen.findByRole("alert");
    expect(line.textContent).toMatch(
      /^이 세션은 2026\. 12\. 10\. \d\d:\d\d에 정리되었습니다\.$/,
    );
  });

  test("정리 때문이 아닌 404는 지금처럼 찾을 수 없다고만 말한다", async () => {
    opened(null);
    const line = await screen.findByRole("alert");
    expect(line.textContent).toBe(
      "이 세션을 찾을 수 없습니다. 삭제되었거나 볼 권한이 없는 세션입니다.",
    );
  });
});

describe("안 쓰는 세션 정리의 문구", () => {
  const sentences = (text: string) =>
    text.split(/(?<=[.?!])\s+/).map((part) => part.trim());

  test("한국어 문장은 합니다체로 끝나고 해요체가 없다", () => {
    const texts = [
      ...Object.values(sessionCleanupsKo),
      ...Object.entries(executionLimitsKo)
        .filter(([key]) => key.startsWith("limits.cleanup."))
        .map(([, text]) => text),
    ];
    // A statement ends in -ㅂ니다; a question or a request is not one.
    const statements = texts.flatMap(sentences).filter((s) => s.endsWith("."));
    expect(
      statements.filter((s) => /[어아해여에예]요\.$|죠\.$/.test(s)),
    ).toEqual([]);
    expect(statements.filter((s) => !/니다\.$|세요\.$/.test(s))).toEqual([]);
  });

  test("켤 때 확인 글과 문구는 작업 공간의 파일도 지워진다고 말한다", () => {
    expect(executionLimitsKo["limits.cleanup.confirmRestore"]).toContain(
      "작업 공간의 파일도 지워집니다.",
    );
    expect(executionLimitsKo["limits.cleanup.detail"]).toContain(
      "작업 공간의 파일도 지워집니다.",
    );
  });

  test("켜는 칸 설명은 세 언어로 대화 기록이 지워지고 감사 기록이 남는다고 말한다", () => {
    for (const [messages, deleted, kept] of [
      [executionLimitsKo, "대화 기록도 지워집니다.", "감사 기록은 남습니다."],
      [
        executionLimitsEn,
        "The conversation is deleted too.",
        "Audit records stay.",
      ],
      [executionLimitsJa, "会話の記録も削除されます。", "監査記録は残ります。"],
    ] as const) {
      expect(messages["limits.cleanup.detail"]).toContain(deleted);
      expect(messages["limits.cleanup.detail"]).toContain(kept);
    }
  });

  test("세 언어가 같은 자리 표시를 쓴다", () => {
    const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].join();
    for (const [key, ko] of Object.entries(sessionCleanupsKo)) {
      const k = key as keyof typeof sessionCleanupsKo;
      expect([key, holes(sessionCleanupsEn[k])]).toEqual([key, holes(ko)]);
      expect([key, holes(sessionCleanupsJa[k])]).toEqual([key, holes(ko)]);
    }
  });
});
