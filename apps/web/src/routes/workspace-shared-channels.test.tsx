import { expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const SLACK = "/settings/workspace/integrations/slack";
const SHARED = `/v1/workspaces/${WORKSPACE_ID}/shared-channels`;
const reads: Routes = {
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack/config-token`]: () =>
    apiError(500, "INTERNAL", "not under test"),
  [`GET /v1/workspaces/${WORKSPACE_ID}/slack-apps`]: () =>
    json(200, { items: [] }),
};
const section = async () =>
  within(
    await screen.findByRole("region", { name: "다른 조직과 함께 쓰는 채널" }),
  );
const CALLS = "에이전트 부르기";
const TOOLS = "연결한 도구 쓰기";
const FILES = "파일 올리기";
const NEEDS_CALLS = "에이전트 부르기를 켜야 쓸 수 있습니다.";

test("an owner's switch sends itself alone, and turning calls off locks the other two without losing what they were", async () => {
  let stored = {
    shared_channel_calls: true,
    shared_channel_tools: false,
    shared_channel_files: false,
  };
  const { api } = renderAt(SLACK, {
    ...reads,
    "GET /v1/auth/me": () => {
      const admin = me();
      return json(200, {
        ...admin,
        workspace: admin.workspace && {
          ...admin.workspace,
          settings: { ...admin.workspace.settings, ...stored },
        },
      });
    },
    [`POST ${SHARED}`]: async (request: Request) => {
      stored = { ...stored, ...((await request.json()) as object) };
      return json(200, { ...stored, receipt_id: crypto.randomUUID() });
    },
  });
  const user = await setupUser();
  const one = async (name: string) =>
    (await section()).getByRole("switch", { name }) as HTMLButtonElement;
  const press = async (name: string, then: string) => {
    await user.click(await one(name));
    await waitFor(async () =>
      expect((await one(name)).getAttribute("aria-checked")).toBe(then),
    );
  };
  await one(TOOLS);
  // Another owner's save, after this screen was read.
  stored.shared_channel_files = true;
  await press(TOOLS, "true");
  expect((await one(FILES)).getAttribute("aria-checked")).toBe("true");
  await press(CALLS, "false");
  for (const name of [TOOLS, FILES]) {
    const locked = await one(name);
    expect([locked.disabled, locked.getAttribute("aria-checked")]).toEqual([
      true,
      "false",
    ]);
  }
  expect((await section()).getAllByText(NEEDS_CALLS)).toHaveLength(2);
  await press(CALLS, "true");
  expect((await one(TOOLS)).getAttribute("aria-checked")).toBe("true");
  expect(
    api.calls.filter((call) => call.path === SHARED).map((call) => call.body),
  ).toEqual([
    { shared_channel_tools: true },
    { shared_channel_calls: false },
    { shared_channel_calls: true },
  ]);
});

test("a member reads the three and cannot change them", async () => {
  renderAt(SLACK, {
    ...reads,
    "GET /v1/auth/me": () => json(200, memberMe()),
  });
  const switches = (await section()).getAllByRole(
    "switch",
  ) as HTMLButtonElement[];
  expect(switches.map((one) => one.disabled)).toEqual([true, true, true]);
});
