import { expect, test } from "bun:test";
import type { AgentGitHubResponse } from "@werft-ai/contracts";
import { agentAdminReads } from "../../test-support/agent-admins.ts";
import {
  AGENT_ID,
  agentServer,
  asReader,
} from "../../test-support/fake-agents.ts";
import { json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();
// The tab loads on its first open: see slack.test.tsx.
await import("./github.tsx");
const PATH = `/v1/agents/${AGENT_ID}`;
const UNBLOCK = "막음 풀기";
const WHO = "에이전트 관리자와 오너가 풀 수 있습니다.";
const MANAGER = "Kim";

/** The notice of an agent whose pushes are blocked, as one person reads it. */
async function notice({
  reason,
  manages = true,
  enabled = true,
  managers = [MANAGER],
}: {
  reason?: AgentGitHubResponse["push_block_reason"];
  manages?: boolean;
  enabled?: boolean;
  managers?: string[];
}) {
  const server = agentServer();
  const option = { available: true, reason: null };
  const tab = {
    enabled,
    active_settings_id: null,
    github: {
      repositories: [],
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
      actions_allow: [],
    },
    settings_revision: 3,
    push_attached: "deny",
    push_block_reason: reason,
    legacy_defaults: null,
    options: {
      repositories: [],
      repository_ceiling_unset: false,
      features: {
        workflows: option,
        actions: option,
        checks: option,
        issues: option,
        review: option,
      },
    },
  } satisfies AgentGitHubResponse;
  renderAt(`/agents/${AGENT_ID}?tab=github`, {
    ...server.routes,
    [`GET ${PATH}/github`]: () => json(200, tab),
    [`GET ${PATH}/github/activity`]: () => json(200, { items: [] }),
    ...agentAdminReads(PATH, () => ({
      users: managers.map((name) => ({
        user_id: crypto.randomUUID(),
        display_name: name,
        created_by: null,
        created_at: "2026-10-01T00:00:00.000Z",
      })),
      teams: [],
    })),
    "GET /v1/auth/me": () => json(200, manages ? me() : memberMe()),
    ...(manages ? {} : asReader(server)),
  });
  const title = await screen.findByText(
    "이 에이전트의 push는 모든 저장소에서 막혀 있습니다.",
  );
  const box = title.closest('[data-slot="alert"]');
  if (!manages && managers.length > 0) {
    await waitFor(() => expect(box?.textContent).toContain(MANAGER));
  }
  return {
    text: box?.textContent ?? "",
    unblocks: [...(box?.querySelectorAll("button") ?? [])].map(
      (button) => button.textContent,
    ),
  };
}

test.each([
  [
    "approval_retired",
    "push마다 사람의 승인을 받도록 설정했던 에이전트입니다.",
  ],
  ["set_to_deny", "에이전트를 관리하던 사람이 push를 막도록 설정했습니다."],
  [null, "막힌 까닭은 확인할 수 없습니다."],
] as const)(
  "whoever may unblock reads the reason %s and has the button beside it",
  async (reason, said) => {
    const { text, unblocks } = await notice({ reason });
    expect(text).toContain(said);
    expect(text).toContain(WHO);
    expect(unblocks).toEqual([UNBLOCK]);
  },
);

test("whoever may not is told whom to ask, by name where there is one, and has no button", async () => {
  const { text, unblocks } = await notice({
    reason: "approval_retired",
    manages: false,
  });
  expect(text).toContain("push마다 사람의 승인을 받도록");
  expect(text).toContain(`에이전트 관리자에게 부탁하세요: ${MANAGER}`);
  expect(unblocks).toEqual([]);
});

test("with no manager to name it still says who can", async () => {
  const { text } = await notice({ reason: null, manages: false, managers: [] });
  expect(text).toContain("에이전트 관리자와 오너만 풀 수 있습니다.");
  expect(text).not.toContain(":");
});

test("a server that does not say the reason yet leaves it out, and GitHub off is turned on first", async () => {
  const { text, unblocks } = await notice({ enabled: false });
  expect(text).not.toContain("까닭");
  expect(text).toContain("먼저 이 에이전트의 GitHub를 켜세요.");
  expect(unblocks).toEqual([]);
});
