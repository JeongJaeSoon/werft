import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  RECEIPT_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const PAGE = "/settings/workspace/network-access";
const API = `POST /v1/workspaces/${WORKSPACE_ID}/new-agent-packages`;
const LABEL = "새 에이전트가 공개 레지스트리에서 받기";

/** The console as an admin whose workspace holds `on`, saving with `save`. */
function openPage(on: boolean, save?: (next: boolean) => Response) {
  const signedIn = me();
  const settings = signedIn.workspace?.settings;
  if (settings === undefined) throw new Error("no workspace");
  settings.new_agent_packages = on;
  return renderAt(PAGE, {
    "GET /v1/auth/me": () => json(200, signedIn),
    "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
    "GET /v1/workspace/egress-ca": () =>
      json(200, { items: [], waiting: false }),
    "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    [API]: async (request: Request) => {
      const { new_agent_packages: next } = (await request.json()) as {
        new_agent_packages: boolean;
      };
      if (save !== undefined) return save(next);
      settings.new_agent_packages = next;
      return json(200, { new_agent_packages: next, receipt_id: RECEIPT_ID });
    },
  });
}

const theSwitch = () => screen.findByRole("switch", { name: LABEL });

describe("the default for new agents' package registries", () => {
  test.each([
    [false, "앞으로 만드는 에이전트는 공개 레지스트리에서 패키지를 받습니다."],
    [true, "앞으로 만드는 에이전트는 공개 레지스트리가 꺼진 채 시작합니다."],
  ])("an admin flips it from %p and reads what changed", async (on, said) => {
    const { api } = openPage(on);
    const toggle = await theSwitch();
    expect(toggle.getAttribute("aria-checked")).toBe(String(on));
    expect(
      document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("이미 있는 에이전트는 그대로이고");
    await (await setupUser()).click(toggle);
    await screen.findByText(new RegExp(said));
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe(String(!on)),
    );
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => call.body),
    ).toEqual([{ new_agent_packages: !on }]);
  });

  test("a refused change says so and keeps the value it had", async () => {
    openPage(false, () => apiError(403, "FORBIDDEN", "no", false));
    const toggle = await theSwitch();
    await (await setupUser()).click(toggle);
    await screen.findByRole("alert");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});
