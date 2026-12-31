import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  SLACK_APPROVALS,
  slackApprovals,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const SLACK = "/settings/workspace/integrations/slack";
const READING = `/v1/workspaces/${WORKSPACE_ID}/channel-reading`;
const reads: Routes = {
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack/config-token`]: () =>
    apiError(500, "INTERNAL", "not under test"),
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack-apps`]: () =>
    json(200, { items: [] }),
};

/** Apps that wait for approval, each for the one feature named. */
const approvals =
  (...apps: [name: string, feature: "channel_search" | "reactions"][]) =>
  (request: Request) =>
    json(
      200,
      slackApprovals(
        apps.map(([name, feature]) => ({
          slack_app_id: crypto.randomUUID(),
          agent: { id: crypto.randomUUID(), name },
          team_name: null,
          state: "needs_approval",
          missing_features: [{ feature, scopes: [feature] }],
          last_started: null,
          last_approved: null,
        })),
        new URL(request.url).searchParams,
      ),
    );

const days = "처음 읽는 기간";
const posts = "한 번에 읽는 글 수";
const change = (name: string) =>
  screen.findByRole("button", { name: `${name} 변경` });
const typedIn = (element: HTMLElement) => (element as HTMLInputElement).value;

describe("how agents read Slack channels", () => {
  test("an owner saves the number they changed, and sees what the server then says", async () => {
    const saving = Promise.withResolvers<void>();
    let stored = {
      channel_history_days: 7,
      channel_history_posts: 50,
      channel_search: false,
    };
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => {
        const admin = me(undefined, "owner");
        return json(200, {
          ...admin,
          workspace: admin.workspace && {
            ...admin.workspace,
            settings: { ...admin.workspace.settings, ...stored },
          },
        });
      },
      [`POST ${READING}`]: async (request: Request) => {
        stored = { ...stored, ...((await request.json()) as object) };
        await saving.promise;
        return json(200, { ...stored, receipt_id: crypto.randomUUID() });
      },
    });
    const user = await setupUser();
    expect(await screen.findByText("7일")).toBeTruthy();
    await user.click(await change(days));
    const input = screen.getByRole("spinbutton", { name: days });
    expect(typedIn(input)).toBe("7");
    // Another owner's save, after this screen was read.
    stored.channel_history_posts = 80;
    await user.clear(input);
    await user.type(input, "14");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect((input as HTMLInputElement).disabled).toBe(true),
    );
    saving.resolve();
    await screen.findByText("채널 읽기 범위를 저장했습니다.");
    expect(await screen.findByText("14일")).toBeTruthy();
    // Nothing changed since, so nothing more to send.
    await user.click(await change(days));
    await user.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The fold has the other number, as the other owner left it.
    await user.click(screen.getByRole("button", { name: /^고급/ }));
    expect(screen.getByText("80개")).toBeTruthy();
    expect(
      api.calls.filter((call) => call.path === READING).map((c) => c.body),
    ).toEqual([{ channel_history_days: 14 }]);
  });

  test("a number out of bounds is said at its field and not sent", async () => {
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: /^고급/ }));
    await user.click(await change(posts));
    const input = screen.getByRole("spinbutton", { name: posts });
    for (const typed of ["101", "1.5"]) {
      await user.clear(input);
      await user.type(input, typed);
      await user.click(screen.getByRole("button", { name: "저장" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "1부터 100까지의 정수로 정하세요.",
      );
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(api.calls.some((call) => call.path === READING)).toBe(false);
    }
  });

  test("a member reads the numbers and cannot change them", async () => {
    renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    expect(await screen.findByText("7일")).toBeTruthy();
    const button = await change(days);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await (await setupUser()).click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("[보안] an owner turns the search of public channels off, sending that switch alone, and reads that installed apps need approval", async () => {
    const saving = Promise.withResolvers<void>();
    let on = true;
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => {
        const admin = me(undefined, "owner");
        return json(200, {
          ...admin,
          workspace: admin.workspace && {
            ...admin.workspace,
            settings: { ...admin.workspace.settings, channel_search: on },
          },
        });
      },
      [`GET ${SLACK_APPROVALS}`]: approvals(
        ["정산 도우미", "channel_search"],
        ["문의 분류", "channel_search"],
        ["리뷰 도우미", "reactions"],
        ["배포 도우미", "channel_search"],
      ),
      [`POST ${READING}`]: async (request: Request) => {
        const sent = (await request.json()) as { channel_search: boolean };
        on = sent.channel_search;
        await saving.promise;
        return json(200, {
          channel_history_days: 7,
          channel_history_posts: 50,
          ...sent,
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const user = await setupUser();
    const box = await screen.findByRole("list", { name: "공개 채널 검색" });
    const toggle = within(box).getByRole("switch", {
      name: "공개 채널 검색",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // 리뷰 도우미 waits for another permission.
    expect(
      await within(box).findByText("다시 승인해야 하는 앱 3개"),
    ).toBeDefined();
    expect(box.textContent).toContain("정산 도우미, 문의 분류 외 1개. Slack에");
    expect(box.textContent).not.toContain("리뷰 도우미");
    expect(
      within(box)
        .getByRole("link", { name: "승인하러 가기" })
        .getAttribute("href"),
    ).toBe("/agents/slack-approvals?feature=channel_search");
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    saving.resolve();
    await screen.findByText("공개 채널 검색을 저장했습니다.");
    expect(
      api.calls.filter((call) => call.path === READING).map((c) => c.body),
    ).toEqual([{ channel_search: false }]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(box.textContent).not.toContain("다시 승인해야 하는 앱");
  });

  test("with no app to approve for the search, no row and no link to the approvals", async () => {
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      [`GET ${SLACK_APPROVALS}`]: approvals(["리뷰 도우미", "reactions"]),
    });
    const box = await screen.findByRole("list", { name: "공개 채널 검색" });
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.path === SLACK_APPROVALS &&
            call.search.includes("feature=channel_search"),
        ),
      ).toBe(true),
    );
    expect(box.textContent).not.toContain("다시 승인해야 하는 앱");
    expect(within(box).queryByRole("link")).toBeNull();
  });

  test("[보안] a member reads the search switch and gets no working one", async () => {
    renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const box = await screen.findByRole("list", { name: "공개 채널 검색" });
    const toggle = within(box).getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled")).toBe(true);
  });

  test("the screen's bounds and first values are the contract's", async () => {
    const contract = await import("@werft-ai/contracts");
    const { CHANNEL_HISTORY } = await import("./workspace-channel-reading.tsx");
    const { CHANNELS_NAMED } = await import("../components/found-channels.ts");
    expect(CHANNEL_HISTORY).toEqual({
      channel_history_days: {
        first: contract.CHANNEL_HISTORY_DEFAULT_DAYS as 7,
        max: contract.CHANNEL_HISTORY_MAX_DAYS as 90,
      },
      channel_history_posts: {
        first: contract.CHANNEL_HISTORY_DEFAULT_POSTS as 50,
        max: contract.CHANNEL_HISTORY_MAX_POSTS as 100,
      },
    });
    expect(CHANNELS_NAMED).toBe(contract.ANSWER_CHANNELS_NAMED);
  });
});
