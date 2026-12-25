import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  SLACK_INTERACTION_ACTIONS,
  slackHomeActionsPayloadSchema,
} from "@werft-ai/contracts";
import type { LinkedSubject } from "@werft-ai/platform";
import { createHomePress } from "./slack-home-press.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const TEAM = "T0TEAM";
const PERSON = "U0PERSON";
const CONNECT = "https://console.example.test/settings/linked-accounts";
const APP = {
  workspaceId: WORKSPACE,
  slackAppId: randomUUID(),
  appId: "A0APP",
};

const linked: LinkedSubject = {
  status: "linked",
  linkedAccount: { id: randomUUID(), revision: 1 },
  userId: randomUUID(),
  workspaceId: WORKSPACE,
  role: "member",
};

const pressed = (actionId: string, value = "{}", view = {}) =>
  slackHomeActionsPayloadSchema.parse({
    type: "block_actions",
    api_app_id: APP.appId,
    team: { id: TEAM },
    user: { id: PERSON },
    container: { type: "view", view_id: "V0HOME" },
    view: { id: "V0HOME", type: "home", ...view },
    trigger_id: "trigger-1",
    actions: [{ action_id: actionId, value }],
  });

function harness(
  options: { link?: LinkedSubject; user?: Record<string, unknown> } = {},
) {
  const windows: { over: "tab" | "window"; view: Record<string, unknown> }[] =
    [];
  const results: string[] = [];
  const work: Promise<void>[] = [];
  const press = createHomePress(
    {
      ok: (result) => ({ kind: "ok", body: { ok: true }, result }),
      defer: (run) => {
        work.push(run());
      },
      botToken: async () => "bot-credential",
      localeOf: async () => "ko",
      failed: () => {},
      handled: (_agentId, outcome) => {
        if (outcome.kind === "ok") results.push(outcome.result);
      },
    },
    {
      slack: {
        userInfo: async (_credential, id) => ({
          id,
          team_id: TEAM,
          ...options.user,
        }),
        openView: async (_credential, { view }) => {
          windows.push({ over: "tab", view });
          return { viewId: "V1" };
        },
        pushView: async (_credential, { view }) => {
          windows.push({ over: "window", view });
          return { viewId: "V2" };
        },
      },
      links: { resolveLinkedSubject: async () => options.link ?? linked },
      logger: { warn() {} },
      connectUrl: CONNECT,
    },
  );
  return {
    windows,
    results,
    press: async (...args: Parameters<typeof pressed>) => {
      const answered = await press(AGENT, APP, pressed(...args));
      await Promise.all(work);
      return answered.kind === "ok" ? answered.result : answered.kind;
    },
  };
}

const ACTIONS = Object.values(SLACK_INTERACTION_ACTIONS).filter(
  (id) => id.startsWith("home.") && id !== SLACK_INTERACTION_ACTIONS.homeLink,
);

describe("a press on the Home tab", () => {
  test.each(ACTIONS)(
    "%s does nothing for one who is not confirmed, and tells them alone",
    async (action) => {
      for (const [options, kind, text] of [
        [
          { user: { is_restricted: true } },
          "unconfirmed",
          "구성원인지 확인하지",
        ],
        [
          { link: { ...linked, status: "disabled" } },
          "unconfirmed",
          "구성원인지",
        ],
        [{ link: { status: "unlinked" } }, "unlinked", CONNECT],
        [{ link: { ...linked, status: "stale" } }, "stale", CONNECT],
      ] as [Parameters<typeof harness>[0], string, string][]) {
        const h = harness(options);
        expect(await h.press(action)).toBe("accepted");
        expect(h.results).toEqual([`home:refused:${kind}`]);
        expect(h.windows).toHaveLength(1);
        expect(JSON.stringify(h.windows[0]?.view)).toContain(text);
      }
    },
  );

  test("in a window, it is told over that window", async () => {
    const h = harness({ link: { status: "unlinked" } });
    await h.press("home.stop_work", "{}", { type: "modal" });
    expect(h.windows.map(({ over }) => over)).toEqual(["window"]);
  });

  test("a button that only opens a page, and one the tab does not have, do nothing", async () => {
    const h = harness();
    expect(await h.press("home.link")).toBe("ignored");
    expect(await h.press("permission.allow")).toBe("ignored");
    expect(h.results).toEqual([]);
    expect(h.windows).toEqual([]);
  });
});
