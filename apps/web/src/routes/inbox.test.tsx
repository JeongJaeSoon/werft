import { describe, expect, test } from "bun:test";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const signedOut = () =>
  apiError(401, "UNAUTHORIZED", "Authentication is required");

type Calls = readonly { readonly path: string; readonly search: string }[];

/** Reads only the overview makes: usage, its cards and its lists. */
const overviewReads = (calls: Calls) =>
  calls
    .filter(
      (call) =>
        call.path === "/v1/usage/summary" ||
        call.path === "/v1/limits" ||
        call.path === "/v1/linked-accounts" ||
        call.path === "/v1/my-teams" ||
        (call.path === "/v1/sessions" &&
          ["?status=running", "?status=idle"].includes(call.search)),
    )
    .map((call) => `${call.path}${call.search}`);

function apiKeyMe(): AuthMeResponse {
  return {
    ...me(),
    principal: {
      kind: "api_key",
      id: "key-1",
      owner_id: crypto.randomUUID(),
      workspace_id: WORKSPACE_ID,
      scopes: me().scopes,
    },
    user: null,
    permissions: [],
  };
}

async function settledInbox() {
  await screen.findByRole("heading", { level: 1, name: "수신함" });
  await screen.findByText("지금 답할 요청이 없습니다");
  // Let any read the page would start go out before counting what did not.
  await Bun.sleep(50);
}

describe("첫 화면", () => {
  test("관리자가 아닌 사람은 /에서 수신함으로 넘어가고 현황 읽기를 하나도 부르지 않는다", async () => {
    const { api, history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await settledInbox();
    expect(history.location.pathname).toBe("/inbox");
    expect(history.length).toBe(1);
    expect(screen.queryByRole("heading", { name: "홈" })).toBeNull();
    expect(overviewReads(api.calls)).toEqual([]);
  });

  test("API 키로 들어온 사람도 역할이 없어 수신함으로 넘어간다", async () => {
    const { api, history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, apiKeyMe()),
    });
    await settledInbox();
    expect(history.location.pathname).toBe("/inbox");
    expect(overviewReads(api.calls)).toEqual([]);
  });

  test("관리자는 / 현황을 본다", async () => {
    const { api, history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    await screen.findByRole("heading", { level: 1, name: "홈" });
    expect(history.location.pathname).toBe("/");
    await waitFor(() =>
      expect(overviewReads(api.calls)).toContain("/v1/linked-accounts"),
    );
  });

  test("수신함은 답할 수 있는 요청을 세션 이름 줄로 보인다", async () => {
    renderAt("/inbox", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/pending-requests": () =>
        json(200, {
          items: [
            {
              session_id: crypto.randomUUID(),
              session_title: "hello.txt 만들고 commit",
              agent_name: "Reviewer",
              request: {
                kind: "permission",
                request_id: "req-1",
                turn_id: "turn-1",
                attempt_id: "attempt-1",
                created_at: "2026-10-23T09:00:00.000Z",
                expires_at: "2026-10-23T09:30:00.000Z",
                tool: "Bash",
                input: { command: "ls" },
                answerable: true,
              },
            },
          ],
          more: false,
        }),
    });
    await screen.findByRole("heading", { level: 1, name: "수신함" });
    const inbox = await screen.findByRole("region", {
      name: /^답이 필요한 요청/,
    });
    expect(inbox.textContent).toContain("hello.txt 만들고 commit");
  });
});

describe("로그인 뒤 주소", () => {
  async function signIn(path: string, who: () => AuthMeResponse) {
    const { principal } = who();
    if (principal.kind !== "user") throw new Error("a password names a user");
    let signedIn = false;
    const harness = renderAt(path, {
      "GET /v1/auth/login-methods": () =>
        json(200, { password: "on", providers: [] }),
      "GET /v1/auth/me": () => (signedIn ? json(200, who()) : signedOut()),
      "POST /v1/auth/login": () => {
        signedIn = true;
        return json(200, {
          user_id: who().user?.id,
          workspace_id: who().workspace?.id,
          role: principal.role,
          scopes: who().scopes,
          expires_at: "2026-10-12T00:00:00.000Z",
        });
      },
    });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이메일"), "a@example.com");
    await user.type(screen.getByLabelText("비밀번호"), "pw");
    await user.click(screen.getByRole("button", { name: "로그인" }));
    return harness;
  }

  test("돌아갈 곳 없이 로그인하면 관리자도 수신함으로 간다", async () => {
    const { history } = await signIn("/login", me);
    await screen.findByRole("heading", { level: 1, name: "수신함" });
    expect(history.location.pathname).toBe("/inbox");
  });

  test("돌아갈 곳이 있으면 그곳이 먼저다", async () => {
    const { history } = await signIn(
      `/login?redirect=${encodeURIComponent("/agents")}`,
      memberMe,
    );
    await screen.findByRole("heading", { level: 1, name: "에이전트" });
    expect(history.location.pathname).toBe("/agents");
  });

  test("다른 출처를 가리키는 돌아갈 곳은 버리고 수신함으로 간다", async () => {
    const { history } = await signIn(
      `/login?redirect=${encodeURIComponent("//evil.example")}`,
      memberMe,
    );
    await screen.findByRole("heading", { level: 1, name: "수신함" });
    expect(history.location.pathname).toBe("/inbox");
    expect(history.location.href).toBe("/inbox");
  });

  test("관리자가 아닌 사람이 돌아갈 곳 /로 로그인해도 수신함으로 넘어간다", async () => {
    const { api, history } = await signIn(
      `/login?redirect=${encodeURIComponent("/")}`,
      memberMe,
    );
    await settledInbox();
    expect(history.location.pathname).toBe("/inbox");
    expect(overviewReads(api.calls)).toEqual([]);
  });

  test("관리자가 돌아갈 곳 /로 로그인하면 현황을 본다", async () => {
    const { history } = await signIn(
      `/login?redirect=${encodeURIComponent("/")}`,
      me,
    );
    await screen.findByRole("heading", { level: 1, name: "홈" });
    expect(history.location.pathname).toBe("/");
  });
});
