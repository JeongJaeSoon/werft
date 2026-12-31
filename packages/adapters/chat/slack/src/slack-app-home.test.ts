import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SLACK_FEATURES, type UserLocale } from "@werft-ai/contracts";
import type {
  LinkedSubject,
  SurfaceBindingRecord,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { createSlackAppHomeHandler } from "./slack-app-home.ts";
import {
  type HomeAccounts,
  type HomeViewer,
  type HomeWork,
  slackAppHomeView,
} from "./slack-home-view.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const INSTALLATION = randomUUID();
const OTHER_INSTALLATION = randomUUID();
const SETTINGS = "https://console.example.test/agents/a?tab=slack";
const CONNECT = "https://console.example.test/settings/linked-accounts";
const NOW = new Date("2026-12-26T00:00:00Z");
const OPENED = { type: "app_home_opened", user: "U0OPENER", tab: "home" };

const WORK: HomeWork = {
  waiting: [],
  running: [
    {
      sessionId: randomUUID(),
      title: "Release notes for January",
      place: { kind: "web" },
      state: "running",
      since: NOW,
      permalink: null,
      webUrl: null,
      stopLinkId: null,
    },
  ],
  scheduled: [],
  unread: false,
};
const ACCOUNTS: HomeAccounts = {
  slack: { id: randomUUID(), name: "jin", tenant: null },
  github: null,
  githubLinkable: true,
};

const linked: LinkedSubject = {
  status: "linked",
  linkedAccount: { id: randomUUID(), revision: 1 },
  userId: randomUUID(),
  workspaceId: WORKSPACE,
  role: "member",
};

function binding(over: Partial<SurfaceBindingRecord>): SurfaceBindingRecord {
  return {
    id: randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    installationId: INSTALLATION,
    channelId: "C0HOME",
    channelKind: "public_channel",
    mode: "on",
    status: "ready",
    home: false,
    ...over,
  } as SurfaceBindingRecord;
}

function claimOf(event: Record<string, unknown>): SurfaceInboundClaim {
  return {
    id: randomUUID(),
    claimToken: randomUUID(),
    attempts: 1,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    slackAppId: randomUUID(),
    teamId: "T0TEAM",
    appId: "A0APP",
    eventId: "Ev0HOME",
    eventType: String(event.type),
    eventSubtype: null,
    eventTime: null,
    conversationKey: null,
    payload: { event },
    installationStatus: "verified",
    traceContext: null,
  };
}

function harness(
  options: {
    locale?: UserLocale | null;
    dropped?: boolean;
    credential?: string | null;
    botScopes?: string[];
    user?: Record<string, unknown>;
    link?: LinkedSubject;
    refused?: boolean;
  } = {},
) {
  const published: { userId: string; view: Record<string, unknown> }[] = [];
  const passed: string[] = [];
  const asked: unknown[] = [];
  const read: unknown[] = [];
  const handle = createSlackAppHomeHandler({
    agents: {
      resolveSlackEvent: async () =>
        options.dropped
          ? { status: "dropped", reason: "not_installed" }
          : ({
              status: "resolved",
              workspaceId: WORKSPACE,
              agentId: AGENT,
              installationId: INSTALLATION,
              botUserId: "U0BOT",
            } as never),
    },
    apps: {
      manifestAgent: async () => ({
        id: AGENT,
        name: "Release notes",
        slug: "release-notes",
        role: "Writes the release notes",
      }),
      findForAgent: async () =>
        ({ botScopes: options.botScopes ?? [] }) as never,
    },
    bindings: {
      list: async () => [
        binding({ channelId: "C0HOME", home: true }),
        binding({ channelId: "C0OFF", mode: "off" }),
        binding({ channelId: "C0WAIT", status: "pending_approval" }),
        binding({ channelId: "G0PRIV", channelKind: "private_channel" }),
        binding({ channelId: null, channelKind: "dm" }),
        binding({ channelId: "C0ELSE", installationId: OTHER_INSTALLATION }),
        binding({ channelId: "C0OPEN" }),
        binding({ channelId: "C0CODE" }),
      ],
    },
    links: { resolveLinkedSubject: async () => options.link ?? linked },
    readers: {
      readerLocale: async (reader) => {
        asked.push(reader);
        return options.locale === undefined ? "ja" : options.locale;
      },
    },
    slack: {
      userInfo: async (_credential, id) => ({
        id,
        team_id: "T0TEAM",
        ...options.user,
      }),
      publishView: async (_credential, input) => {
        if (options.refused) throw new Error("ratelimited");
        published.push(input);
      },
    },
    botToken: async () =>
      options.credential === undefined ? "bot-credential" : options.credential,
    home: {
      work: async (person, at) => {
        read.push([person, at]);
        return WORK;
      },
      accounts: async (person, at) => {
        read.push([person, at]);
        return ACCOUNTS;
      },
      codeChannels: async (workspaceId, channelIds) =>
        new Set(
          workspaceId === WORKSPACE
            ? channelIds.filter((id) => id === "C0CODE")
            : [],
        ),
    },
    settingsUrl: () => SETTINGS,
    connectUrl: CONNECT,
    logger: { warn() {} },
    now: () => NOW,
    next: async (claim) => {
      passed.push(claim.eventType);
    },
  });
  return { handle, published, passed, asked, read };
}

const drawnFor = (viewer: HomeViewer, locale: UserLocale = "ja") =>
  slackAppHomeView({
    locale,
    role: "Writes the release notes",
    botUserId: "U0BOT",
    channelIds: ["C0HOME", "C0OPEN"],
    settingsUrl: SETTINGS,
    connectUrl: CONNECT,
    emoji: false,
    viewer,
    now: NOW,
  });

describe("opening the Home tab", () => {
  test("tells of emoji once the app may read them", async () => {
    for (const [botScopes, told] of [
      [["chat:write"], false],
      [["chat:write", ...SLACK_FEATURES.quick_asks.scopes], true],
    ] as const) {
      const h = harness({
        botScopes: [...botScopes],
        link: { status: "unlinked" },
      });
      await h.handle(claimOf(OPENED));
      expect(JSON.stringify(h.published).includes("🔍")).toBe(told);
    }
  });

  test.each([
    ["unlinked", { link: { status: "unlinked" } }],
    ["stale", { link: { ...linked, status: "stale" } }],
    ["unconfirmed", { user: { is_restricted: true } }],
    ["unconfirmed", { link: { ...linked, status: "disabled" } }],
  ] as ["unlinked" | "stale" | "unconfirmed", Parameters<typeof harness>[0]][])(
    "draws what one %s may see, in their language, naming only the ready public channels of this install and no code channel",
    async (kind, options) => {
      const h = harness(options);
      await h.handle(claimOf(OPENED));
      expect(h.asked).toEqual([
        {
          workspaceId: WORKSPACE,
          teamId: "T0TEAM",
          surfaceUserId: "U0OPENER",
          agentId: AGENT,
        },
      ]);
      expect(h.published).toEqual([
        { userId: "U0OPENER", view: drawnFor({ kind }) },
      ]);
      expect(h.read).toEqual([]);
      expect(h.passed).toEqual([]);
    },
  );

  test("draws a confirmed person's own work and accounts, read as them", async () => {
    const h = harness();
    const claim = claimOf(OPENED);
    await h.handle(claim);
    const person = {
      kind: "confirmed",
      userId: (linked as { userId: string }).userId,
      role: "member",
    };
    const at = {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      slackAppId: claim.slackAppId,
      appId: "A0APP",
      teamId: "T0TEAM",
      slackUserId: "U0OPENER",
    };
    expect(h.read).toEqual([
      [person, at],
      [person, at],
    ]);
    expect(h.published).toEqual([
      {
        userId: "U0OPENER",
        view: drawnFor({ kind: "confirmed", work: WORK, accounts: ACCOUNTS }),
      },
    ]);
    expect(JSON.stringify(h.published)).toContain("Release notes for January");
  });

  test("an opener with no Werft language reads the deployment's", async () => {
    const h = harness({ locale: null, link: { status: "unlinked" } });
    await h.handle(claimOf(OPENED));
    expect(h.published[0]?.view).toEqual(drawnFor({ kind: "unlinked" }, "en"));
  });

  test("the Messages tab, an unknown agent, no bot token or no opener draw nothing and pass nothing on", async () => {
    for (const [options, event] of [
      [{}, { ...OPENED, tab: "messages" }],
      [{ dropped: true }, OPENED],
      [{ credential: null }, OPENED],
      [{}, { type: "app_home_opened", tab: "home" }],
    ] as const) {
      const h = harness(options);
      await h.handle(claimOf(event));
      expect(h.published).toEqual([]);
      expect(h.passed).toEqual([]);
    }
  });

  test("any other event goes on to the next handler", async () => {
    const h = harness();
    await h.handle(claimOf({ type: "message", user: "U0OPENER", text: "hi" }));
    expect(h.passed).toEqual(["message"]);
    expect(h.published).toEqual([]);
  });

  test("a refused publish is thrown, so the event is tried again", async () => {
    await expect(
      harness({ refused: true }).handle(claimOf(OPENED)),
    ).rejects.toThrow("ratelimited");
  });
});
