import { describe, expect, test } from "bun:test";
import type {
  ListLaunchRecordsResponse,
  SessionDetail,
} from "@werft-ai/contracts";
import { sessionsEn, sessionsJa, sessionsKo } from "@werft-ai/react";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { unfoldDetails } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const AT = "2026-10-11T08:14:02.000Z";
const RECORDS = `GET /v1/sessions/${SESSION_ID}/launch-records`;
// The runtimes' technical names, which no screen says.
const RUNTIME_NAMES = /gvisor|microvm|kata|runsc|runtimeclass/i;

const detail = (over: Partial<SessionDetail> = {}) =>
  ({
    id: SESSION_ID,
    revision: 3,
    admission_state: "active",
    status: "running",
    title: "결제 오류 고치기",
    runtime: {
      kind: "claude_agent_sdk",
      version: "1.0.0",
      connection_id: "default",
      model: "model-default",
      permission_mode: "default",
    },
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    turn_time_ms: 0,
    model: "model-default",
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    durability: {
      last_transcript_persisted_at: null,
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    ...over,
  }) as SessionDetail;

const records: ListLaunchRecordsResponse = {
  items: [
    {
      execution_id: "exec-1",
      generation: 1,
      launched_at: AT,
      level: "standard",
      decided_by: "agent_setting",
      deviation: null,
      image_digest: `sha256:${"3c".repeat(32)}`,
      disk: "fresh",
      skills: [{ name: "lint", digest: "ab".repeat(32) }],
      mcp_servers: ["docs"],
    },
  ],
  next_cursor: null,
};

const routes = (session: SessionDetail) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
  [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
    json(200, { answerable: true, items: [] }),
  [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
    json(200, { items: [], next_cursor: null }),
  [`GET /v1/sessions/${SESSION_ID}/events`]: () =>
    new Response(new ReadableStream(), {
      headers: { "content-type": "text/event-stream" },
    }),
});

describe("the session's isolation level and launch records", () => {
  for (const [locale, line] of [
    ["ko", "실행 격리 수준표준"],
    ["en", "Execution isolation levelStandard"],
    ["ja", "実行の分離レベル標準"],
  ] as const) {
    test(`the details tab names the running level in ${locale}`, async () => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(detail({ isolation_level: "standard" })),
        locale,
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=session-info]")?.textContent,
        ).toContain(line),
      );
      expect(document.body.textContent).not.toMatch(RUNTIME_NAMES);
    });
  }

  for (const [locale, said, guide] of [
    ["ko", sessionsKo["session.docker.note"], "자세히"],
    ["en", sessionsEn["session.docker.note"], "Learn more"],
    ["ja", sessionsJa["session.docker.note"], "詳しく"],
  ] as const) {
    test(`under the level, a session with Docker says what its tools can read in ${locale}`, async () => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(detail({ isolation_level: "highest", docker: "on" })),
        locale,
      );
      await unfoldDetails();
      const link = await screen.findByRole("link", {
        name: new RegExp(`^${guide}`),
      });
      expect(link.getAttribute("href")).toBe(
        `https://jeongjaesoon.github.io/werft/${locale}/run-server/self-hosting/explanation/isolation/#docker-session`,
      );
      const items = [
        ...document.querySelectorAll("[data-slot=session-info] dt"),
      ].map((term) => term.textContent);
      expect(items.indexOf("Docker")).toBe(
        items.indexOf(
          { ko: sessionsKo, en: sessionsEn, ja: sessionsJa }[locale][
            "session.isolation.title"
          ],
        ) + 1,
      );
      expect(link.closest("dd")?.textContent).toContain(said);
    });
  }

  for (const [locale, words, notDocker] of [
    ["ko", sessionsKo, "Docker 세션입니다"],
    ["en", sessionsEn, "This is a Docker session"],
    ["ja", sessionsJa, "Docker セッションです"],
  ] as const) {
    test(`a session that asked for Docker and started without it never reads as one with it in ${locale}`, async () => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(detail({ isolation_level: "standard", docker: "unavailable" })),
        locale,
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=session-info]")?.textContent,
        ).toContain(words["session.docker.unavailable"]),
      );
      expect(words["session.docker.note"]).toContain(notDocker);
      expect(document.body.textContent).not.toContain(notDocker);
    });
  }

  for (const [name, over] of [
    ["that asked for no Docker", { docker: null }],
    ["from an older API", {}],
  ] as const) {
    test(`a session ${name} says nothing of it`, async () => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        routes(detail({ isolation_level: "highest", ...over })),
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=session-info]")?.textContent,
        ).toContain("전용 VM"),
      );
      expect(document.body.textContent).not.toMatch(/docker/i);
    });
  }

  test("lists the records in the details' fold for a reader who may read them, read once it is open", async () => {
    let asked = 0;
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(detail({ launch_records_readable: true })),
      [RECORDS]: () => {
        asked += 1;
        return json(200, records);
      },
    });
    await screen.findByText("자세한 정보");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(0);
    await unfoldDetails();
    expect(
      await screen.findByText("MCP 서버: docs", { exact: false }),
    ).toBeTruthy();
    expect(document.body.textContent).toContain("스킬: lint");
    expect(document.body.textContent).toContain("sha256:3c3c3c3c3c3c");
    expect(document.body.textContent).not.toMatch(RUNTIME_NAMES);
  });

  test("neither reads nor draws them for a reader who may not", async () => {
    let asked = 0;
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(detail()),
      [RECORDS]: () => {
        asked += 1;
        return json(200, records);
      },
    });
    await unfoldDetails();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(0);
    expect(screen.queryByText("MCP 서버: docs", { exact: false })).toBeNull();
  });

  test("no session screen message names a runtime, in any language", () => {
    expect(JSON.stringify([sessionsKo, sessionsEn, sessionsJa])).not.toMatch(
      RUNTIME_NAMES,
    );
  });
});
