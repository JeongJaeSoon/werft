import { describe, expect, test } from "bun:test";
import type {
  AuthMeResponse,
  ListSessionCleanupsResponse,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../i18n/execution-limits.ts";
import {
  unusedSessionsEn,
  unusedSessionsJa,
  unusedSessionsKo,
} from "../i18n/unused-sessions.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/sessions/hidden";
const LIST = "/v1/workspace/session-cleanups";
const DAY = 86_400_000;

type Item = ListSessionCleanupsResponse["items"][number];

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const cleanupAdmin = (...more: AuthMeResponse["permissions"]) => {
  const self = me();
  return {
    ...self,
    permissions: [
      ...self.permissions.filter((one) => one !== "conversation.hide"),
      "session.workspace_list" as const,
      ...more,
    ],
  };
};

function soonOf(fields: Partial<Item> = {}): Item {
  return {
    session_id: crypto.randomUUID(),
    state: "notified",
    cause: "unused",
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

const hiddenOf = (fields: Partial<Item> = {}) =>
  soonOf({
    state: "deleted",
    deleted_at: iso(NOW - DAY),
    purge_after: iso(NOW + 6 * DAY),
    restorable: true,
    ...fields,
  });

/** The two lists as the server answers them, one row a page. */
const server = (
  lists: { notified?: () => Item[]; deleted?: () => Item[] },
  self = cleanupAdmin("session.cleanup_restore"),
) => ({
  "GET /v1/auth/me": () => json(200, self),
  [`GET ${LIST}`]: (request: Request) => {
    const { searchParams } = new URL(request.url);
    const all = lists[searchParams.get("state") as "notified"]?.() ?? [];
    const at = Number(searchParams.get("cursor") ?? 0);
    return json(200, {
      counts: { notified: 0, deleted: 0, purging: 0, purged: 0, deferred: 0 },
      items: all.slice(at, at + 1),
      next_cursor: at + 1 < all.length ? String(at + 1) : null,
    });
  },
});

const rowOf = async (title: string) =>
  (await screen.findByText(title, { selector: "td *, td" })).closest(
    "tr",
  ) as HTMLElement;

const restored = (id: string) => `POST ${LIST}/${id}/restore`;

describe("숨긴 대화 › 오래 쓰지 않아 숨긴 세션", () => {
  test("까닭과 되살릴 수 있는 기한을 보이고, 삭제는 기한 뒤의 일로만 말한다", async () => {
    renderAt(
      PAGE,
      server({
        deleted: () => [
          hiddenOf({ title: "오래 둔 세션" }),
          hiddenOf({ title: null }),
          hiddenOf({
            title: "앱과 함께 사라짐",
            cause: "slack_removed",
            state: "purging",
            restorable: false,
          }),
          hiddenOf({
            title: "기한이 지난 세션",
            restorable: false,
            purge_after: iso(NOW - 60_000),
          }),
        ],
      }),
    );
    const row = await rowOf("오래 둔 세션");
    expect(row.textContent).toContain("오래 쓰지 않음");
    expect(row.textContent).toContain("자동 정리");
    expect(row.textContent).toMatch(/\d+일까지 그 뒤 삭제/);
    // It opens for nobody while it is hidden.
    expect(within(row).queryByRole("link") === null).toBe(true);
    await rowOf("제목을 볼 수 없는 세션");
    const purging = await rowOf("앱과 함께 사라짐");
    expect(purging.textContent).toContain("Slack 앱이 삭제됨");
    expect(purging.textContent).toContain("삭제하는 중");
    const over = await rowOf("기한이 지난 세션");
    expect(over.textContent).toContain("기한이 지남");
    for (const gone of [purging, over]) {
      expect(within(gone).queryByRole("button") === null).toBe(true);
    }
  });

  test("되살리기는 한 번 더 묻고, 되살리면 줄이 사라진다", async () => {
    const back = hiddenOf({ title: "되살릴 세션" });
    let hidden = [back];
    const { api } = renderAt(PAGE, {
      ...server({ deleted: () => hidden }),
      [restored(back.session_id)]: () => {
        hidden = [];
        return json(200, {
          session_id: back.session_id,
          state: "restored",
          restored_at: iso(NOW),
        });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("되살릴 세션")).getByRole("button", {
        name: /^되살리기: 되살릴 세션/,
      }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    const posts = () => api.calls.filter(({ method }) => method === "POST");
    expect(posts()).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "되살리기" }));
    await screen.findByText("세션을 되살렸습니다.");
    await screen.findByText("숨긴 대화가 없습니다.");
    expect(posts().map(({ path }) => path)).toEqual([
      `${LIST}/${back.session_id}/restore`,
    ]);
  });

  test.each([
    [
      409,
      "REQUEST_STALE",
      "이 세션은 이제 되살릴 수 없습니다. 목록을 다시 읽었습니다.",
    ],
    [500, "INTERNAL", null],
  ] as const)(
    "되살리기가 거절되면(%d) 까닭을 말하고 목록을 다시 읽는다",
    async (status, code, words) => {
      const back = hiddenOf({ title: "먼저 삭제된 세션" });
      let hidden = [back];
      renderAt(PAGE, {
        ...server({ deleted: () => hidden }),
        [restored(back.session_id)]: () => {
          hidden = [];
          return apiError(status, code, "x");
        },
      });
      const user = await setupUser();
      await user.click(
        within(await rowOf("먼저 삭제된 세션")).getByRole("button"),
      );
      const dialog = within(await screen.findByRole("dialog"));
      await user.click(dialog.getByRole("button", { name: "되살리기" }));
      await waitFor(() => {
        const said = screen
          .getAllByRole("alert")
          .map(({ textContent }) => textContent)
          .join("");
        expect(words ? said.includes(words) : said !== "").toBe(true);
      });
      await screen.findByText("숨긴 대화가 없습니다.");
    },
  );

  test("되살릴 권한이 없으면 줄은 보이고 버튼은 없다", async () => {
    renderAt(
      PAGE,
      server(
        { deleted: () => [hiddenOf({ title: "남의 세션" })] },
        cleanupAdmin(),
      ),
    );
    const row = await rowOf("남의 세션");
    expect(within(row).queryByRole("button") === null).toBe(true);
  });
});

describe("숨긴 대화 › 곧 숨겨질 세션", () => {
  test("숨기는 날과 Slack 알림을 보이고, 제목이 세션을 연다", async () => {
    renderAt(
      PAGE,
      server({
        notified: () => [
          soonOf({ title: "곧 숨길 세션" }),
          soonOf({ title: "보내지 못한 세션", slack_notice: "failed" }),
          soonOf({
            title: "아직 정하지 않은 세션",
            slack_notice: "pending",
            delete_after: null,
          }),
        ],
      }),
    );
    const row = await rowOf("곧 숨길 세션");
    expect(row.textContent).toContain("보냄");
    within(row).getByRole("link", { name: "곧 숨길 세션" });
    expect((await rowOf("보내지 못한 세션")).textContent).toContain(
      "보내지 못함",
    );
    expect((await rowOf("아직 정하지 않은 세션")).textContent).toContain(
      "Slack 알림을 확인한 뒤 정함",
    );
  });

  test("없으면 자리도 없다", async () => {
    renderAt(PAGE, server({}));
    await screen.findByText("숨긴 대화가 없습니다.");
    expect(screen.queryByText("곧 숨겨질 세션") === null).toBe(true);
  });

  test("api가 더한 값과 프로토타입 이름을 몰라도 줄이 그려진다", async () => {
    const odd = ["later", "toString", "__proto__"];
    renderAt(
      PAGE,
      server({
        notified: () =>
          odd.map((name) =>
            soonOf({ title: `알림 ${name}`, slack_notice: name as never }),
          ),
        deleted: () =>
          odd.map((name) =>
            hiddenOf({ title: `까닭 ${name}`, cause: name as never }),
          ),
      }),
      "ko",
      "warn",
    );
    for (const name of odd) {
      expect((await rowOf(`알림 ${name}`)).textContent).toContain("—");
      expect((await rowOf(`까닭 ${name}`)).textContent).toContain(
        "저절로 정리됨",
      );
    }
  });
});

test("사람이 숨긴 것과 저절로 숨긴 것이 한 표에 나오고, 수는 둘을 더한 값이다", async () => {
  const id = crypto.randomUUID();
  renderAt(PAGE, {
    ...server(
      {
        deleted: () => [
          hiddenOf({ title: "정리된 하나" }),
          hiddenOf({ title: "정리된 둘" }),
        ],
        notified: () => [soonOf({ title: "곧 숨길 하나" })],
      },
      cleanupAdmin("conversation.hide"),
    ),
    "GET /v1/workspace/hidden-conversations": () =>
      json(200, {
        items: [
          {
            id,
            state: "hidden",
            reason: "mistake",
            hidden_at: iso(NOW - DAY),
            hidden_by_user_id: null,
            delete_reason: null,
            delete_after: null,
            deleted_at: null,
            deletion_released_at: null,
            name_id: id,
            restorable: false,
            conversation: null,
          },
        ],
        next_cursor: null,
      }),
    "GET /v1/workspace/conversation-hide-requests": () =>
      json(200, { items: [] }),
  });
  const table = (await rowOf("정리된 하나")).closest("table") as HTMLElement;
  await waitFor(() =>
    expect(within(table).getAllByRole("row")).toHaveLength(1 + 3),
  );
  expect(table.textContent).toContain("정리된 둘");
  expect(table.textContent).not.toContain("곧 숨길 하나");
  screen.getByRole("heading", { name: /^숨긴 대화 3$/ });
  screen.getByRole("heading", { name: /^곧 숨겨질 세션 1$/ });
});

describe("숨긴 대화의 권한", () => {
  test("둘 다 볼 수 없으면 주소로 열어도 없는 화면이고, 아무 목록도 부르지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByText("찾을 수 없는 화면입니다");
    expect(
      api.calls.some(({ path }) => /session-cleanups|hidden-/.test(path)),
    ).toBe(false);
  });

  test("정리된 것만 볼 수 있으면 사람이 숨긴 것과 부탁은 부르지 않는다", async () => {
    const { api } = renderAt(
      PAGE,
      server({ deleted: () => [hiddenOf({ title: "정리된 세션" })] }),
    );
    await rowOf("정리된 세션");
    expect(screen.queryByText("숨기기 부탁") === null).toBe(true);
    expect(
      api.calls.some(({ path }) => /hidden-conv|hide-requests/.test(path)),
    ).toBe(false);
  });

  test("사람이 숨긴 것만 볼 수 있으면 정리된 것은 부르지 않는다", async () => {
    const self = me();
    const { api } = renderAt(PAGE, {
      ...server(
        {},
        {
          ...self,
          permissions: [
            ...self.permissions.filter(
              (one) => one !== "session.workspace_list",
            ),
            "conversation.hide" as const,
          ],
        },
      ),
      "GET /v1/workspace/hidden-conversations": () =>
        json(200, { items: [], next_cursor: null }),
      "GET /v1/workspace/conversation-hide-requests": () =>
        json(200, { items: [] }),
    });
    await screen.findByText("숨긴 대화가 없습니다.");
    expect(api.calls.some(({ path }) => path === LIST)).toBe(false);
  });

  test("전에 쓰던 주소는 이 탭을 연다", async () => {
    const { history } = renderAt(
      "/sessions/cleanups?tab=deleted",
      server({ deleted: () => [hiddenOf({ title: "정리된 세션" })] }),
    );
    await rowOf("정리된 세션");
    await waitFor(() => expect(history.location.pathname).toBe(PAGE));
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
  test("켜는 칸과 확인 글은 세 언어로 숨긴 뒤에 무엇을 삭제하고 무엇이 남는지 말한다", () => {
    for (const [messages, files, conversation, kept] of [
      [
        executionLimitsKo,
        "작업 공간의 파일",
        "대화 기록",
        "감사 기록은 남습니다.",
      ],
      [
        executionLimitsEn,
        "workspace files",
        "conversation",
        "Audit records stay.",
      ],
      [
        executionLimitsJa,
        "作業領域のファイル",
        "会話の記録",
        "監査記録は残ります。",
      ],
    ] as const) {
      expect(messages["limits.cleanup.detail"]).toContain(kept);
      for (const key of [
        "limits.cleanup.detail",
        "limits.cleanup.confirmRestore",
      ] as const) {
        expect(messages[key]).toContain(files);
        expect(messages[key]).toContain(conversation);
      }
    }
  });

  test("세 언어가 같은 자리 표시를 쓴다", () => {
    const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].join();
    for (const [key, ko] of Object.entries(unusedSessionsKo)) {
      const k = key as keyof typeof unusedSessionsKo;
      expect([key, holes(unusedSessionsEn[k])]).toEqual([key, holes(ko)]);
      expect([key, holes(unusedSessionsJa[k])]).toEqual([key, holes(ko)]);
    }
  });
});
