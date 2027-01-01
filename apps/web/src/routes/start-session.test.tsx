import { afterEach, describe, expect, test } from "bun:test";
import { setViewport } from "@werft-ai/ui/test-support/dom";
import { json, me } from "../test-support/fake-api.ts";
import {
  workAgent,
  workRoutes,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen } = await appHarness();

const WIDTHS = {
  "on a PC": { width: 1440, height: 900 },
  "on a phone": { width: 390, height: 844 },
};
afterEach(() => setViewport(WIDTHS["on a PC"]));

const agent = workAgent("결제 담당");
const session = workSession("매출 정리", "idle");

describe.each(Object.entries(WIDTHS))(
  "talking goes through the agents %s",
  (_, size) => {
    test.each([
      "/inbox",
      "/my-sessions",
      "/agents",
      `/dm/${agent.id}`,
      `/sessions/${session.id}`,
    ])("%s has no button that starts a conversation apart", async (at) => {
      setViewport(size);
      renderAt(at, {
        "GET /v1/auth/me": () => json(200, me()),
        ...workRoutes({ agents: [agent], sessions: [session] }),
        [`GET /v1/sessions/${session.id}`]: () =>
          json(200, workSessionDetail(session)),
      });
      // The agent, or the session, is drawn: the page is no longer loading.
      await screen.findAllByText(/결제 담당|매출 정리/);
      for (const name of [/새 대화/, /새 세션$/])
        for (const role of ["button", "link"] as const)
          expect(screen.queryAllByRole(role, { name })).toHaveLength(0);
    });
  },
);
