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

type State = "연결됨" | "응답 없음" | "연결 끊김";
const list = (state: State) => screen.findByRole("list", { name: state });
const rows = async (state: State) =>
  within(await list(state)).getAllByRole("listitem") as HTMLElement[];
/** A group's name as a button, where it folds. */
const fold = (state: State, count: number) =>
  screen.findByRole("button", { name: `${state} ${count}` });
type User = Awaited<ReturnType<typeof setupUser>>;
/** Presses a server's row, and gives the window it opens. */
async function open(user: User, seat: string) {
  await user.click(await screen.findByRole("button", { name: seat }));
  return within(await screen.findByRole("dialog", { name: seat }));
}
/** What a window says of its server, each fact by its name. */
const facts = (dialog: { getAllByRole: typeof screen.getAllByRole }) =>
  Object.fromEntries(
    dialog
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
  );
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

  for (const path of [PAGE, "/operations"]) {
    test(`${path}: 오너는 에이전트 이름과 몇 분째인지를 본다`, async () => {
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

  test("멤버의 관리 현황은 읽지도 보이지도 않는다", async () => {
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

  test("줄에는 이름, 마지막으로 요청한 때, 있을 때만 처리 중인 턴이 보이고, 누르면 창에 나머지가 모두 보인다", async () => {
    const user = await setupUser();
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
    expect((await rows("연결됨")).map((row) => row.textContent)).toEqual([
      `${pod.seat}마지막으로 요청한 때: ${at(REPORTED)} · 처리 중인 턴: 2`,
      "conversation-runtime-1마지막으로 요청한 때: 아직 없음",
    ]);
    const first = await open(user, pod.seat);
    expect(facts(first)).toEqual({
      상태: "연결됨",
      "등록 방식": "Kubernetes",
      "등록한 때": at(CREATED),
      "마지막으로 요청한 때": at(REPORTED),
      "동시 턴 수": "30",
      "처리 중인 턴": "2",
    });
    await user.click(first.getByRole("button", { name: "닫기" }));
    expect(facts(await open(user, "conversation-runtime-1"))).toEqual({
      상태: "연결됨",
      "등록 방식": "소켓(Compose)",
      "등록한 때": at(CREATED),
      "마지막으로 요청한 때": "아직 없음",
      "동시 턴 수": "아직 알리지 않음",
      "처리 중인 턴": "0",
    });
    // Neither the token's text nor its hash is ever on the page.
    expect(document.body.textContent?.includes(pod.id)).toBe(false);
  });

  test("끊긴 서버의 창은 끊은 까닭과 끊은 때를 보이고, 다른 프로세스가 쓴 것은 그렇다고 말한다", async () => {
    const user = await setupUser();
    const reasons = [
      ["misuse", "다른 프로세스가 연결을 씀"],
      ["reenrolled", "같은 이름의 서버가 다시 등록함"],
      ["left", "서버가 내려가며 끊음"],
      ["operator", "운영자가 끊음"],
    ] as const;
    const revoked = reasons.map(([reason], index) =>
      tokenOf({
        seat: `seat-${index}`,
        revoked_at: REVOKED,
        revoke_reason: reason,
        held_turns: 0,
      }),
    );
    const dropped = envToken({ revoked_at: REVOKED, held_turns: 0 });
    renderAt(PAGE, tokenServer([...revoked, dropped]).routes);
    await user.click(await fold("연결 끊김", 3));
    for (const [index, [reason, words]] of reasons.entries()) {
      const dialog = await open(user, `seat-${index}`);
      expect(facts(dialog)).toMatchObject({
        // A server that left or was replaced was not cut by anyone.
        상태:
          reason === "left" || reason === "reenrolled"
            ? "응답 없음"
            : "연결 끊김",
        "끊은 까닭": words,
        "끊은 때": at(REVOKED),
      });
      expect(dialog.queryByRole("button", { name: "연결 해제" }) === null).toBe(
        true,
      );
      await user.click(dialog.getByRole("button", { name: "닫기" }));
    }
    expect(facts(await open(user, "default"))).toMatchObject({
      "끊은 까닭": "API의 env 값에서 빠짐",
      "등록 방식": "API의 env 값",
    });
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
    // None is left to answer, so the group stands open.
    expect((await rows("응답 없음")).map((row) => row.textContent)).toEqual([
      `${tokenOf().seat}마지막으로 요청한 때: ${at(REPORTED)} · 처리 중인 턴: 2`,
    ]);
  });

  describe("묶음", () => {
    const live = tokenOf({ seat: "live-seat" });
    const silent = tokenOf({
      seat: "silent-seat",
      responding: false,
      held_turns: 0,
    });
    const revoked = tokenOf({
      seat: "revoked-seat",
      revoked_at: REVOKED,
      revoke_reason: "operator",
      held_turns: 0,
    });
    const openNow = async () => {
      await screen.findAllByText(/^(연결됨|응답 없음|연결 끊김)$/);
      return screen
        .queryAllByRole("list")
        .map((one) => one.getAttribute("aria-label"))
        .filter((name) => name !== null);
    };

    test("연결된 서버만 펼쳐 두고, 접은 묶음도 수를 보이며, 펴면 서버마다 연결을 끊을 수 있다", async () => {
      const user = await setupUser();
      const { api } = renderAt(
        PAGE,
        tokenServer([silent, revoked, live]).routes,
      );
      expect(await openNow()).toEqual(["연결됨"]);
      await fold("연결 끊김", 1);
      await user.click(await fold("응답 없음", 1));
      const dialog = await open(user, "silent-seat");
      await user.click(dialog.getByRole("button", { name: "연결 해제" }));
      expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
      const asking = within(
        await screen.findByRole("dialog", {
          name: "이 응답 서버의 연결을 끊을까요?",
        }),
      );
      await user.click(asking.getByRole("button", { name: "연결 해제" }));
      await toastSaid();
      expect(calls(api, "POST", `${LIST}/${silent.id}/revoke`)).toHaveLength(1);
    });

    test.each([
      ["연결된 서버가 없으면", [silent, revoked], ["응답 없음"]],
      [
        "응답 없는 서버에 처리 중인 턴이 있으면",
        [live, { ...silent, held_turns: 1 }],
        ["연결됨", "응답 없음"],
      ],
    ] as const)("%s 응답 없음도 펼쳐 둔다", async (_when, tokens, names) => {
      renderAt(PAGE, tokenServer(tokens).routes);
      expect(await openNow()).toEqual([...names]);
    });

    test("서버가 없는 묶음은 보이지 않는다", async () => {
      renderAt(PAGE, tokenServer([live]).routes);
      await list("연결됨");
      expect(screen.queryByText("응답 없음") === null).toBe(true);
      expect(screen.queryByText("연결 끊김") === null).toBe(true);
    });
  });

  test("이 화면이 모르는 끊은 까닭은 모른다고 보인다", async () => {
    const user = await setupUser();
    const odd = {
      ...tokenOf({ revoked_at: REVOKED, held_turns: 0 }),
      revoke_reason: "expired",
    } as unknown as Token;
    renderAt(PAGE, tokenServer([odd]).routes, "ko", "warn");
    await user.click(await fold("연결 끊김", 1));
    expect(facts(await open(user, odd.seat))["끊은 까닭"]).toBe(
      "이 화면이 모르는 까닭",
    );
  });

  test("[연결 끊기]는 확인 뒤 그 서버만 POST하고, 끝낸 턴 수를 알리며 목록을 다시 읽는다", async () => {
    const user = await setupUser();
    const target = tokenOf({ seat: "runtime-a", held_turns: 2 });
    const other = tokenOf({ seat: "runtime-b" });
    const { api } = renderAt(PAGE, tokenServer([target, other]).routes);
    const server = await open(user, "runtime-a");
    await user.click(server.getByRole("button", { name: "연결 해제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버의 연결을 끊을까요?",
    });
    expect(
      within(dialog).getByText(
        "이 서버는 더 턴을 받지 못하고, 처리 중인 턴 2개는 끝납니다. 서버는 곧 내려가고 같은 Pod·컨테이너로는 다시 등록되지 않습니다. 다시 돌리려면 그 Pod·컨테이너를 새로 띄우세요.",
      ),
    ).toBeDefined();
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(await toastSaid()).toBe(
      "runtime-a의 연결을 끊었습니다. 끝낸 턴은 2개입니다.",
    );
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(1);
    expect(calls(api, "POST", `${LIST}/${other.id}/revoke`)).toHaveLength(0);
    await user.click(await fold("연결 끊김", 1));
    expect(await rows("연결 끊김")).toHaveLength(1);
    expect(await rows("연결됨")).toHaveLength(1);
    expect(calls(api, "GET", LIST).length).toBeGreaterThanOrEqual(2);
  });

  test("[삭제]는 끊긴 서버 가운데 처리 중인 턴이 없는 것에만 있고, 확인 뒤 DELETE하고 목록에서 뺀다", async () => {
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
    await user.click(await fold("연결 끊김", 2));
    const buttons = async (seat: string) => {
      const server = await open(user, seat);
      const names = server
        .getAllByRole("button")
        .map((button) => button.textContent);
      const waits =
        server.queryByText("처리 중인 턴이 끝나면 삭제할 수 있습니다.") !==
        null;
      await user.click(server.getByRole("button", { name: "닫기" }));
      return { names, waits };
    };
    expect(await buttons("live-seat")).toEqual({
      names: ["닫기", "연결 해제"],
      waits: false,
    });
    expect(await buttons("holding-seat")).toEqual({
      names: ["닫기"],
      waits: true,
    });
    const server = await open(user, "dead-node-seat");
    await user.click(server.getByRole("button", { name: "삭제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버를 목록에서 삭제할까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    expect(await toastSaid()).toBe(
      "dead-node-seat 서버를 목록에서 삭제했습니다.",
    );
    expect(calls(api, "DELETE", `${LIST}/${dead.id}`)).toHaveLength(1);
    expect(calls(api, "DELETE", `${LIST}/${live.id}`)).toHaveLength(0);
    await waitFor(async () => expect(await rows("연결 끊김")).toHaveLength(1));
  });

  test("서버가 삭제를 거절하면 그 까닭을 알리고 목록을 다시 읽는다", async () => {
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
    await user.click(await fold("연결 끊김", 1));
    const server = await open(user, "dead-node-seat");
    await user.click(server.getByRole("button", { name: "삭제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버를 목록에서 삭제할까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    expect(await toastSaid()).toBe(ERROR_GUIDANCE_BY_LOCALE.ko.REQUEST_STALE);
    await waitFor(() =>
      expect(calls(api, "GET", LIST).length).toBeGreaterThanOrEqual(2),
    );
    expect(await rows("연결 끊김")).toHaveLength(1);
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
    const server = await open(user, "runtime-a");
    await user.click(server.getByRole("button", { name: "연결 해제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 응답 서버의 연결을 끊을까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    // Until the server answers, the dialog stays and takes no second ask.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog") === null).toBe(false);
    setTimeout(release, 50);
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(await toastSaid()).toBe("오너만 할 수 있습니다. 지금 역할: 오너.");
    const again = await open(user, "runtime-a");
    await user.click(again.getByRole("button", { name: "연결 해제" }));
    await user.click(await screen.findByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(await rows("연결됨")).toHaveLength(1);
    // The window's button is gone, so the keyboard is back on the row.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("runtime-a"),
    );
  });
});
