import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Locator, Page, Request, Route } from "playwright-core";
import fixtures from "../../apps/web/src/demo/fixtures.json" with {
  type: "json",
};
import { agentOverviewEn } from "../../apps/web/src/i18n/agent-overview.ts";
import { agentSkillsEn } from "../../apps/web/src/i18n/agent-skills.ts";
import { authEn } from "../../apps/web/src/i18n/auth.ts";
import { commonEn } from "../../apps/web/src/i18n/common.ts";
import { errorsEn } from "../../apps/web/src/i18n/errors.ts";
import { membersEn } from "../../apps/web/src/i18n/members.ts";
import { shellEn } from "../../apps/web/src/i18n/shell.ts";
import { MESSAGE_FILES_MAX } from "../../packages/contracts/src/domain/turn-file-unread.ts";
import { CONSOLE_ROLES } from "../../packages/contracts/src/shared/console-menu.ts";
import { ERROR_GUIDANCE_BY_LOCALE } from "../../packages/react/src/components/feedback/error-guidance.ts";
import { MODEL_CALLS_MESSAGES } from "../../packages/react/src/components/operations/model-calls/messages.ts";
import { sessionFilesEn } from "../../packages/react/src/messages/session-files.ts";
import { talkEn } from "../../packages/react/src/messages/talk.ts";
import axeBaseline from "./axe-baseline.json" with { type: "json" };
import {
  apiError,
  type Console,
  closePage,
  openPage,
  startConsole,
} from "./harness.ts";

/**
 * What the console does when the API answers other than the fixtures do, in
 * a real browser: the later of two tabs is told someone changed it first, a
 * 401 sends the reader to sign in, a 500 and a dropped connection say so and
 * a retry recovers, a confirm pressed twice sends one request, and an invite's
 * token stays out of every request address. Files go with a message by the
 * real file window, a drop and a paste. Also what only a laid-out page
 * shows: a long conversation and a long description stay in their boxes.
 * Messages are the i18n tables' own entries, in English.
 */

const GUIDANCE = ERROR_GUIDANCE_BY_LOCALE.en;
const TIMEOUT = 60_000;
let site: Console;

beforeAll(async () => {
  site = await startConsole();
});
afterAll(async () => {
  await site?.close();
});

/** A test whose pages are closed, their traces kept, however it ends. */
function scene(
  name: string,
  body: (
    open: (view?: {
      readonly width: number;
      readonly height?: number;
    }) => Promise<Page>,
  ) => Promise<void>,
) {
  test(
    name,
    async () => {
      const pages: Page[] = [];
      try {
        await body(async (view) => {
          const page = await openPage(site, view);
          pages.push(page);
          return page;
        });
      } finally {
        for (const [index, page] of pages.entries()) {
          await closePage(page, `${name}-${index}`);
        }
      }
    },
    TIMEOUT,
  );
}

type Member = { user_id: string; display_name: string; role: string };
const members = (
  fixtures.responses["/v1/members"] as { json: { items: Member[] } }
).json.items;
/** A member the fixtures let the viewer make an owner. */
const found = members.find((member) => member.display_name === "김도현");
if (!found) throw new Error("the fixtures lost 김도현");
const doHyun = found;
const MEMBER_PATH = `/v1/members/${doHyun.user_id}`;
const madeAdmin = membersEn["members.roleChanged"]
  .replace("{name}", doHyun.display_name)
  .replace("{role}", CONSOLE_ROLES.owner.en);

const changed = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...doHyun, role: "owner" }),
  });

/** Opens /members, asks to make 김도현 an owner and returns the confirm button. */
async function roleConfirm(page: Page) {
  await page.goto(`${site.url}/members`);
  await page
    .getByRole("button", {
      name: membersEn["members.menuFor"].replace("{name}", doHyun.display_name),
    })
    .click();
  await page
    .getByRole("menuitem", { name: membersEn["members.promote"] })
    .click();
  return page
    .getByRole("dialog")
    .getByRole("button", { name: membersEn["members.promote"] });
}

scene(
  "two tabs change one member: the later one is told someone changed it first",
  async (open) => {
    let answered = 0;
    const answer = (route: Route) => {
      answered += 1;
      return answered === 1
        ? changed(route)
        : apiError(route, 409, "REVISION_CONFLICT");
    };
    const first = await open();
    const second = await open();
    await first.route(`**${MEMBER_PATH}`, answer);
    await second.route(`**${MEMBER_PATH}`, answer);
    const firstConfirm = await roleConfirm(first);
    const secondConfirm = await roleConfirm(second);
    await firstConfirm.click();
    await first.getByText(madeAdmin).waitFor();
    await secondConfirm.click();
    await second.getByText(GUIDANCE.REVISION_CONFLICT).waitFor();
    expect(answered).toBe(2);
  },
);

