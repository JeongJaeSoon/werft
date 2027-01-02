import { describe, expect, test } from "bun:test";
import { AGENT_WHERE, agentMenuOf } from "@werft-ai/contracts/agent-error";
import { LOCALES } from "../i18n/i18n.tsx";
import { agentMenu } from "../test-support/agent-menu.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const wheres = Object.keys(AGENT_WHERE) as (keyof typeof AGENT_WHERE)[];
const isAgents = (where: string) => where.startsWith("agent_");
const OWN_WORD = {
  en: "this agent",
  ko: "이 에이전트",
  ja: "このエージェント",
} as const;

describe("the names an agent gives the console's screens are those of its menu", () => {
  for (const locale of LOCALES) {
    test(`an agent's own pages, in ${locale}`, async () => {
      renderAt(
        `/agents/${AGENT_ID}`,
        {
          ...agentServer().routes,
          "GET /v1/auth/me": () => json(200, me()),
          "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        },
        locale,
      );
      const rows = [
        ...(await agentMenu(screen).ready()).querySelectorAll("a"),
      ].map((row) => [row.getAttribute("href"), row.textContent]);
      const list = document.querySelector("nav a[href='/agents']")?.textContent;
      for (const where of wheres.filter(isAgents)) {
        const { path } = AGENT_WHERE[where];
        const page = rows.find(
          ([href]) => href === path.replace("{agent}", AGENT_ID),
        )?.[1];
        expect([where, agentMenuOf(where)[locale]]).toEqual([
          where,
          [list, OWN_WORD[locale], page].join(" > "),
        ]);
      }
    });

    test(`the workspace's settings, in ${locale}`, async () => {
      renderAt(
        "/settings/workspace",
        { "GET /v1/auth/me": () => json(200, me()) },
        locale,
      );
      const title = await waitFor(() => {
        const found = document.querySelector("[data-slot=app-nav-title]");
        if (!found) throw new Error("no settings menu yet");
        return found;
      });
      const rows = [
        ...(title.closest("nav") as HTMLElement).querySelectorAll(
          "[role=group]",
        ),
      ].flatMap((group) =>
        [...group.querySelectorAll("a")].map((row) => ({
          href: row.getAttribute("href") ?? "",
          way: [
            title.textContent,
            group.querySelector("[data-slot=app-nav-group]")?.textContent,
            row.textContent,
          ].join(" > "),
        })),
      );
      for (const where of wheres.filter(
        (each) => !isAgents(each) && each !== "own_accounts",
      )) {
        const { path } = AGENT_WHERE[where];
        const way = rows.find(({ href }) => href === path)?.way ?? "none";
        expect([where, agentMenuOf(where)[locale]]).toEqual([where, way]);
      }
    });

    test(`the reader's own accounts, in ${locale}`, async () => {
      renderAt(
        AGENT_WHERE.own_accounts.path,
        { ...EMPTY_ACCOUNT, "GET /v1/auth/me": () => json(200, me()) },
        locale,
      );
      await screen.findByRole("heading", { level: 1 });
      // The menu beside it is titled by the screen, the page by its part.
      const title = document.querySelector("[data-slot=app-nav-title]");
      const section = await waitFor(() => {
        const found = document.querySelector("#linked-accounts h2");
        if (!found) throw new Error("no linked accounts yet");
        return found;
      });
      expect(agentMenuOf("own_accounts")[locale]).toBe(
        [title?.textContent, section.textContent].join(" > "),
      );
    });
  }
});
