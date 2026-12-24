import { afterEach, describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
const { channelSearch } = await import("./channel-search-open.ts");
const shipped = channelSearch.open;
afterEach(() => {
  channelSearch.open = shipped;
});

const SLACK = "/settings/workspace/integrations/slack";
const READING = `/v1/workspaces/${WORKSPACE_ID}/channel-reading`;
const reads: Routes = {
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack/config-token`]: () =>
    apiError(500, "INTERNAL", "not under test"),
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack-apps`]: () =>
    json(200, { items: [] }),
};

const section = async () =>
  within(await screen.findByRole("region", { name: "Slack 채널 읽기" }));
const days = "처음 읽는 기간(일)";
const posts = "한 번에 읽는 글(개)";
const typedIn = (element: HTMLElement) => (element as HTMLInputElement).value;

describe("how agents read Slack channels", () => {
  test("an admin saves both numbers, and sees what the server then says", async () => {
    const saving = Promise.withResolvers<void>();
    let stored = {
      channel_history_days: 7,
      channel_history_posts: 50,
      channel_search: false,
    };
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => {
        const admin = me(undefined, "admin");
        return json(200, {
          ...admin,
          workspace: admin.workspace && {
            ...admin.workspace,
            settings: { ...admin.workspace.settings, ...stored },
          },
        });
      },
      [`POST ${READING}`]: async (request: Request) => {
        stored = (await request.json()) as typeof stored;
        await saving.promise;
        return json(200, { ...stored, receipt_id: crypto.randomUUID() });
      },
    });
    const user = await setupUser();
    const within_ = await section();
    const input = within_.getByLabelText(days);
    expect(typedIn(input)).toBe("7");
    expect(typedIn(within_.getByLabelText(posts))).toBe("50");
    await user.clear(input);
    await user.type(input, "14");
    const save = within_.getByRole("button", { name: "저장" });
    await user.click(save);
    await waitFor(() =>
      expect(save.getAttribute("aria-disabled")).toBe("true"),
    );
    saving.resolve();
    await screen.findByText("Slack 채널 읽기를 저장했습니다.");
    expect(
      api.calls.filter((call) => call.path === READING).map((c) => c.body),
    ).toEqual([
      // The search switch beside it goes as it is stored.
      {
        channel_history_days: 14,
        channel_history_posts: 50,
        channel_search: false,
      },
    ]);
    await waitFor(() => expect(typedIn(input)).toBe("14"));
  });

  test("a number out of bounds is said at its field and not sent", async () => {
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
    });
    const user = await setupUser();
    const within_ = await section();
    const input = within_.getByLabelText(posts);
    for (const typed of ["101", "1.5"]) {
      await user.clear(input);
      await user.type(input, typed);
      await user.click(within_.getByRole("button", { name: "저장" }));
      expect(
        within_.getByText("1부터 100까지의 정수로 정하세요.") !== null,
      ).toBe(true);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(api.calls.some((call) => call.path === READING)).toBe(false);
    }
  });

  test("a member reads the numbers and cannot change them", async () => {
    renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const input = (await section()).getByLabelText(days);
    expect(typedIn(input)).toBe("7");
    expect((input as HTMLInputElement).disabled).toBe(true);
  });

  test("[보안] an admin turns the search of public channels off, the numbers going as they are stored, and reads that installed apps need approval", async () => {
    channelSearch.open = true;
    const saving = Promise.withResolvers<void>();
    let on = true;
    const { api } = renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => {
        const admin = me(undefined, "admin");
        return json(200, {
          ...admin,
          workspace: admin.workspace && {
            ...admin.workspace,
            settings: { ...admin.workspace.settings, channel_search: on },
          },
        });
      },
      [`POST ${READING}`]: async (request: Request) => {
        const sent = (await request.json()) as { channel_search: boolean };
        on = sent.channel_search;
        await saving.promise;
        return json(200, { ...sent, receipt_id: crypto.randomUUID() });
      },
    });
    const user = await setupUser();
    const box = await screen.findByRole("region", { name: "Slack 채널 검색" });
    const toggle = within(box).getByRole("switch", {
      name: "모든 공개 채널에서 찾기",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(box.textContent).toContain("다시 승인해야 검색합니다");
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    saving.resolve();
    await screen.findByText("Slack 채널 검색을 저장했습니다.");
    expect(
      api.calls.filter((call) => call.path === READING).map((c) => c.body),
    ).toEqual([
      {
        channel_history_days: 7,
        channel_history_posts: 50,
        channel_search: false,
      },
    ]);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("[보안] a member reads the search switch and gets no working one", async () => {
    channelSearch.open = true;
    renderAt(SLACK, {
      ...reads,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const box = await screen.findByRole("region", { name: "Slack 채널 검색" });
    const toggle = within(box).getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled")).toBe(true);
  });

  test("[보안] no search switch shows, to an admin or a member, while the apps Werft makes do not ask for the search", async () => {
    const { BOT_SCOPES } = await import("@werft-ai/contracts");
    expect(shipped).toBe(
      (BOT_SCOPES as readonly string[]).includes("search:read.public"),
    );
    channelSearch.open = false;
    for (const who of [me(undefined, "admin"), memberMe()]) {
      renderAt(SLACK, { ...reads, "GET /v1/auth/me": () => json(200, who) });
      await section();
      expect(document.body.textContent).not.toContain("Slack 채널 검색");
      cleanup();
    }
  });

  test("the screen's bounds and first values are the contract's", async () => {
    const contract = await import("@werft-ai/contracts");
    const { CHANNEL_HISTORY } = await import("./workspace-channel-reading.tsx");
    const { CHANNELS_NAMED } = await import("./dm-topic.tsx");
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