scene("a 401 sends the reader to sign in", async (open) => {
  const page = await open();
  await page.route("**/v1/auth/me", (route) =>
    apiError(route, 401, "UNAUTHORIZED"),
  );
  await page.goto(`${site.url}/members`);
  await page.waitForURL((url) => url.pathname === "/login");
});

scene("a 500 says what failed and its retry reads again", async (open) => {
  const page = await open();
  let failing = true;
  await page.route("**/v1/members", (route) =>
    failing ? apiError(route, 500, "INTERNAL_ERROR") : route.fallback(),
  );
  await page.goto(`${site.url}/members`);
  await page.getByText(GUIDANCE.INTERNAL_ERROR).waitFor();
  failing = false;
  await page.getByRole("button", { name: commonEn["common.retry"] }).click();
  await page.getByText(doHyun.display_name).first().waitFor();
});

scene(
  "a dropped connection offers a retry, and the retry succeeds",
  async (open) => {
    const page = await open();
    // Dropped until the screen offers its retry: the client may try a read
    // again on its own first.
    let dropping = true;
    await page.route("**/v1/members", (route) =>
      dropping ? route.abort("connectionreset") : route.fallback(),
    );
    await page.goto(`${site.url}/members`);
    await page.getByText(errorsEn["error.NETWORK_ERROR"]).waitFor();
    dropping = false;
    await page.getByRole("button", { name: commonEn["common.retry"] }).click();
    await page.getByText(doHyun.display_name).first().waitFor();
  },
);

scene("a confirm pressed twice sends one request", async (open) => {
  const page = await open();
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === MEMBER_PATH
    )
      sent.push(request);
  });
  await page.route(`**${MEMBER_PATH}`, async (route) => {
    // Slow enough that the second press lands while the first is out.
    await Bun.sleep(500);
    await changed(route);
  });
  const confirm = await roleConfirm(page);
  await confirm.dblclick();
  await page.getByText(madeAdmin).waitFor();
  expect(sent).toHaveLength(1);
});

type Agents = { items: { id: string; name: string; description: string }[] };
const agentList = (
  fixtures.responses["/v1/agents?include=summary&limit=100"] as { json: Agents }
).json;
const [reviewer] = agentList.items;
if (!reviewer) throw new Error("the fixtures lost their agents");
const fulfil = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

const TOPIC = "00000000-0000-4000-8000-00d000000001";
/** A conversation several windows long. */
const LONG_TALK = {
  items: Array.from({ length: 20 }, (_, at) => {
    const minute = String(at).padStart(2, "0");
    return {
      kind: "message",
      id: `00000000-0000-4000-8000-00d1000000${minute}`,
      source: "web",
      sent_at: `2026-12-15T01:${minute}:00.000Z`,
      body: `Question ${at + 1}`,
      body_state: null,
      slack: null,
      mirror: "not_target",
      not_started: null,
      turns: [
        {
          id: `00000000-0000-4000-8000-00d2000000${minute}`,
          attempt: 1,
          state: "ended",
          waiting: null,
          started_at: `2026-12-15T01:${minute}:01.000Z`,
          ended_at: `2026-12-15T01:${minute}:09.000Z`,
          decision: "reply",
          end_reason: "decided",
          // The link carries hidden words ("opens in a new tab"): placed
          // absolutely, they are what stretched the page.
          answer: `Answer ${at + 1}\n\n${"A line of the answer. ".repeat(20)}[Source](https://example.com/)`,
        },
      ],
      topic_id: TOPIC,
      session_ids: [],
      threads: [],
    };
  }),
  next_cursor: null,
  topic_id: TOPIC,
  in_slack: null,
  hidden_topics: [],
  open: false,
  dm_enabled: true,
  rollout_on: true,
};

