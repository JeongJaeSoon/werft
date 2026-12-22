import { describe, expect, test } from "bun:test";
import {
  type ConversationRuntimeTokenView,
  conversationRuntimeTokensSchema,
  revokeConversationRuntimeTokenResponseSchema,
} from "@werft-ai/contracts";
import { ERROR_GUIDANCE_BY_LOCALE } from "@werft-ai/react/components";
import { formatTimestamp } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  conversationRuntimesEn,
  conversationRuntimesJa,
  conversationRuntimesKo,
} from "../i18n/conversation-runtimes.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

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

const list = () => screen.findByRole("list", { name: "런타임 자리 목록" });
const rows = async () =>
  within(await list()).getAllByRole("listitem") as HTMLElement[];
const at = (iso: string) => formatTimestamp(iso, "ko");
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

describe("대화 런타임 자리", () => {
  test("확인 창은 취소로 닫히고, 연결 끊기를 보내는 동안에는 닫히지도 다시 눌리지도 않는다", async () => {
    const user = await setupUser();
    const id = crypto.randomUUID();
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${LIST}`]: () =>
        json(200, {
          tokens: [
            {
              id,
              seat: "runtime-a",
              origin: "enrolled",
              enrolled_via: "socket",
              pod_uid: null,
              runtime_id: crypto.randomUUID(),
              created_at: CREATED,
              first_used_at: FIRST_USED,
              turns_at_once: 8,
              reported_at: REPORTED,
              revoked_at: null,
              revoke_reason: null,
              held_turns: 0,
            },
          ],
        }),
      [`POST ${LIST}/${id}/revoke`]: () => new Promise<Response>(() => {}),
    });
    const ask = async () => {
      await user.click(
        await screen.findByRole("button", { name: "runtime-a 자리 연결 끊기" }),
      );
      return screen.findByRole("dialog");
    };

    const cancelled = await ask();
    // Only a live env token is worth the notice, and this one enrolled.
    expect(screen.queryByText(/env 값에서 온 토큰/)).toBeNull();
    await user.click(within(cancelled).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const confirm = within(await ask()).getByRole("button", { name: "연결 끊기" });
    await user.click(confirm);
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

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

  test("줄마다 자리, 등록 방식, 등록한 때, 마지막으로 쓰인 때, 동시 턴 수, 처리 중인 턴, 상태가 보인다", async () => {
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
    expect(top.getByText("쓰는 중")).toBeDefined();
    expect(top.getByText("등록 방식: Kubernetes")).toBeDefined();
    expect(top.getByText(`등록한 때: ${at(CREATED)}`)).toBeDefined();
    expect(top.getByText(`마지막으로 쓰인 때: ${at(REPORTED)}`)).toBeDefined();
    expect(top.getByText("동시 턴 수: 30")).toBeDefined();
    expect(top.getByText("처리 중인 턴: 2")).toBeDefined();
    expect(top.queryByText(/끊은 까닭/) === null).toBe(true);
    const next = within(second as HTMLElement);
    expect(next.getByText("conversation-runtime-1")).toBeDefined();
    expect(next.getByText("등록 방식: 소켓(Compose)")).toBeDefined();
    expect(
      next.getByText("마지막으로 쓰인 때: 아직 쓰이지 않음"),
    ).toBeDefined();
    expect(next.getByText("동시 턴 수: 아직 알리지 않음")).toBeDefined();
    expect(next.getByText("처리 중인 턴: 0")).toBeDefined();
    // Neither the token's text nor its hash is ever on the page.
    expect(document.body.textContent?.includes(pod.id)).toBe(false);
  });

  test("끊은 줄은 끊은 까닭과 끊은 때를 보이고, 다른 프로세스가 쓴 것은 그렇다고 말한다", async () => {
    const reasons = [
      ["misuse", "끊은 까닭: 다른 프로세스가 써서 끊음"],
      ["reenrolled", "끊은 까닭: 같은 자리가 다시 등록함"],
      ["left", "끊은 까닭: 런타임이 내려가며 놓음"],
      ["operator", "끊은 까닭: 운영자가 끊음"],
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
    const found = await rows();
    reasons.forEach(([, words], index) => {
      const row = within(found[index] as HTMLElement);
      expect(row.getByText("연결 끊김")).toBeDefined();
      expect(row.getByText(words)).toBeDefined();
      expect(row.getByText(`끊은 때: ${at(REVOKED)}`)).toBeDefined();
      expect(row.queryByRole("button", { name: /연결 끊기/ }) === null).toBe(true);
    });
    const env = within(found[4] as HTMLElement);
    expect(env.getByText("끊은 까닭: API의 env 값에서 빠짐")).toBeDefined();
    expect(env.getByText("등록 방식: API의 env 값")).toBeDefined();
    // Only a live env token is worth the notice.
    expect(screen.queryByText(/API의 env 값에서 온 토큰이 있습니다/)).toBe(
      null,
    );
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

  test("[연결 끊기]는 확인 뒤 그 자리만 POST하고, 중단한 턴 수를 알리며 목록을 다시 읽는다", async () => {
    const user = await setupUser();
    const target = tokenOf({ seat: "runtime-a", held_turns: 2 });
    const other = tokenOf({ seat: "runtime-b" });
    const { api } = renderAt(PAGE, tokenServer([target, other]).routes);
    await list();
    await user.click(
      screen.getByRole("button", { name: "runtime-a 자리 연결 끊기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 자리의 연결을 끊을까요?",
    });
    expect(
      within(dialog).getByText(
        "이 토큰으로는 더 턴을 받지 못하고, 처리 중인 턴 2개는 바로 중단됩니다. 아직 답하거나 작업을 만들지 않은 멘션과 개인 대화는 다시 시도합니다. 런타임은 곧 내려갑니다. 같은 Pod·컨테이너는 다시 떠도 등록되지 않고, 새로 만든 Pod·컨테이너는 새로 등록합니다.",
      ),
    ).toBeDefined();
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "연결 끊기" }));
    expect(await toastSaid()).toBe(
      "runtime-a 자리의 연결을 끊었습니다. 중단한 턴은 2개입니다.",
    );
    expect(calls(api, "POST", `${LIST}/${target.id}/revoke`)).toHaveLength(1);
    expect(calls(api, "POST", `${LIST}/${other.id}/revoke`)).toHaveLength(0);
    await waitFor(async () => {
      const [first] = await rows();
      expect(
        within(first as HTMLElement).queryByText("끊은 까닭: 운영자가 끊음"),
      ).not.toBe(null);
    });
    expect(calls(api, "GET", LIST).length).toBeGreaterThanOrEqual(2);
  });

  test("살아 있는 env 토큰이 있으면 알림을 보이고, 그 토큰의 연결을 끊는 확인 창은 다시 살아나지 않는다고 말한다", async () => {
    const user = await setupUser();
    const env = envToken({ held_turns: 1 });
    renderAt(PAGE, tokenServer([env, tokenOf()]).routes);
    expect(
      await screen.findByText(
        "API의 env 값에서 온 토큰이 있습니다. 런타임이 등록하기 전부터 쓰던 방식입니다. 런타임을 등록하는 판으로 올리면 이 토큰은 더 쓰이지 않습니다.",
      ),
    ).toBeDefined();
    await user.click(
      screen.getByRole("button", { name: "default 자리 연결 끊기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 자리의 연결을 끊을까요?",
    });
    expect(
      within(dialog).getByText(
        "이 토큰으로는 더 턴을 받지 못하고, 처리 중인 턴 1개는 바로 중단됩니다. 아직 답하거나 작업을 만들지 않은 멘션과 개인 대화는 다시 시도합니다. API를 다시 띄워도 같은 env 값은 살아나지 않아, 이 값을 쓰는 런타임은 턴을 받지 못합니다.",
      ),
    ).toBeDefined();
  });

  test("[지우기]는 연결을 끊은 줄 가운데 처리 중인 턴이 없는 것에만 있고, 확인 뒤 DELETE하고 목록에서 뺀다", async () => {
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
      }),
    ).toBe(null);
    expect(
      within(holdingRow as HTMLElement).queryByRole("button", {
        name: /지우기/,
      }),
    ).toBe(null);
    expect(
      within(holdingRow as HTMLElement).getByText(
        "처리 중인 턴이 끝나면 지울 수 있습니다.",
      ),
    ).toBeDefined();
    await user.click(
      screen.getByRole("button", { name: "dead-node-seat 자리 지우기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 자리를 목록에서 지울까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "지우기" }));
    expect(await toastSaid()).toBe(
      "dead-node-seat 자리를 목록에서 지웠습니다.",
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
      screen.getByRole("button", { name: "dead-node-seat 자리 지우기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 자리를 목록에서 지울까요?",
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
    expect(screen.queryByRole("link", { name: "대화 런타임" })).toBe(null);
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
    const user = await setupUser();
    const target = tokenOf({ seat: "runtime-a" });
    renderAt(
      PAGE,
      tokenServer([target], {
        revoke: () => apiError(403, "FORBIDDEN", "Not allowed"),
      }).routes,
    );
    await list();
    await user.click(
      screen.getByRole("button", { name: "runtime-a 자리 연결 끊기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 자리의 연결을 끊을까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "연결 끊기" }));
    expect(await toastSaid()).toBe(
      "설치 설정 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    const [row] = await rows();
    expect(within(row as HTMLElement).getByText("쓰는 중")).toBeDefined();
  });
});
