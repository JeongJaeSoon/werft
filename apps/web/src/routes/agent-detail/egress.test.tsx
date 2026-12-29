import { describe, expect, test } from "bun:test";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=network`;
const ALLOWED = `/v1/agents/${AGENT_ID}/egress-destinations`;
const AT = "2026-12-08T09:00:00.000Z";

const destination = (
  host: string,
  agentId: string | null,
  network: "public" | "private" = "public",
) => ({
  id: crypto.randomUUID(),
  agent_id: agentId,
  host,
  port: 443,
  network,
  created_by: null,
  created_at: AT,
});

const section = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest(
    "section",
  ) as HTMLElement;

describe("an agent's allowed addresses", () => {
  test("its manager reads them, read only, with the scope and private marks", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            destination("api.example.com", null),
            destination("fd00::15", AGENT_ID, "private"),
          ],
        }),
    });
    const allowed = await section("허용 주소");
    const rows = await within(allowed).findByRole("table", {
      name: "허용 주소",
    });
    expect(rows.textContent).toContain("api.example.com:443");
    expect(rows.textContent).toContain("워크스페이스 전체");
    expect(rows.textContent).toContain("[fd00::15]:443");
    expect(rows.textContent).toContain("이 에이전트만");
    expect(rows.textContent).toContain("사설 주소");
    expect(within(allowed).queryByRole("button")).toBeNull();
  });

  test("each allowed address says the date it was last used and no time, a dash when no use is recorded", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("api.example.com", null),
              last_used_on: "2026-12-08",
            },
            { ...destination("docs.example.com", null), last_used_on: null },
          ],
        }),
    });
    const table = await within(await section("허용 주소")).findByRole("table");
    const [head, used, never] = within(table).getAllByRole("row");
    const last = (
      row: HTMLElement | undefined,
      role: "cell" | "columnheader",
    ) =>
      within(row as HTMLElement)
        .getAllByRole(role)
        .at(-1)?.textContent;
    expect(last(head, "columnheader")).toBe("마지막 사용 (UTC)");
    expect(last(used, "cell")).toBe("12월 8일");
    expect(used?.textContent).toContain("마지막 사용 12월 8일 (UTC)");
    expect(used?.textContent).not.toContain("어느 줄로");
    expect(last(never, "cell")).toBe("—");
    expect(never?.textContent).not.toContain("마지막 사용");
  });

  test("rows that overlap, by one address or a wildcard over it, each say that the date is not the row's own", async () => {
    const row = (
      methods: string[],
      agentId: string | null,
      port = 443,
      host = "api.example.com",
    ) => ({
      ...destination(host, agentId),
      port,
      methods,
      last_used_on: "2026-12-08",
    });
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            row(["GET"], null),
            row(["POST"], AGENT_ID),
            row(["POST"], AGENT_ID, 8443),
            {
              ...destination("api.example.com", AGENT_ID),
              port: 8443,
              kind: "block",
              network: null,
            },
            row(["GET"], AGENT_ID, 443, "x.example.org"),
            row(["POST"], null, 443, "*.example.org"),
            row(["POST"], null, 443, "*.example.net"),
          ],
        }),
    });
    const table = await within(await section("허용 주소")).findByRole("table");
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((one) =>
          one.textContent?.includes("어느 줄로 접속했는지는 남지 않습니다"),
        ),
    ).toEqual([true, true, false, false, true, true, false]);
  });

  test("[보안] a blocked address is marked, and the allow row under the block stays with 'block wins'", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("api.other.com", null),
              kind: "block",
              network: null,
            },
            destination("api.other.com", AGENT_ID),
          ],
        }),
    });
    const rows = within(
      await within(await section("허용 주소")).findByRole("table", {
        name: "허용 주소",
      }),
    )
      .getAllByRole("row")
      .slice(1);
    expect(within(rows[0] as HTMLElement).getByText("차단")).toBeDefined();
    expect(rows[1]?.textContent).toContain("차단이 앞섬");
  });

  test("nothing allowed says so", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
    });
    expect(
      await screen.findByText("이 에이전트에 허용된 주소가 없습니다."),
    ).toBeDefined();
  });

  test("[보안] a narrowed row covered by an open row of the same address says its narrowing does not apply, and a lone narrowed row does not", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("covered.example.com", null),
              methods: ["GET"],
            },
            {
              ...destination("covered.example.com", AGENT_ID),
              methods: null,
              path_patterns: [],
            },
            {
              ...destination("alone.example.com", null),
              methods: ["GET"],
            },
          ],
        }),
    });
    const allowed = await section("허용 주소");
    const rows = within(
      await within(allowed).findByRole("table", { name: "허용 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    const UNNARROWED =
      "같은 주소에 모든 요청을 경로 없이 허용하는 줄이 있어 이 줄의 좁히기가 적용되지 않습니다. 요청은 한 줄이라도 허용하면 지나갑니다.";
    expect(
      rows.flatMap((row, n) =>
        row.textContent?.includes(UNNARROWED) ? [n] : [],
      ),
    ).toEqual([0]);
  });
});
