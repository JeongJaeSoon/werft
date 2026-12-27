import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import {
  type ConversationRuntimeTokenView,
  conversationRuntimeTokensSchema,
  revokeConversationRuntimeTokenResponseSchema,
} from "@werft-ai/contracts";
import { ERROR_GUIDANCE_BY_LOCALE } from "@werft-ai/react/components";
import { formatTableDateTime } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  conversationRuntimesEn,
  conversationRuntimesJa,
  conversationRuntimesKo,
} from "../i18n/conversation-runtimes.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/conversation-runtimes";
const LIST = "/v1/conversation-runtime-tokens";

type Token = ConversationRuntimeTokenView;

const CREATED = "2026-12-15T01:00:00.000Z";
const FIRST_USED = "2026-12-15T01:00:05.000Z";
const REPORTED = "2026-12-15T09:30:00.000Z";
const REVOKED = "2026-12-15T10:00:00.000Z";

function tokenOf(fields: Partial<Token> = {}): Token {
  return {
    id: crypto.randomUUID(),
    seat: "werft-conversation-runtime-7d9c6b5f4-x2k8p",
    origin: "enrolled",
    enrolled_via: "kubernetes",
    pod_uid: crypto.randomUUID(),
    runtime_id: crypto.randomUUID(),
    created_at: CREATED,
    first_used_at: FIRST_USED,
    turns_at_once: 30,
    reported_at: REPORTED,
    revoked_at: null,
    revoke_reason: null,
    held_turns: 2,
    responding: true,
    ...fields,
  };
}

const envToken = (fields: Partial<Token> = {}) =>
  tokenOf({
    seat: "default",
    origin: "env",
    enrolled_via: null,
    pod_uid: null,
    runtime_id: null,
    ...fields,
  });