/** More threads than the list beside the conversation holds. */
const LONG_THREADS = {
  items: Array.from({ length: 40 }, (_, at) => ({
    id: `00000000-0000-4000-8000-00d3000000${String(at).padStart(2, "0")}`,
    started_at: "2026-12-15T01:00:00.000Z",
    last_activity_at: "2026-12-15T01:00:00.000Z",
    first_message: {
      source: "web",
      preview: `Thread ${at + 1}`,
      body_state: null,
    },
    open: false,
    slack_thread: null,
    group: "resting",
    session: null,
    from_talk: [],
  })),
  next_cursor: null,
};

for (const { width, height } of [
  { width: 1440, height: 900 },
  { width: 1440, height: 700 },
  { width: 1280, height: 800 },
  { width: 390, height: 900 },
]) {
  scene(
    `a long one-to-one conversation and its many threads scroll in their own boxes at ${width}×${height}`,
    async (open) => {
      const page = await open({ width, height });
      await page.route(
        (url) => url.pathname === `/v1/agents/${reviewer.id}/dm/talk`,
        (route) => fulfil(route, LONG_TALK),
      );
      await page.route(
        (url) => url.pathname === `/v1/agents/${reviewer.id}/dm/threads`,
        (route) => fulfil(route, LONG_THREADS),
      );
      await page.goto(`${site.url}/dm/${reviewer.id}`);
      await page.getByText("Answer 20", { exact: true }).waitFor();
      // Where there is no room beside the talk, the threads open over it.
      if (width >= 1200) await page.getByText("Thread 40").waitFor();
      const size = await page.evaluate(() => {
        const page = document.documentElement;
        const box = document.querySelector("[data-slot=dm-scroll] > section");
        return {
          pastWindow: page.scrollHeight - page.clientHeight,
          boxScrolls: box !== null && box.scrollHeight > box.clientHeight,
        };
      });
      expect(size).toEqual({ pastWindow: 0, boxScrolls: true });
    },
  );
}

scene("a phone's new conversation keeps each agent's state", async (open) => {
  const page = await open({ width: 390 });
  await page.route("**/v1/agents?*", (route) =>
    fulfil(route, {
      ...agentList,
      items: agentList.items.map((agent) => ({
        ...agent,
        description: "A description longer than the row. ".repeat(6).trim(),
      })),
    }),
  );
  await page.goto(`${site.url}/my-sessions`);
  await page
    .getByRole("button", { name: shellEn["shell.newChat"] })
    .filter({ visible: true })
    .first()
    .click();
  const row = page.getByRole("dialog").locator("[data-agent]").first();
  await row.waitFor();
  const past = await row.evaluate((element) => {
    const list = element.closest("[role=radiogroup]");
    const dot = element.querySelector("label > :last-child");
    if (!list || !dot) return null;
    const edge = list.getBoundingClientRect().left + list.clientWidth;
    const shown = dot.getBoundingClientRect();
    return {
      sideways: list.scrollWidth > list.clientWidth,
      dotInside: shown.width > 0 && shown.right <= edge,
    };
  });
  expect(past).toEqual({ sideways: false, dotInside: true });
});

const SESSION = "3a17c2d0-0000-4000-8000-000000000000";
const SESSION_AT = `/v1/sessions/${SESSION}` as const;

const dmBox = async (page: Page): Promise<Locator> => {
  await page.goto(`${site.url}/dm/${reviewer.id}`);
  return page.getByRole("main");
};

/** Each place a message is written, and how to come to it. */
const MESSAGE_BOXES: Record<string, (page: Page) => Promise<Locator>> = {
  "a one-to-one conversation": dmBox,
  async "a session"(page) {
    await page.route(`**${SESSION_AT}`, (route) =>
      fulfil(route, {
        ...fixtures.responses[SESSION_AT].json,
        status: "idle",
        current_turn_id: null,
        available_actions: ["message", "terminate"],
      }),
    );
    await page.goto(`${site.url}/sessions/${SESSION}`);
    return page.getByRole("main");
  },
  async "a new conversation"(page) {
    await page.goto(`${site.url}/my-sessions`);
    await page
      .getByRole("button", { name: shellEn["shell.newChat"] })
      .filter({ visible: true })
      .first()
      .click();
    return page.getByRole("dialog");
  },
  async "a new session"(page) {
    await page.goto(`${site.url}/agents/${reviewer.id}`);
    const name = agentOverviewEn["agent.newSession"];
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page
        .getByRole("button", {
          name: agentSkillsEn["agentSkills.actions"],
          exact: true,
        })
        .click();
      await page.getByRole("menuitem", { name }).click();
    } else await page.getByRole("button", { name }).click();
    return page.getByRole("dialog");
  },
};

