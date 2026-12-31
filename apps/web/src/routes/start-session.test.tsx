import { afterEach, describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me, RECEIPT_ID } from "../test-support/fake-api.ts";
import {
  workAgent,
  workRoutes,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
afterEach(() => setViewport(PC));

const STARTED = crypto.randomUUID();
const agent = workAgent("결제 담당");
const session = workSession("매출 정리", "idle");

/** The agent's own page, with settings it can start a session on. */
async function overview(): Promise<Routes> {
  const served = agentServer({ settingsRepository: "sample-app" })
    .routes as Routes;
  const path = `/v1/agents/${AGENT_ID}`;
  await served[`PATCH ${path}`]?.(
    new Request(`http://test${path}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  return served;
}

const talks = (): Routes => ({
  ...workRoutes({ agents: [agent], sessions: [session] }),
  [`GET /v1/sessions/${session.id}`]: () =>
    json(200, workSessionDetail(session)),
});

const newChat = async (root: HTMLElement) =>
  within(root).findByRole("button", { name: "새 대화" });
const phoneLine = () =>
  waitFor(() => {
    const line = document.querySelector<HTMLElement>(
      '[data-slot="phone-header"]',
    );
    if (line === null) throw new Error("no line on top");
    return line;
  });

interface Place {
  readonly at: string;
  readonly routes: () => Routes | Promise<Routes>;
  /** Presses the way in, which opens the window to write in. */
  readonly press: (user: Awaited<ReturnType<typeof setupUser>>) => unknown;
  readonly send: string;
}

const pen = (at: string): Place => ({
  at,
  routes: talks,
  press: async (user) => user.click(await newChat(await phoneLine())),
  send: "보내기",
});

const PLACES: Record<"on a PC" | "on a phone", Record<string, Place>> = {
  "on a PC": {
    "the row under the search": {
      at: "/achievements",
      routes: talks,
      press: async (user) =>
        user.click(
          await newChat(
            document.querySelector('[data-slot="app-sidebar"]') as HTMLElement,
          ),
        ),
      send: "보내기",
    },
    "an agent's overview": {
      at: `/agents/${AGENT_ID}`,
      routes: overview,
      press: async (user) =>
        user.click(
          await screen.findByRole("button", { name: "이 에이전트로 새 세션" }),
        ),
      send: "세션 시작",
    },
    "the pane of a talk with one agent": {
      at: `/dm/${agent.id}?panel=open`,
      routes: talks,
      press: async (user) =>
        user.click(await screen.findByRole("button", { name: "새 세션" })),
      send: "보내기",
    },
  },
  "on a phone": {
    "the inbox": pen("/inbox"),
    "my sessions": pen("/my-sessions"),
    "a talk with one agent": pen(`/dm/${agent.id}`),
    "a session": pen(`/sessions/${session.id}`),
    "what a session is carried on from": pen(`/sessions/${session.id}/carry`),
    "an agent's overview, first behind its ⋯": {
      at: `/agents/${AGENT_ID}`,
      routes: overview,
      press: async (user) => {
        const line = await phoneLine();
        await user.click(
          await within(line).findByRole("button", { name: "더 보기" }),
        );
        const [first] = within(await screen.findByRole("menu")).getAllByRole(
          "menuitem",
        );
        expect(first?.textContent).toBe("이 에이전트로 새 세션");
        await user.click(first as HTMLElement);
      },
      send: "세션 시작",
    },
  },
};

describe.each(Object.keys(PLACES) as (keyof typeof PLACES)[])(
  "a new session starts %s",
  (screenKind) => {
    test.each(Object.keys(PLACES[screenKind]))("from %s", async (name) => {
      setViewport(screenKind === "on a PC" ? PC : PHONE);
      const place = PLACES[screenKind][name] as Place;
      const { api, history } = renderAt(place.at, {
        "GET /v1/auth/me": () => json(200, me()),
        ...(await place.routes()),
        "POST /v1/sessions": () =>
          json(201, {
            session_id: STARTED,
            turn_id: "1",
            receipt_id: RECEIPT_ID,
            receipt_status: "accepted",
            status: "queued",
          }),
      });
      const user = await setupUser();
      await place.press(user);
      const dialog = await screen.findByRole("dialog");
      await user.type(
        dialog.querySelector("textarea") as HTMLTextAreaElement,
        "지난주 매출을 정리해 줘",
      );
      await user.click(
        within(dialog).getByRole("button", { name: place.send }),
      );
      await waitFor(() =>
        expect(history.location.pathname).toBe(`/sessions/${STARTED}`),
      );
      const sent = api.calls.filter(
        (call) => call.method === "POST" && call.path === "/v1/sessions",
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]?.body).toMatchObject({
        agent_id: place.routes === overview ? AGENT_ID : agent.id,
        message: "지난주 매출을 정리해 줘",
      });
    });
  },
);
