import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
} from "../../test-support/fake-api.ts";
import {
  AGENT_LIST,
  AGENT_LOG,
  listed,
  older,
  requestLine,
} from "../../test-support/fake-secrets.ts";
import { appHarness, type Routes } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=secrets`;
const ADDRESSES = `/agents/${AGENT_ID}?tab=network`;
const ALLOWED = `/v1/agents/${AGENT_ID}/egress-destinations`;
const REFUSED = `/v1/agents/${AGENT_ID}/egress-denials`;
const ASKED = `/v1/agents/${AGENT_ID}/egress-allow-requests`;
const AT = "2026-12-08T09:00:00.000Z";
const ID = crypto.randomUUID();
const typed = `mark-${crypto.randomUUID()}`;

const HOOK = listed("DEPLOY_HOOK_KEY", "hooks.example.com", { id: ID });
const OWN = listed("SENTRY_TOKEN", "sentry-deploy.example.com");
const REPLACED = listed("SENTRY_TOKEN", "sentry.example.com", {
  level: "workspace",
  overridden: true,
  open: false,
});
const REPORT = listed("REPORT_API_KEY", "report.example.com", {
  level: "workspace",
});
const VENDOR = listed("VENDOR_API_KEY", "api.vendor.example", {
  opens_hosts: false,
  open: false,
});

const refusal = {
  agent_id: AGENT_ID,
  host: "api.vendor.example",
  port: 443,
  first_denied_on: AT.slice(0, 10),
  last_denied_on: AT.slice(0, 10),
  denied_turns: 1,
};
const destination = (host: string) => ({
  id: crypto.randomUUID(),
  agent_id: null,
  host,
  port: 443,
  network: "public",
  created_by: null,
  created_at: AT,
});

function open(
  connections: readonly ReturnType<typeof listed>[],
  over: Routes = {},
  signedIn = memberMe(),
  validate?: "warn",
  page = TAB,
) {
  return renderAt(
    page,
    {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, signedIn),
      [`GET ${AGENT_LIST}`]: () => json(200, { connections }),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${ASKED}`]: () => json(200, { items: [], next_cursor: null }),
      [`GET ${AGENT_LOG}`]: () =>
        json(200, { items: [], next_cursor: null, unseen: [], requesters: [] }),
      ...over,
    },
    "ko",
    validate,
  );
}

async function rows() {
  const table = await screen.findByRole("table", { name: "비밀 값" });
  return within(table).getAllByRole("row").slice(1);
}
const button = (row: HTMLElement | undefined, name: string) =>
  within(row as HTMLElement).queryByRole("button", { name });