/** Hands the element files the way a drop or a paste does. */
const give = (target: Locator, how: "drop" | "paste", name: string) =>
  target.evaluate(
    (element, { how, name }) => {
      const data = new DataTransfer();
      data.items.add(new File(["1"], name));
      const init = { bubbles: true, cancelable: true };
      if (how === "paste")
        element.dispatchEvent(
          new ClipboardEvent("paste", { ...init, clipboardData: data }),
        );
      else
        for (const type of ["dragover", "drop"])
          element.dispatchEvent(
            new DragEvent(type, { ...init, dataTransfer: data }),
          );
    },
    { how, name },
  );

/** The server keeps each file, by its name for an id. */
const keepsFiles = (page: Page) =>
  page.route("**/v1/files", (route) => {
    const name = decodeURIComponent(
      route.request().headers()["x-file-name"] ?? "",
    );
    return fulfil(route, { id: name, name, bytes: 1 });
  });

/** Picks the files in the window the + button opens. */
async function pick(page: Page, box: Locator, names: string[]) {
  const picking = page.waitForEvent("filechooser");
  await box.getByRole("button", { name: sessionFilesEn["attach.add"] }).click();
  await (await picking).setFiles(
    names.map((name) => ({
      name,
      mimeType: "text/csv",
      buffer: Buffer.from("1"),
    })),
  );
}

const uploaded = (box: Locator, name: string) =>
  box
    .getByRole("listitem")
    .filter({ hasText: name })
    .filter({ hasNotText: /\d%/ })
    .waitFor();

/** As many as a message takes, by their longest names. */
const LONG_NAMES = Array.from(
  { length: MESSAGE_FILES_MAX },
  (_, at) => `${"n".repeat(249)}${String(at).padStart(2, "0")}.csv`,
);

/** How far the page, or a scrolling box around `box`, goes sideways. */
const sideways = (box: Locator) =>
  box.evaluate((element) => {
    let most = document.documentElement.scrollWidth - window.innerWidth;
    for (let at = element.parentElement; at; at = at.parentElement)
      if (getComputedStyle(at).overflowX !== "visible")
        most = Math.max(most, at.scrollWidth - at.clientWidth);
    return most;
  });

for (const [place, come] of Object.entries(MESSAGE_BOXES)) {
  for (const width of [2560, 1440, 390]) {
    scene(
      `files with the longest names stay inside the message box of ${place} at ${width}`,
      async (open) => {
        const page = await open({ width });
        await keepsFiles(page);
        const box = (await come(page)).locator("[data-slot=attach-box]");
        await pick(page, box, LONG_NAMES);
        for (const name of LONG_NAMES) await uploaded(box, name);
        // Heard now: the names of the last that ended.
        expect(await sideways(box)).toBeLessThanOrEqual(0);
      },
    );
  }
}

scene(
  "a thread with a message moved out of it does not slide sideways on a phone",
  async (open) => {
    const page = await open({ width: 390 });
    const [turn] = fixtures.responses[`${SESSION_AT}/turns`].json.items;
    const { id, display_name } = fixtures.responses["/v1/auth/me"].json.user;
    // The reader's own message: what is over it stands at the right edge.
    const own = {
      ...turn,
      turn_id: "2",
      created_by: { user_id: id, display_name },
    };
    await page.route(`**${SESSION_AT}/turns*`, (route) =>
      fulfil(route, { items: [own], next_cursor: null }),
    );
    const thread = {
      ...LONG_THREADS.items[0],
      session: {
        id: SESSION,
        title: "Thread 1",
        status: "failed",
        admission_state: "active",
        pause_reason: null,
        awaiting: [],
        last_turn_cut_off: false,
        closed_unfinished: false,
      },
      from_talk: [
        { turn_id: "2", message_id: id, moved: true, undo_turn_id: null },
      ],
    };
    await page.route(
      (url) => url.pathname === `/v1/agents/${reviewer.id}/dm/threads`,
      (route) => fulfil(route, { items: [thread], next_cursor: null }),
    );
    await page.goto(`${site.url}/dm/${reviewer.id}?topic=${thread.id}`);
    const mark = page.getByText(talkEn["talk.moved"], { exact: true });
    await mark.waitFor();
    expect(await sideways(mark)).toBeLessThanOrEqual(0);
  },
);