/** The list, revoke and delete routes as the real ones answer. */
function tokenServer(
  start: readonly Token[],
  {
    revoke,
    remove,
  }: {
    revoke?: (id: string) => Response | undefined;
    remove?: (id: string) => Response | undefined;
  } = {},
) {
  let rows = [...start];
  const routes: Record<string, () => Response> = {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${LIST}`]: () => json(200, { tokens: rows }),
  };
  for (const token of start) {
    routes[`POST ${LIST}/${token.id}/revoke`] = () => {
      const refused = revoke?.(token.id);
      if (refused) return refused;
      const row = rows.find((r) => r.id === token.id) as Token;
      const ended = Array.from({ length: row.held_turns }, () =>
        crypto.randomUUID(),
      );
      const revoked: Token = {
        ...row,
        revoked_at: REVOKED,
        revoke_reason: "operator",
        held_turns: 0,
        responding: false,
      };
      rows = rows.map((r) => (r.id === token.id ? revoked : r));
      return json(200, {
        token: revoked,
        ended_turn_ids: ended,
        receipt_id: crypto.randomUUID(),
      });
    };
    routes[`DELETE ${LIST}/${token.id}`] = () => {
      const refused = remove?.(token.id);
      if (refused) return refused;
      rows = rows.filter((r) => r.id !== token.id);
      return json(200, { receipt_id: crypto.randomUUID() });
    };
  }
  return { routes };
}

const list = () => screen.findByRole("list", { name: "응답 서버 목록" });
const rows = async () =>
  within(await list()).getAllByRole("listitem") as HTMLElement[];
const at = (iso: string) => formatTableDateTime(iso, "ko");
const calls = (
  api: { calls: { method: string; path: string }[] },
  method: string,
  path: string,
) => api.calls.filter((c) => c.method === method && c.path === path);

// The toast's region mounts empty and is filled a beat later.
async function toastSaid(): Promise<string> {
  const region = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="toast"]');
    expect(found === null).toBe(false);
    return found as HTMLElement;
  });
  await waitFor(() => expect(region.textContent).not.toBe(""));
  return region.textContent ?? "";
}

describe("답하지 못하는 에이전트", () => {
  const agents = [{ id: crypto.randomUUID(), name: "Helper" }];
  const server = (unanswered?: { since: string | null }) => ({
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${LIST}`]: () =>
      json(200, {
        tokens: [],
        ...(unanswered ? { unanswered: { ...unanswered, agents } } : {}),
      }),
  });
  const TITLE = "응답 서버가 없어 답하지 못하는 에이전트";
  const since = () => new Date(Date.now() - 7.5 * 60_000).toISOString();

  for (const path of [PAGE, "/", "/operations"]) {
    test(`${path}: 어드민은 에이전트 이름과 몇 분째인지를 본다`, async () => {
      renderAt(path, server({ since: since() }), "ko", "warn");
      expect(await screen.findByText(TITLE)).toBeDefined();
      expect(screen.getByText("7분째 응답 서버가 없습니다.")).toBeDefined();
      expect(screen.getByText("Helper")).toBeDefined();
    });
  }

  test("한 번도 서버가 없었으면 시간 없이 말한다", async () => {
    renderAt(PAGE, server({ since: null }));
    expect(await screen.findByText("응답 서버가 없습니다.")).toBeDefined();
  });

  test("값이 없으면 줄이 없다", async () => {
    renderAt(PAGE, server());
    await screen.findByText("등록된 응답 서버가 없습니다.");
    expect(screen.queryByText(TITLE) === null).toBe(true);
  });

  test("관리 현황은 읽지 못하면 그렇다고 말한다", async () => {
    renderAt(
      "/operations",
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${LIST}`]: () => apiError(503, "OVERLOADED", "Busy"),
      },
      "ko",
      "warn",
    );
    expect(
      await screen.findByText(/응답 서버 상태를 읽지 못했습니다/),
    ).toBeDefined();
  });

  test("구성원의 관리 현황은 읽지도 보이지도 않는다", async () => {
    const { api } = renderAt(
      "/operations",
      {
        ...server({ since: null }),
        "GET /v1/auth/me": () => json(200, memberMe()),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("link", { name: /^쉬는 중/ });
    expect(screen.queryByText(TITLE) === null).toBe(true);
    expect(calls(api, "GET", LIST)).toHaveLength(0);
  });
});

describe("답하지 못한 시간", () => {
  const route = (since: number) => ({
    [`GET ${LIST}`]: () =>
      json(200, {
        tokens: [],
        unanswered: {
          since: new Date(since).toISOString(),
          agents: [{ id: crypto.randomUUID(), name: "Helper" }],
        },
      }),
    "GET /v1/auth/me": () => json(200, me()),
  });

  // The answer stays the same between reads, so only the clock moves it.
  test("열어 둔 화면에서 분 수가 올라간다", async () => {
    const interval = spyOn(globalThis, "setInterval");
    try {
      renderAt("/operations", route(Date.now() - 7.5 * 60_000), "ko", "warn");
      await screen.findByText(/^7분째/);
      setSystemTime(new Date(Date.now() + 3 * 60_000));
      for (const [tick, ms] of interval.mock.calls)
        if (ms === 60_000) act(() => (tick as () => void)());
      await screen.findByText(/^10분째/);
    } finally {
      setSystemTime();
      interval.mockRestore();
    }
  });

  test("브라우저 시계가 늦어도 음수로 세지 않는다", async () => {
    renderAt("/operations", route(Date.now() + 5 * 60_000), "ko", "warn");
    await screen.findByText(/^0분째/);
  });
});

describe("응답 서버", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    const tokens = [
      tokenOf(),
      tokenOf({
        enrolled_via: "socket",
        pod_uid: null,
        revoked_at: REVOKED,
        revoke_reason: "misuse",
        held_turns: 0,
      }),
      envToken({ turns_at_once: null, reported_at: null, first_used_at: null }),
      envToken({ revoked_at: REVOKED, held_turns: 0 }),
    ];
    expect(conversationRuntimeTokensSchema.parse({ tokens })).toEqual({
      tokens,
    });
    revokeConversationRuntimeTokenResponseSchema.parse({
      token: tokens[1],
      ended_turn_ids: [crypto.randomUUID()],
      receipt_id: crypto.randomUUID(),
    });
  });

  test("세 언어가 같은 문구 열쇠를 갖는다", () => {
    const keys = Object.keys(conversationRuntimesKo).sort();
    expect(Object.keys(conversationRuntimesEn).sort()).toEqual(keys);
    expect(Object.keys(conversationRuntimesJa).sort()).toEqual(keys);
  });

  test("줄마다 이름, 등록 방식, 등록한 때, 마지막으로 요청한 때, 동시 턴 수, 처리 중인 턴, 상태가 보인다", async () => {
    const pod = tokenOf();
    const compose = tokenOf({
      seat: "conversation-runtime-1",
      enrolled_via: "socket",
      pod_uid: null,
      first_used_at: null,
      turns_at_once: null,
      reported_at: null,
      held_turns: 0,
    });
    renderAt(PAGE, tokenServer([pod, compose]).routes);
    const [first, second] = await rows();
    const top = within(first as HTMLElement);
    expect(top.getByText(pod.seat)).toBeDefined();
    expect(top.getByText("연결됨")).toBeDefined();
    expect(top.getByText("등록 방식: Kubernetes")).toBeDefined();
    expect(top.getByText(`등록한 때: ${at(CREATED)}`)).toBeDefined();
    expect(
      top.getByText(`마지막으로 요청한 때: ${at(REPORTED)}`),
    ).toBeDefined();
    expect(top.getByText("동시 턴 수: 30")).toBeDefined();
    expect(top.getByText("처리 중인 턴: 2")).toBeDefined();
    expect(top.queryByText(/끊은 까닭/) === null).toBe(true);
    const next = within(second as HTMLElement);
    expect(next.getByText("conversation-runtime-1")).toBeDefined();
    expect(next.getByText("등록 방식: 소켓(Compose)")).toBeDefined();
    expect(next.getByText("마지막으로 요청한 때: 아직 없음")).toBeDefined();
    expect(next.getByText("동시 턴 수: 아직 알리지 않음")).toBeDefined();
    expect(next.getByText("처리 중인 턴: 0")).toBeDefined();
    // Neither the token's text nor its hash is ever on the page.
    expect(document.body.textContent?.includes(pod.id)).toBe(false);
  });

  test("끊긴 줄은 끊은 까닭과 끊은 때를 보이고, 다른 프로세스가 쓴 것은 그렇다고 말한다", async () => {
    const reasons = [
      ["misuse", "끊은 까닭: 다른 프로세스가 연결을 씀"],
      ["reenrolled", "끊은 까닭: 같은 이름의 서버가 다시 등록함"],
      ["left", "끊은 까닭: 서버가 내려가며 끊음"],
      ["operator", "끊은 까닭: 운영자가 끊음"],
    ] as const;
    const revoked = reasons.map(([reason], index) =>
      tokenOf({
        seat: `seat-${index}`,
        // Just now, so none of them is folded away.
        reported_at: new Date().toISOString(),
        revoked_at: REVOKED,
        revoke_reason: reason,
        held_turns: 0,
      }),
    );
    const dropped = envToken({ revoked_at: REVOKED, held_turns: 0 });
    renderAt(PAGE, tokenServer([...revoked, dropped]).routes);
    const found = await rows();
    reasons.forEach(([reason, words], index) => {
      const row = within(found[index] as HTMLElement);
      // A server that left or was replaced was not cut by anyone.
      const state =
        reason === "left" || reason === "reenrolled"
          ? "응답 없음"
          : "연결 끊김";
      expect(row.getByText(state)).toBeDefined();
      expect(row.getByText(words)).toBeDefined();
      expect(row.getByText(`끊은 때: ${at(REVOKED)}`)).toBeDefined();
      expect(row.queryByRole("button", { name: /연결 끊기/ }) === null).toBe(
        true,
      );
    });
    const env = within(found[4] as HTMLElement);
    expect(env.getByText("끊은 까닭: API의 env 값에서 빠짐")).toBeDefined();
    expect(env.getByText("등록 방식: API의 env 값")).toBeDefined();
  });

  test("열어 둔 화면에서 서버가 대답을 멈추면 응답 없음과 마지막 요청 시각이 보인다", async () => {
    let responding = true;
    const { routes } = tokenServer([tokenOf()]);
    renderAt(PAGE, {
      ...routes,
      [`GET ${LIST}`]: () => json(200, { tokens: [tokenOf({ responding })] }),
    });
    await screen.findByText("연결됨");
    responding = false;
    try {
      // The list is read again the way a returning reader's tab reads it.
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await screen.findByText("응답 없음");
    } finally {
      focusManager.setFocused(undefined);
    }
    expect(
      screen.getByText(`마지막으로 요청한 때: ${at(REPORTED)}`),
    ).toBeDefined();
  });

  describe("마지막 요청이 하루가 넘은 응답 없음", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const seats = (list: HTMLElement) =>
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.querySelector("bdi")?.textContent);
    const silent = (seat: string, ms: number) =>
      tokenOf({ seat, responding: false, reported_at: ago(ms), held_turns: 0 });

    test("한 줄로 접혀 수가 보이고, 연결된 서버와 하루가 안 된 서버와 사람이 끊은 서버는 접지 않는다", async () => {
      renderAt(
        PAGE,
        tokenServer([
          tokenOf({ seat: "connected-long-ago", reported_at: ago(3 * DAY) }),
          silent("just-under", DAY - 60_000),
          silent("just-over", DAY + 60_000),
          tokenOf({
            seat: "never-asked",
            responding: false,
            created_at: ago(2 * DAY),
            first_used_at: null,
            reported_at: null,
          }),
          tokenOf({
            seat: "taken-back",
            reported_at: ago(3 * DAY),
            revoked_at: REVOKED,
            revoke_reason: "operator",
          }),
        ]).routes,
      );
      expect(seats(await list())).toEqual([
        "connected-long-ago",
        "just-under",
        "taken-back",
      ]);
      const fold = document.querySelector("details") as HTMLDetailsElement;
      expect(fold.open).toBe(false);
      expect(fold.querySelector("summary")?.textContent).toBe(
        "응답 없는 서버 2개",
      );
      expect(seats(fold)).toEqual(["just-over", "never-asked"]);
    });

    test("펴면 그 자리에서 서버마다 연결을 끊을 수 있고, 저절로 끊거나 지우지 않는다", async () => {
      const user = await setupUser();
      const quiet = silent("quiet-seat", 2 * DAY);
      const { api } = renderAt(PAGE, tokenServer([quiet]).routes);
      await user.click(await screen.findByText("응답 없는 서버 1개"));
      expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
      await user.click(
        screen.getByRole("button", { name: "quiet-seat 연결 끊기" }),
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "연결 끊기" }),
      );
      await toastSaid();
      expect(calls(api, "POST", `${LIST}/${quiet.id}/revoke`)).toHaveLength(1);
    });

    test("그런 서버가 없으면 접는 줄이 없다", async () => {
      renderAt(PAGE, tokenServer([silent("just-under", DAY - 60_000)]).routes);
      await list();
      expect(document.querySelector("details") === null).toBe(true);
    });
  });

  test("이 화면이 모르는 끊은 까닭은 모른다고 보인다", async () => {
    const odd = {
      ...tokenOf({ revoked_at: REVOKED, held_turns: 0 }),
      revoke_reason: "expired",
    } as unknown as Token;
    renderAt(PAGE, tokenServer([odd]).routes, "ko", "warn");
    const [row] = await rows();
    expect(
      within(row as HTMLElement).getByText("끊은 까닭: 이 화면이 모르는 까닭"),
    ).toBeDefined();
  });

  test("[연결 끊기]는 확인 뒤 그 서버만 POST하고, 끝낸 턴 수를 알리며 목록을 다시 읽는다", async () => {
    const user = await setupUser();
    const target = tokenOf({ seat: "runtime-a", held_turns: 2 });
    const other = tokenOf({ seat: "runtime-b" });
    const { api } = renderAt(PAGE, tokenServer([target, other]).routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "runtime-a 연결 끊기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버의 연결을 끊을까요?",
    });
    expect(
      within(dialog).getByText(
        "이 서버는 더 턴을 받지 못하고, 처리 중인 턴 2개는 끝납니다. 서버는 곧 내려가고 같은 Pod·컨테이너로는 다시 등록되지 않습니다. 다시 돌리려면 그 Pod·컨테이너를 새로 띄우세요.",
      ),
    ).toBeDefined();
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "연결 끊기" }));
    expect(await toastSaid()).toBe(
      "runtime-a의 연결을 끊었습니다. 끝낸 턴은 2개입니다.",
    );
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(1);
    expect(calls(api, "POST", `${LIST}/${other.id}/revoke`)).toHaveLength(0);
    await waitFor(async () => {
      const [first] = await rows();
      expect(
        within(first as HTMLElement).queryByText("끊은 까닭: 운영자가 끊음") ===
          null,
      ).toBe(false);
    });
    expect(calls(api, "GET", LIST).length).toBeGreaterThanOrEqual(2);
  });

  test("[지우기]는 끊긴 줄 가운데 처리 중인 턴이 없는 것에만 있고, 확인 뒤 DELETE하고 목록에서 뺀다", async () => {
    const user = await setupUser();
    const live = tokenOf({ seat: "live-seat" });
    const dead = tokenOf({
      seat: "dead-node-seat",
      revoked_at: REVOKED,
      revoke_reason: "operator",
      held_turns: 0,
    });
    const holding = tokenOf({
      seat: "holding-seat",
      revoked_at: REVOKED,
      revoke_reason: "misuse",
      held_turns: 1,
    });
    const { api } = renderAt(PAGE, tokenServer([live, dead, holding]).routes);
    const [liveRow, , holdingRow] = await rows();
    expect(
      within(liveRow as HTMLElement).queryByRole("button", {
        name: /지우기/,
      }) === null,
    ).toBe(true);
    expect(
      within(holdingRow as HTMLElement).queryByRole("button", {
        name: /지우기/,
      }) === null,
    ).toBe(true);
    expect(
      within(holdingRow as HTMLElement).getByText(
        "처리 중인 턴이 끝나면 지울 수 있습니다.",
      ),
    ).toBeDefined();
    await user.click(
      screen.getByRole("button", { name: "dead-node-seat 지우기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버를 목록에서 지울까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "지우기" }));
    expect(await toastSaid()).toBe(
      "dead-node-seat 서버를 목록에서 지웠습니다.",
    );
    expect(calls(api, "DELETE", `${LIST}/${dead.id}`)).toHaveLength(1);
    expect(calls(api, "DELETE", `${LIST}/${live.id}`)).toHaveLength(0);
    await waitFor(async () => expect(await rows()).toHaveLength(2));
  });

  test("서버가 지우기를 거절하면 그 까닭을 알리고 목록을 다시 읽는다", async () => {
    const user = await setupUser();
    const dead = tokenOf({
      seat: "dead-node-seat",
      revoked_at: REVOKED,
      revoke_reason: "operator",
      held_turns: 0,
    });
    const { api } = renderAt(
      PAGE,
      tokenServer([dead], {
        remove: () => apiError(409, "REQUEST_STALE", "The token is live"),
      }).routes,
    );
    await list();
    await user.click(
      screen.getByRole("button", { name: "dead-node-seat 지우기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버를 목록에서 지울까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "지우기" }));
    expect(await toastSaid()).toBe(ERROR_GUIDANCE_BY_LOCALE.ko.REQUEST_STALE);
    await waitFor(() =>
      expect(calls(api, "GET", LIST).length).toBeGreaterThanOrEqual(2),
    );
    expect(await rows()).toHaveLength(1);
  });

  test("설치 설정 관리 권한이 없으면 메뉴에도 없고 화면은 찾을 수 없다고 하며 목록을 읽지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...tokenServer([tokenOf()]).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByText("찾을 수 없는 화면입니다");
    expect(calls(api, "GET", LIST)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "응답 서버" }) === null).toBe(
      true,
    );
  });

  test("서버가 목록을 403으로 거절하면 볼 권한이 없다고 보인다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${LIST}`]: () => apiError(403, "FORBIDDEN", "Not allowed"),
    });
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
  });

  test("서버가 연결 끊기를 403으로 거절하면 필요한 권한을 말하고 아무것도 바꾸지 않는다", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const user = await setupUser();
    const target = tokenOf({ seat: "runtime-a" });
    renderAt(
      PAGE,
      tokenServer([target], {
        revoke: () =>
          held.then(() =>
            apiError(403, "FORBIDDEN", "Not allowed"),
          ) as unknown as Response,
      }).routes,
    );
    await list();
    await user.click(
      screen.getByRole("button", { name: "runtime-a 연결 끊기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버의 연결을 끊을까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "연결 끊기" }));
    // Until the server answers, the dialog stays and the row takes no second ask.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog") === null).toBe(false);
    const behind = screen.getByRole("button", {
      name: "runtime-a 연결 끊기",
      hidden: true,
    }) as HTMLButtonElement;
    expect(behind.disabled).toBe(true);
    setTimeout(release, 50);
    await user.click(within(dialog).getByRole("button", { name: "연결 끊기" }));
    expect(await toastSaid()).toBe(
      "설치 설정 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    await user.click(
      screen.getByRole("button", { name: "runtime-a 연결 끊기" }),
    );
    await user.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog") === null).toBe(true);
    const [row] = await rows();
    expect(within(row as HTMLElement).getByText("연결됨")).toBeDefined();
  });
});