describe("[보안] an agent's secrets", () => {
  test("someone who does not manage the agent reads who may see them, and nothing is asked for", async () => {
    const { api } = open([HOOK], {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    expect(
      await screen.findByText("에이전트 관리자와 오너만 볼 수 있습니다."),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain("DEPLOY_HOOK_KEY");
    expect(document.body.textContent).not.toContain("hooks.example.com");
    const asked = api.calls.map(({ path }) => path);
    expect(asked).not.toContain(AGENT_LIST);
    expect(asked).not.toContain(AGENT_LOG);
  });

  test("an older API's list, which does not say what a delete closes, is not shown even where answers are not held to the contract", async () => {
    open([older(HOOK) as never], {}, me(), "warn");
    const section = await screen.findByRole("region", { name: "비밀 값" });
    await within(section).findByText("불러오지 못했습니다");
    expect(section.textContent).not.toContain("DEPLOY_HOOK_KEY");
  });

  test("a list the key service stopped says so", async () => {
    open([], { [`GET ${AGENT_LIST}`]: () => keyServiceError() }, me());
    expect(
      await screen.findByText((text) => text.includes(KEY_SERVICE_SAID)),
    ).toBeDefined();
  });

  test("its own come first and can be changed; the workspace's are marked and have no button", async () => {
    open([HOOK, OWN, REPLACED, REPORT]);
    const shown = await rows();
    expect(
      shown.map((row) => [
        within(row).getAllByRole("cell")[0]?.querySelector("span")?.textContent,
        within(row).queryAllByRole("button").length,
      ]),
    ).toEqual([
      ["DEPLOY_HOOK_KEY", 1],
      ["SENTRY_TOKEN덮어씀", 1],
      ["SENTRY_TOKEN워크스페이스", 0],
      ["REPORT_API_KEY워크스페이스", 0],
    ]);
    expect(
      shown[2]?.querySelector("td:not(:first-child) [data-slot=badge]")
        ?.textContent,
    ).toBe("미사용");
    expect(
      screen.queryByRole("link", { name: "워크스페이스 비밀 값" }),
    ).toBeNull();
  });

  test("a workspace owner finds the way to the workspace's own list", async () => {
    open([REPORT], {}, me());
    const link = await screen.findByRole("link", {
      name: "워크스페이스 비밀 값",
    });
    expect(link.getAttribute("href")).toBe("/settings/workspace/secrets");
  });

  test("adding one says it takes the workspace's place and that its address stays blocked, and goes to this agent", async () => {
    const { api } = open([REPORT], {
      [`POST ${AGENT_LIST}`]: () => json(201, { id: ID }),
    });
    await rows();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "비밀 값 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "비밀 값 추가" });
    expect(dialog.textContent).toContain("결제 담당만 씁니다.");
    const field = (name: string) => within(dialog).getByLabelText(name);
    await user.type(field("이름"), "REPORT_API_KEY");
    await user.type(field("보낼 주소"), "other.example.com");
    expect(dialog.textContent).toContain("워크스페이스에도 있는 이름입니다.");
    expect(dialog.textContent).toContain(
      "아직 막힌 주소입니다. 저장해도 오너가 허용해야 값이 붙습니다.",
    );
    // The address the replaced one opens stays open under it.
    await user.clear(field("보낼 주소"));
    await user.type(field("보낼 주소"), "report.example.com");
    expect(dialog.textContent).not.toContain("아직 막힌 주소입니다.");
    await user.type(field("값"), typed);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = api.calls.filter(({ method }) => method === "POST");
    expect(writes.map(({ path }) => path)).toEqual([AGENT_LIST]);
    expect(document.documentElement.outerHTML).not.toContain(typed);
  });

  test("the address packages are downloaded from is said to open only where the registry's does", async () => {
    open([
      listed("NODE_AUTH_TOKEN", "npm.pkg.github.com", { level: "workspace" }),
      listed("NPM_WRITE", "npm.pkg.github.com", {
        level: "workspace",
        methods: ["PUT"],
      }),
    ]);
    await rows();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "비밀 값 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "비밀 값 추가" });
    const field = (name: string) => within(dialog).getByLabelText(name);
    const filesToo = "패키지를 내려받는 주소도 함께 열립니다.";
    await user.type(field("보낼 주소"), "npm.pkg.github.com");
    expect(dialog.textContent).toContain(filesToo);
    await user.type(field("이름"), "_MINE");
    expect(dialog.textContent).not.toContain(filesToo);
    expect(dialog.textContent).toContain("아직 막힌 주소입니다.");
    await user.clear(field("이름"));
    await user.type(field("이름"), "NPM_WRITE");
    expect(dialog.textContent).not.toContain("아직 막힌 주소입니다.");
    expect(dialog.textContent).not.toContain(filesToo);
  });

  const REGISTRY = "npm.pkg.github.com";
  const DOWNLOADS = "pkg-npm.githubusercontent.com";
  const block = (host: string) => ({
    ...destination(host),
    kind: "block",
    network: null,
  });
  const said = {
    opens: "패키지를 내려받는 주소도 함께 열립니다.",
    blocked: "아직 막힌 주소입니다.",
    separately: `패키지를 내려받는 주소는 함께 열리지 않습니다. 오너가 따로 허용해야 합니다: ${DOWNLOADS}`,
  };
  test.each([
    ["only the registry allowed", [destination(REGISTRY)], ["separately"]],
    ["a wildcard", [destination("*.pkg.github.com")], ["separately"]],
    ["nothing allowed", [], ["blocked"]],
    ["the registry blocked", [block(REGISTRY)], ["blocked"]],
    ["both allowed", [destination(REGISTRY), destination(DOWNLOADS)], []],
    [
      "the downloads blocked",
      [destination(REGISTRY), destination(DOWNLOADS), block(DOWNLOADS)],
      ["separately"],
    ],
  ])(
    "an agent manager's secret for a package registry, with %s, says just what is still shut",
    async (_, items, expected) => {
      open([], { [`GET ${ALLOWED}`]: () => json(200, { items }) });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "비밀 값 추가" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "비밀 값 추가",
      });
      await user.type(within(dialog).getByLabelText("보낼 주소"), REGISTRY);
      const shown = () =>
        Object.entries(said).flatMap(([key, text]) =>
          dialog.textContent?.includes(text) ? [key] : [],
        );
      await waitFor(() => expect(shown()).toEqual(expected));
    },
  );

  test("a workspace secret with no value opens nothing for the agent's own of that name", async () => {
    open([
      listed("REPORT_API_KEY", "report.example.com", {
        level: "workspace",
        has_key: false,
        open: false,
      }),
    ]);
    await rows();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "비밀 값 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "비밀 값 추가" });
    const field = (name: string) => within(dialog).getByLabelText(name);
    await user.type(field("이름"), "REPORT_API_KEY");
    await user.type(field("보낼 주소"), "report.example.com");
    expect(dialog.textContent).toContain("아직 막힌 주소입니다.");
  });

  test("a secret with no value says so and whose it is to enter, not that its address is blocked", async () => {
    open([
      listed("DEPLOY_HOOK_KEY", "hooks.example.com", {
        has_key: false,
        open: false,
      }),
      listed("REPORT_API_KEY", "report.example.com", {
        level: "workspace",
        has_key: false,
        open: false,
      }),
    ]);
    const [own, shared] = await rows();
    for (const row of [own, shared]) {
      expect(row?.textContent).toContain("값 없음");
      expect(row?.textContent).not.toContain("차단됨");
    }
    expect(own?.textContent).toContain("[변경]에서 값을 넣으세요.");
    expect(shared?.textContent).toContain(
      "오너가 워크스페이스 설정에서 값을 넣어야 합니다.",
    );
    expect(screen.queryByRole("button", { name: /허용/ })).toBeNull();
  });

  test("a workspace secret an owner's block holds back says who can lift it", async () => {
    open(
      [
        listed("REPORT_API_KEY", "report.example.com", {
          level: "workspace",
          open: false,
        }),
      ],
      {
        [`GET ${ALLOWED}`]: () =>
          json(200, {
            items: [
              {
                ...destination("report.example.com"),
                kind: "block",
                network: null,
              },
            ],
          }),
      },
    );
    const [row] = await rows();
    expect(row?.textContent).toContain("차단됨");
    expect(row?.textContent).toContain(
      "쓰려면 오너가 외부 사이트 접속에서 차단을 풀어야 합니다.",
    );
  });

  test("a workspace secret held back with no block says the address is to be allowed, and an owner allows it there", async () => {
    open(
      [
        listed("MODEL_KEY", "llm.example.com", {
          level: "workspace",
          open: false,
        }),
      ],
      {},
      me(),
    );
    await waitFor(async () => {
      const [row] = await rows();
      expect(button(row, "llm.example.com:443 허용하기")).not.toBeNull();
      expect(row?.textContent).toContain("허용하면 요청에 이 값이 붙습니다.");
      expect(row?.textContent).not.toContain("오너가 차단한");
    });
  });

  test("[보안] one at an address Werft's own credentials go to is said not to be used, with no way to allow it", async () => {
    open(
      [
        listed("SERVER_TOKEN", "ghe.example.com", { unused: true }),
        listed("EMPTY_TOKEN", "ghe.example.com", {
          unused: true,
          has_key: false,
        }),
        listed("SHARED_TOKEN", "ghe.example.com", {
          level: "workspace",
          unused: true,
        }),
      ],
      {
        [`GET ${ALLOWED}`]: () =>
          json(200, { items: [destination("ghe.example.com")] }),
      },
      me(),
    );
    for (const row of await rows()) {
      expect(row.textContent).toContain("미사용");
      expect(row.textContent).toContain(
        "ghe.example.com 주소로 가는 요청에는 Werft가 관리하는 자격 증명이 붙어, 이 값은 쓰이지 않습니다.",
      );
      for (const word of ["막힌", "차단됨", "허용", "값 없음", "값을 넣으세요"])
        expect(row.textContent).not.toContain(word);
    }
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "SERVER_TOKEN 변경" }));
    const dialog = await screen.findByRole("dialog", { name: "SERVER_TOKEN" });
    expect(dialog.textContent).not.toContain("새 값이 붙습니다");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    const confirm = await screen.findByRole("dialog", {
      name: "SERVER_TOKEN 비밀 값을 삭제할까요?",
    });
    expect(confirm.textContent).toContain("이 값은 쓰이지 않습니다.");
    for (const word of ["닫힙니다", "이 값 없이", "이 값을 씁니다"])
      expect(confirm.textContent).not.toContain(word);
  });

  test.each([
    ["the workspace's keeps the address open", false],
    ["nothing else opens it", true],
  ])(
    "deleting says an address closes only when it does: %s",
    async (_, closes) => {
      open([
        {
          ...OWN,
          hosts: OWN.hosts.map((host) => ({
            ...host,
            closes_on_delete: closes,
          })),
        },
        REPLACED,
      ]);
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "SENTRY_TOKEN 변경" }),
      );
      await user.click(
        within(
          await screen.findByRole("dialog", { name: "SENTRY_TOKEN" }),
        ).getByRole("button", { name: "삭제" }),
      );
      const confirm = await screen.findByRole("dialog", {
        name: "SENTRY_TOKEN 비밀 값을 삭제할까요?",
      });
      expect(confirm.textContent?.includes("닫힙니다")).toBe(closes);
      expect(confirm.textContent?.includes("접속 허용은 그대로입니다")).toBe(
        !closes,
      );
    },
  );

  test("changing and deleting go to this agent's own, and deleting says the workspace's takes over", async () => {
    const { api } = open([{ ...OWN, id: ID }, REPLACED], {
      [`PUT ${AGENT_LIST}/${ID}/key`]: () => json(200, { version: 2 }),
      [`DELETE ${AGENT_LIST}/${ID}`]: () => json(200, { id: ID }),
    });
    const user = await setupUser();
    const change = async () => {
      await user.click(
        await screen.findByRole("button", { name: "SENTRY_TOKEN 변경" }),
      );
      return screen.findByRole("dialog", { name: "SENTRY_TOKEN" });
    };
    await user.type(
      within(await change()).getByLabelText("새 값"),
      `${typed}{Enter}`,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(
      within(await change()).getByRole("button", { name: "삭제" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "SENTRY_TOKEN 비밀 값을 삭제할까요?",
    });
    expect(confirm.textContent).toContain(
      "결제 담당만 이 값을 씁니다. 다른 에이전트는 그대로입니다.",
    );
    expect(confirm.textContent).toContain(
      "그 값은 sentry.example.com 주소로만 갑니다.",
    );
    await user.click(within(confirm).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls
        .filter(({ method }) => method !== "GET")
        .map(({ method, path }) => `${method} ${path}`),
    ).toEqual([`PUT ${AGENT_LIST}/${ID}/key`, `DELETE ${AGENT_LIST}/${ID}`]);
  });

  test.each([
    ["never asked for", () => json(200, { items: [], next_cursor: null })],
    [
      "whose requests cannot be read",
      () => apiError(503, "BACKEND_UNAVAILABLE", "no", true),
    ],
  ])(
    "a blocked address never refused says how to get it allowed, and has no button for that: %s",
    async (_, requests) => {
      open([VENDOR], { [`GET ${ASKED}`]: requests });
      await waitFor(async () =>
        expect((await rows())[0]?.textContent).toContain(
          "에이전트가 이 주소를 한 번 부르면 여기서 허용을 요청할 수 있습니다. 오너에게 바로 부탁해도 됩니다.",
        ),
      );
      const [row] = await rows();
      expect(
        row?.querySelector("td:not(:first-child) [data-slot=badge]")
          ?.textContent,
      ).toBe("차단됨");
      expect(button(row, "api.vendor.example:443 허용 요청")).toBeNull();
      expect(row?.textContent).not.toContain("요청 없음");
    },
  );

  test("[보안] a blocked address whose refusals are not the reader's to see says an owner is to be asked, with no button", async () => {
    open([VENDOR], {
      [`GET ${REFUSED}`]: () => apiError(403, "FORBIDDEN", "role"),
      [`GET ${ASKED}`]: () => apiError(403, "FORBIDDEN", "role"),
    });
    await waitFor(async () =>
      expect((await rows())[0]?.textContent).toContain(
        "허용 요청은 워크스페이스 멤버만 보냅니다. 오너에게 부탁하세요.",
      ),
    );
    const [row] = await rows();
    expect(button(row, "api.vendor.example:443 허용 요청")).toBeNull();
  });

  test("a blocked address refused before can be asked for, however old the refusal, and then says it was", async () => {
    let asked: unknown[] = [];
    open([VENDOR], {
      [`GET ${REFUSED}`]: (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? json(200, { items: [refusal], next_cursor: null })
          : json(200, {
              items: [{ ...refusal, host: "other.example.com" }],
              next_cursor: "next",
            }),
      [`GET ${ASKED}`]: () => json(200, { items: asked, next_cursor: null }),
      [`POST ${ASKED}`]: () => {
        const request = {
          id: crypto.randomUUID(),
          host: refusal.host,
          port: 443,
          state: "open",
          agents: [],
          created_at: AT,
          decided_by: null,
          decided_at: null,
          scope: null,
          reason: null,
          last_returned: null,
        };
        asked = [request];
        return json(200, { outcome: "created", request });
      },
    });
    const name = "api.vendor.example:443 허용 요청";
    await waitFor(async () =>
      expect(button((await rows())[0], name)).not.toBeNull(),
    );
    const user = await setupUser();
    await user.click(button((await rows())[0], name) as HTMLElement);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "요청",
      }),
    );
    await waitFor(async () => {
      const [row] = await rows();
      expect(row?.textContent).toContain("요청함");
      expect(button(row, name)).toBeNull();
    });
  });

  test("a workspace owner allows a blocked address on the spot", async () => {
    open([VENDOR], {}, me());
    await waitFor(async () =>
      expect(
        button((await rows())[0], "api.vendor.example:443 허용하기"),
      ).not.toBeNull(),
    );
  });

  test.each([
    ["has no value", { has_key: false, open: false }],
    ["is not used there", { unused: true }],
  ])("the allowed addresses name no secret that %s", async (_, over) => {
    open(
      [listed("DEPLOY_HOOK_KEY", "hooks.example.com", over)],
      {
        [`GET ${ALLOWED}`]: () =>
          json(200, { items: [destination("hooks.example.com")] }),
      },
      memberMe(),
      undefined,
      ADDRESSES,
    );
    const list = await screen.findByRole("table", { name: "허용 주소" });
    const allowed = within(list).getAllByRole("row").slice(1);
    expect(allowed).toHaveLength(1);
    expect(allowed[0]?.textContent).not.toContain("비밀 값");
  });

  test("the allowed addresses name the secrets that go there, and those a secret alone opened", async () => {
    open(
      [HOOK, OWN, REPLACED, REPORT, VENDOR],
      {
        [`GET ${ALLOWED}`]: () =>
          json(200, {
            items: [
              destination("hooks.example.com"),
              destination("npm.example"),
            ],
          }),
      },
      memberMe(),
      undefined,
      ADDRESSES,
    );
    const list = await screen.findByRole("table", { name: "허용 주소" });
    await waitFor(() =>
      expect(within(list).getAllByRole("row")).toHaveLength(5),
    );
    const lines = within(list)
      .getAllByRole("row")
      .slice(1)
      .map((item) => item.textContent ?? "");
    expect(lines[0]).toContain("붙는 비밀 값: DEPLOY_HOOK_KEY");
    expect(lines[1]).not.toContain("사용하는 비밀 값");
    expect(lines[2]).toContain("sentry-deploy.example.com:443비밀 값과 함께");
    expect(lines[2]).toContain("붙는 비밀 값: SENTRY_TOKEN");
    expect(lines[3]).toContain("report.example.com:443비밀 값과 함께");
  });

  test("[보안] requests the server refuses are not a list with nothing in it, nor a file", async () => {
    open(
      [HOOK],
      { [`GET ${AGENT_LOG}`]: () => apiError(403, "FORBIDDEN", "role") },
      memberMe(),
      undefined,
      `${TAB}#con-secret-log`,
    );
    await screen.findByText(/워크스페이스 멤버만 볼 수 있습니다/);
    expect(screen.queryByText("볼 수 있는 요청 기록이 없습니다.")).toBeNull();
    expect(screen.queryByRole("link", { name: "CSV 내려받기" })).toBeNull();
  });

  test("the requests are this agent's, without an agent column", async () => {
    open(
      [HOOK],
      {
        [`GET ${AGENT_LOG}`]: () =>
          json(200, {
            items: [requestLine()],
            next_cursor: null,
            unseen: [],
            requesters: [],
          }),
      },
      memberMe(),
      undefined,
      `${TAB}#con-secret-log`,
    );
    const table = await screen.findByRole("table", { name: "요청 기록" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["시각", "비밀 값", "요청", "결과", "요청자", "세션"]);
    expect(
      screen.getByRole("link", { name: "CSV 내려받기" }).getAttribute("href"),
    ).toBe(`${AGENT_LOG}/file?language=ko`);
  });
});