// The browser's own file window, drag, clipboard and focus, which the web
// tests stand in for.
scene(
  "files picked, dropped and pasted go with a message, one taken out from the keyboard",
  async (open) => {
    const page = await open();
    await keepsFiles(page);
    const messages: unknown[] = [];
    await page.route(`**/v1/agents/${reviewer.id}/dm/messages`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      messages.push(route.request().postDataJSON());
      return apiError(route, 503, "STORE_UNAVAILABLE");
    });
    const root = await dmBox(page);
    const box = root.locator("[data-slot=attach-box]");
    const words = box.getByRole("textbox");
    await pick(page, box, ["a.csv", "b.csv"]);
    await uploaded(box, "b.csv");
    await give(box, "drop", "c.svg");
    await give(words, "paste", "d.png");
    for (const name of ["a.csv", "c.svg", "d.png"]) await uploaded(box, name);

    const take = box.getByRole("button", {
      name: sessionFilesEn["attach.remove"].replace("{name}", "b.csv"),
    });
    await take.press("Enter");
    await take.waitFor({ state: "detached" });
    // Where the focus was is gone: it goes on to the words.
    expect(
      await words.evaluate((field) => field === document.activeElement),
    ).toBe(true);

    // With no words: the files alone are a message.
    const refused = page.waitForResponse(
      (response) => response.status() === 503,
    );
    await root.locator("button[type=submit]").click();
    await refused;
    expect(messages[0]).toMatchObject({
      file_ids: ["a.csv", "c.svg", "d.png"],
    });
  },
);

const PROVIDER = {
  id: "0d6a3f1c-2b7e-4c58-9a1d-6e5f4a3b2c1d",
  display_name: "Keycloak",
};
const viewer = (
  fixtures.responses["/v1/auth/me"] as {
    json: { user: { id: string }; workspace: { name: string } };
  }
).json;

const CHECK = "/v1/invites/check";

/**
 * A signed-out page on an invite link. `asked` holds the address and the
 * Referer of each request it makes, `sent` the body of each POST but the
 * check's; accepting, by either way in, signs it in.
 */
async function invitePage(page: Page) {
  const asked: string[] = [];
  const sent: string[] = [];
  page.on("request", (request) => {
    asked.push(`${request.url()} ${request.headers().referer ?? ""}`);
    if (request.method() === "POST" && !request.url().endsWith(CHECK))
      sent.push(request.postData() ?? "");
  });
  let joined = false;
  const answer = (route: Route, body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  await page.route("**/v1/auth/me", (route) =>
    joined ? route.fallback() : apiError(route, 401, "UNAUTHORIZED"),
  );
  await page.route("**/v1/auth/login-methods", (route) =>
    answer(route, { password: "on", providers: [PROVIDER] }),
  );
  await page.route(`**${CHECK}`, (route) =>
    answer(route, {
      workspace_name: viewer.workspace.name,
      email_hint: "k***@example.invalid",
    }),
  );
  await page.route(
    `**/v1/auth/providers/${PROVIDER.id}/invite/start`,
    (route) =>
      answer(route, {
        // The provider's own page is left out: it sends the browser back here.
        authorization_url: `${site.url}/auth/callback/${PROVIDER.id}?code=c1&state=s1`,
      }),
  );
  const accepted = { user_id: viewer.user.id, workspace: viewer.workspace };
  await page.route("**/v1/invites/accept", (route) => {
    joined = true;
    return answer(route, { ...accepted, role: "member" });
  });
  await page.route("**/v1/auth/oidc/callback", (route) => {
    joined = true;
    return answer(route, { outcome: "signed_in", ...accepted, role: "member" });
  });
  return { asked, sent };
}

scene(
  "an invite link opens and is accepted by password and by provider",
  async (open) => {
    const token = `apv_${randomBytes(32).toString("base64url")}`;
    const holding = (texts: string[]) =>
      texts.filter((text) => text.includes(token)).length;

    const byPassword = await open();
    const first = await invitePage(byPassword);
    await byPassword.goto(`${site.url}/invite#token=${token}`);
    await byPassword
      .getByRole("button", { name: authEn["invite.account.new"] })
      .click();
    await byPassword.locator("input[type=password]").waitFor();
    // The step is in the address by now; a reload has to find the token again.
    await byPassword.reload();
    const field = byPassword.locator("input[type=password]");
    await field.fill(randomBytes(16).toString("hex"));
    await byPassword
      .getByRole("button", { name: authEn["invite.submit"] })
      .click();
    await byPassword.waitForURL((url) => url.pathname === "/");
    expect({
      posted: holding(first.sent),
      addresses: holding(first.asked),
    }).toEqual({ posted: 1, addresses: 0 });

    const byProvider = await open();
    const second = await invitePage(byProvider);
    await byProvider.goto(`${site.url}/invite#token=${token}`);
    await byProvider
      .getByRole("button", {
        name: authEn["invite.provider.submit"].replace(
          "{name}",
          PROVIDER.display_name,
        ),
      })
      .click();
    await byProvider.waitForURL((url) => url.pathname === "/");
    expect({
      posted: holding(second.sent),
      addresses: holding(second.asked),
    }).toEqual({ posted: 1, addresses: 0 });
  },
);

scene(
  "an invite link sent before v0.6.17 says to ask for a new one",
  async (open) => {
    const token = `apv_${randomBytes(32).toString("base64url")}`;
    const page = await open();
    const { asked } = await invitePage(page);
    await page.goto(`${site.url}/invite/${token}`);
    await page.getByText(authEn["invite.unusable.title"]).waitFor();
    expect(new URL(page.url()).pathname).toBe("/invite");
    const urls = asked.map((line) => line.split(" ")[0] ?? "");
    expect(urls.length).toBeGreaterThan(1);
    expect(urls.slice(1).filter((url) => url.includes(token)).length).toBe(0);
  },
);

const AXE_SCRIPT = Bun.resolveSync("axe-core/axe.min.js", import.meta.dir);
const AXE_SCREENS = [
  "/",
  "/sessions",
  "/agents",
  "/members",
  "/teams",
  "/inbox",
  "/account",
];

scene(
  "a model call takes one line where the list is wide enough, its title told before its turn",
  async (open) => {
    // Beside the filters at 1440 the list is under 1020 px; folded it is over.
    for (const [width, folded, height] of [
      [1440, false, 57],
      [1440, true, 41],
      [1600, false, 41],
    ] as const) {
      const page = await open({ width, height: 900 });
      await page.goto(`${site.url}/operations/model-calls`);
      const rows = page.locator("table tbody tr:has([data-call])");
      await rows.first().waitFor();
      if (folded)
        await page
          .getByRole("button", { name: MODEL_CALLS_MESSAGES.en.filter })
          .click();
      const seen = await rows.evaluateAll((all) =>
        all.map((row) => {
          const title = row.querySelector("a > span > span");
          return {
            height: Math.round(row.getBoundingClientRect().height),
            title: title?.clientWidth ?? 0,
          };
        }),
      );
      expect(seen.length).toBeGreaterThan(0);
      for (const row of seen) {
        expect(row.height).toBeWithin(height - 1, height + 2);
        // Six letters of Hangul: enough to tell one session from another.
        expect(row.title).toBeGreaterThanOrEqual(6 * 12);
      }
    }
  },
);

type AxeViolation = { id: string; impact: string; targets: string[] };

scene(
  "the main screens break no WCAG A or AA rule axe checks beyond the baseline",
  async (open) => {
    const page = await open();
    const found: Record<string, AxeViolation[]> = {};
    for (const path of AXE_SCREENS) {
      await page.goto(`${site.url}${path}`);
      await page.getByRole("main").waitFor();
      // The console polls, so the network never goes idle; wait for the
      // screen to stop saying it is loading instead.
      await page.waitForFunction(
        () => !document.querySelector('[aria-busy="true"]'),
      );
      await page.waitForTimeout(300);
      await page.addScriptTag({ path: AXE_SCRIPT });
      const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as {
          axe: {
            run: (
              context: Document,
              options: object,
            ) => Promise<{
              violations: {
                id: string;
                impact: string;
                nodes: { target: string[] }[];
              }[];
            }>;
          };
        };
        const result = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
        });
        return result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          targets: violation.nodes.map((node) => node.target.join(" ")),
        }));
      });
      console.log(
        `axe ${path}: ${violations.length} violations ${JSON.stringify(violations)}`,
      );
      if (violations.length > 0) found[path] = violations;
    }
    // Rule ids per screen, not targets: Radix ids change between builds. A
    // baseline entry that no longer fires fails too, so the file only shrinks.
    const ids = Object.fromEntries(
      Object.entries(found).map(([path, violations]) => [
        path,
        violations.map((violation) => violation.id).sort(),
      ]),
    );
    expect(ids).toEqual(axeBaseline);
  },
);
