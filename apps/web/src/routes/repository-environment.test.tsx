import { describe, expect, test } from "bun:test";
import {
  refusalNote,
  setupUser,
  setViewport,
  whyNot,
} from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import type { RepositoryEnvironment } from "./repository-environments.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
// It loads on its first open: see slack.test.tsx.
await import("./repository-environment.tsx");

const API = "/v1/repository-environments/api";
const OF_AGENT = `/agents/${AGENT_ID}/repositories/api`;
const OF_WORKSPACE = "/settings/workspace/integrations/github/repositories/api";
const SESSION = "00000000-0000-4000-8000-0000000000c1";
const OTHER_AGENT = "00000000-0000-4000-8000-0000000000a2";
const SHA = "3f9c1d2e4b5a69788796a5b4c3d2e1f001234567";

const LATEST: NonNullable<RepositoryEnvironment["latest"]> = {
  commit_sha: SHA,
  started_at: "2026-12-09T00:00:00.000Z",
  finished_at: "2026-12-09T00:02:14.000Z",
  stopped_at: null,
  hosts: [],
  blocked: [],
  again_at: null,
  log_end: null,
};

const environment = (
  over: Partial<RepositoryEnvironment> = {},
): RepositoryEnvironment => ({
  repository_id: "api",
  name: "acme/api",
  branch: "main",
  state: "ready",
  commands: ["bun install", "bun run build"],
  tools: [{ tool: "node", version: "22.11.0", file: ".nvmrc" }],
  starts_from: { made_at: "2026-12-09T00:02:14.000Z" },
  latest: LATEST,
  session: null,
  pull_request: null,
  agents: [{ id: AGENT_ID, name: "리뷰 도우미" }],
  can_prepare: true,
  can_manage: true,
  ...over,
});

const NOTHING_YET: Partial<RepositoryEnvironment> = {
  state: "none",
  commands: [],
  tools: [],
  starts_from: null,
  latest: null,
};

const routes = (
  answer: RepositoryEnvironment | (() => Response),
  extra: Routes = {},
): Routes => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${API}`]: () =>
    typeof answer === "function" ? answer() : json(200, answer),
  ...extra,
});

const head = async () => {
  await screen.findByRole("heading", { level: 1, name: "acme/api" });
  return document.querySelector("[data-slot=page-header]") as HTMLElement;
};
const button = (name: string) => screen.queryByRole("button", { name });

describe("how a repository stands", () => {
  const FAILED = { ...LATEST, stopped_at: 2, log_end: "error: exit 1" };
  const HOSTS = { ...LATEST, hosts: ["a.example.com", "b.example.com"] };
  const FROM_SCRATCH = "다음 세션은 처음부터 설치하고 시작합니다.";
  const ABOUT = "미리 준비해 두면 다음 세션이 바로 일을 시작합니다.";
  test.each([
    ["ready", {}, "환경 준비됨", "준비된 환경에서 바로 시작합니다."],
    ["running", {}, "환경 준비 중", "앞서 준비한 환경으로 시작합니다."],
    ["running", { starts_from: null }, "환경 준비 중", FROM_SCRATCH],
    ["failed", { latest: FAILED }, "환경 준비 실패", "에 준비한 환경으로"],
    [
      "failed",
      { latest: FAILED, starts_from: null },
      "환경 준비 실패",
      FROM_SCRATCH,
    ],
    ["secret", { latest: null }, "세션마다 준비", "비밀 값을 써서"],
    [
      "outside",
      { latest: HOSTS },
      "세션마다 준비",
      "확인할 수 없는 파일: a.example.com, b.example.com",
    ],
    ["none", NOTHING_YET, "환경 준비 안 됨", ABOUT],
    ["none", { latest: null }, "환경 준비 안 됨", FROM_SCRATCH],
    ["finding", NOTHING_YET, "준비 방법 찾는 중", ABOUT],
    ["proposal", NOTHING_YET, "준비 PR 병합 대기", ABOUT],
  ] as const)("%s %j", async (state, over, words, next) => {
    renderAt(OF_AGENT, routes(environment({ ...over, state })));
    const top = await head();
    expect(top.textContent).toContain(words);
    expect(top.textContent).toContain(next);
  });

  test("one that is ready shows when it was made, from which commit, the commands and the tools", async () => {
    renderAt(OF_AGENT, routes(environment()));
    await head();
    const commit = screen.getByRole("link", { name: "3f9c1d2" });
    expect(commit.getAttribute("href")).toBe(
      `https://github.com/acme/api/commit/${SHA}`,
    );
    expect(commit.parentElement?.textContent).toMatch(
      /main 3f9c1d2 · 2분 14초$/,
    );
    expect(screen.getByText(/^bun install/).textContent).toBe(
      "bun install\nbun run build",
    );
    expect(screen.getByText("Node.js")).toBeDefined();
    expect(screen.getByText(".nvmrc")).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "GitHub에서 보기" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/api");
  });

  test.each([
    ["ko", "2번째 명령에서 멈췄습니다", "고쳐 달라고 하기"],
    ["en", "2nd", "environment set up Dec 9"],
    ["ja", "2 番目のコマンドで止まりました", "直してもらう"],
  ] as const)(
    "one that stopped says at which command, with the end of its log (%s)",
    async (locale, title, words) => {
      renderAt(
        OF_AGENT,
        routes(environment({ state: "failed", latest: FAILED })),
        locale,
      );
      await head();
      expect(
        screen.getByRole("heading", { level: 2, name: new RegExp(title) }),
      ).toBeDefined();
      expect(screen.getByText("error: exit 1")).toBeDefined();
      expect(document.body.textContent).toContain(words);
    },
  );

  const FILES = {
    ...HOSTS,
    unverified_files: ["a.example.com/tool.tar.gz", "b.example.com"],
  };
  const BLOCKED = {
    ...LATEST,
    again_at: null,
    blocked: [
      { name: "left", version: "1.0.0", reason: "known_malware" as const },
      { name: "right", version: "2.0.0", reason: "release_too_new" as const },
    ],
    blocked_files: [
      { name: "a.example.com/x.zip", reason: "differs" as const },
      { name: "a.example.com/y.zip", reason: "withdrawn" as const },
    ],
  };
  test.each([
    [
      "ko",
      "준비하면서 받는 파일 가운데 확인할 수 없는 것이 있어서, 세션이 시작할 때마다 설치합니다.확인할 수 없는 파일: a.example.com/tool.tar.gz, b.example.com",
    ],
    [
      "en",
      "Some files downloaded during setup can't be verified, so each session installs them when it starts.Files that can't be verified: a.example.com/tool.tar.gz, b.example.com",
    ],
    [
      "ja",
      "準備中にダウンロードするファイルに確認できないものがあるため、セッションが始まるたびにインストールします。確認できないファイル: a.example.com/tool.tar.gz, b.example.com",
    ],
  ] as const)(
    "the files that could not be verified are named (%s)",
    async (locale, text) => {
      renderAt(
        OF_AGENT,
        routes(environment({ state: "outside", latest: FILES })),
        locale,
      );
      expect((await head()).textContent).toContain(text);
    },
  );

  test.each([
    [
      "ko",
      "막힌 것: left 1.0.0 (악성으로 알려진 패키지), right 2.0.0 (출시 7일 미만), a.example.com/x.zip (알려진 것과 내용이 다름), a.example.com/y.zip (목록에서 거둠)",
    ],
    [
      "en",
      "Blocked: left 1.0.0 (Known malware), right 2.0.0 (Released less than 7 days ago), a.example.com/x.zip (Not the contents it is known for), a.example.com/y.zip (Taken off the list)",
    ],
    [
      "ja",
      "ブロックされたもの: left 1.0.0（既知の悪性パッケージ）, right 2.0.0（公開から7日未満）, a.example.com/x.zip（既知のものと内容が異なる）, a.example.com/y.zip（リストから取り下げ）",
    ],
  ] as const)(
    "the files that were blocked are named, and why (%s)",
    async (locale, text) => {
      renderAt(
        OF_AGENT,
        routes(environment({ state: "failed", latest: BLOCKED })),
        locale,
      );
      await head();
      expect(document.body.textContent).toContain(text);
    },
  );

  test("one with a blocked package names each, why, and when it is made again", async () => {
    renderAt(
      OF_AGENT,
      routes(
        environment({
          state: "failed",
          latest: {
            ...LATEST,
            again_at: "2026-12-12T00:00:00.000Z",
            blocked: [
              { name: "left", version: "*", reason: "known_malware" },
              { name: "right", version: "2.0.0", reason: "release_too_new" },
            ],
          },
        }),
      ),
    );
    await head();
    const section = screen
      .getByRole("heading", {
        name: "막힌 파일이 있어서 이번에 준비한 것은 쓰지 않습니다",
      })
      .closest("section") as HTMLElement;
    expect(section.textContent).toMatch(
      /막힌 것: left .+\(.+\), right 2\.0\.0 \(.+\)/,
    );
    expect(section.textContent).toMatch(/12월 12일.*에 다시 준비합니다\./);
  });

  describe.each([
    ["ko", "7일마다", "다시 준비하기"],
    ["en", "every 7 days", "Set up again"],
    ["ja", "7 日ごと", "準備し直す"],
  ] as const)("when it is prepared again (%s)", (locale, words, again) => {
    test.each([
      ["ready", {}, true, true],
      ["failed", {}, true, true],
      ["none", { latest: null }, true, false],
      ["outside", {}, false, true],
      ["secret", {}, false, false],
      // No agent that uses it takes public packages.
      ["ready", { can_prepare: false }, false, false],
      ["failed", { can_prepare: false }, false, false],
      ["outside", { can_prepare: false }, false, false],
      ["none", { can_prepare: false }, false, false],
    ] as const)("%s %j", async (state, over, byTime, asked) => {
      renderAt(OF_AGENT, routes(environment({ ...over, state })), locale);
      await head();
      expect([
        document.body.textContent?.includes(words),
        button(again) !== null,
      ]).toEqual([byTime, asked]);
    });
  });

  test.each([
    ["secret", {}],
    ["none", { can_prepare: false, latest: null }],
  ] as const)(
    "%s %j has commands to show, and no preparation",
    async (state, over) => {
      renderAt(OF_AGENT, routes(environment({ ...over, state })));
      await head();
      const titles = screen
        .getAllByRole("heading", { level: 2 })
        .map(({ textContent }) => textContent);
      expect(titles).toEqual(["준비 명령", "도구 버전"]);
      expect(button("로그 보기")).toBeNull();
    },
  );

  test("one nothing is prepared for still shows the last log", async () => {
    renderAt(
      OF_AGENT,
      routes(environment({ state: "failed", can_prepare: false })),
    );
    await head();
    expect(button("로그 보기")).not.toBeNull();
  });

  test("a suggestion shows its commands and leads to its pull request", async () => {
    renderAt(
      OF_AGENT,
      routes(
        environment({
          ...NOTHING_YET,
          state: "proposal",
          pull_request: {
            number: 128,
            url: "https://github.com/acme/api/pull/128",
            commands: ["go mod download"],
          },
        }),
      ),
    );
    await head();
    expect(screen.getByText("PR #128을 병합하면 적용됩니다.")).toBeDefined();
    expect(screen.getByText("go mod download")).toBeDefined();
    expect(
      screen.getByRole("link", { name: /^PR 보기/ }).getAttribute("href"),
    ).toBe("https://github.com/acme/api/pull/128");
    expect(button("에이전트에게 맡기기")).toBeNull();
  });

  test.each([
    [122, "#122를"],
    [123, "#123을"],
  ])("the particle after the number %d is its own", async (number, words) => {
    renderAt(
      OF_AGENT,
      routes(
        environment({
          ...NOTHING_YET,
          state: "proposal",
          pull_request: { number, url: "https://github.com/x", commands: null },
        }),
      ),
    );
    await head();
    expect(document.body.textContent).toContain(words);
  });

  test("one being looked for leads to the session, and says only so to who may not see it", async () => {
    const session = {
      session_id: SESSION,
      agent: { id: AGENT_ID, name: "리뷰 도우미" },
      started_at: new Date().toISOString(),
    };
    const { container } = renderAt(
      OF_AGENT,
      routes(environment({ ...NOTHING_YET, state: "finding", session })),
    );
    await head();
    expect(
      within(container)
        .getByRole("link", { name: "세션 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${SESSION}`);
    expect(within(container).getByText("방금 시작")).toBeDefined();
  });

  test.each(["finding", "proposal"] as const)(
    "%s by a session that may not be seen shows the state alone",
    async (state) => {
      renderAt(OF_AGENT, routes(environment({ ...NOTHING_YET, state })));
      const top = await head();
      expect(top.parentElement?.querySelectorAll("section")).toHaveLength(0);
      expect(button("에이전트에게 맡기기")).toBeNull();
    },
  );

  test("one turned off or disconnected is not found", async () => {
    renderAt(
      OF_AGENT,
      routes(() => apiError(404, "NOT_FOUND", "refused")),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-status=not-found]")).not.toBeNull(),
    );
  });
});

describe("what a reader may do", () => {
  test("only who manages it reads the log or prepares it again", async () => {
    renderAt(OF_AGENT, routes(environment({ can_manage: false })));
    await head();
    expect(button("로그 보기")).toBeNull();
    expect(button("다시 준비하기")).toBeNull();
    expect(button("에이전트에게 맡기기")).not.toBeNull();
  });

  test("who may use no agent of it asks none", async () => {
    renderAt(OF_AGENT, routes(environment({ agents: [] })));
    await head();
    expect(button("로그 보기")).not.toBeNull();
    expect(button("에이전트에게 맡기기")).toBeNull();
  });

  test("one under way is not prepared again", async () => {
    renderAt(OF_AGENT, routes(environment({ state: "running" })));
    await head();
    expect(button("다시 준비하기")).toBeNull();
  });

  test("one that downloads from elsewhere has no fix to ask for", async () => {
    renderAt(OF_AGENT, routes(environment({ state: "outside" })));
    await head();
    expect(button("고쳐 달라고 하기")).toBeNull();
    expect(button("로그 보기")).not.toBeNull();
    expect(button("다시 준비하기")).not.toBeNull();
  });

  test("the log opens in a window, read when it opens", async () => {
    const { api } = renderAt(
      OF_AGENT,
      routes(environment(), {
        [`GET ${API}/log`]: () => json(200, { log: "+ bun install\ndone" }),
      }),
    );
    await head();
    const read = () => api.calls.some(({ path }) => path === `${API}/log`);
    expect(read()).toBe(false);
    await (await setupUser()).click(button("로그 보기") as HTMLElement);
    const window = await screen.findByRole("dialog", { name: "준비 로그" });
    expect((await within(window).findByText(/bun install/)).textContent).toBe(
      "+ bun install\ndone",
    );
  });

  test("preparing it again shows it under way, and a refusal says why", async () => {
    let refused = true;
    let state: RepositoryEnvironment["state"] = "ready";
    renderAt(
      OF_AGENT,
      routes(() => json(200, environment({ state })), {
        [`POST ${API}/preparations`]: () => {
          if (refused) return apiError(403, "FORBIDDEN", "refused");
          state = "running";
          return new Response(null, { status: 204 });
        },
      }),
    );
    await head();
    const user = await setupUser();
    await user.click(button("다시 준비하기") as HTMLElement);
    await waitFor(() => expect(refusalNote()).not.toBeNull());
    refused = false;
    await user.click(button("다시 준비하기") as HTMLElement);
    await waitFor(() => expect(screen.getByText("환경 준비 중")).toBeDefined());
  });
});

describe("asking an agent", () => {
  const SESSIONS = `${API}/sessions`;
  const asked = (api: ReturnType<typeof renderAt>["api"]) =>
    api.calls.filter(({ path }) => path === SESSIONS);

  test("starts a session of the agent, and the page shows it being looked for", async () => {
    let state: RepositoryEnvironment["state"] = "none";
    const { api } = renderAt(
      OF_AGENT,
      routes(() => json(200, environment({ ...NOTHING_YET, state })), {
        [`POST ${SESSIONS}`]: () => {
          state = "finding";
          return json(200, { started: true, session_id: SESSION });
        },
      }),
      "en",
    );
    await head();
    const user = await setupUser();
    await user.click(
      screen.getByRole("button", { name: "Ask an agent" }) as HTMLElement,
    );
    const window = await screen.findByRole("dialog");
    expect(within(window).queryByRole("combobox")).toBeNull();
    await user.click(
      within(window).getAllByRole("button").at(-1) as HTMLElement,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked(api).map(({ body }) => body)).toEqual([
      { agent_id: AGENT_ID, locale: "en" },
    ]);
    expect(button("Ask an agent")).toBeNull();
  });

  test("one asked again after no answer is the same request, and after a refusal a new one", async () => {
    const answers = [500, 403, 200];
    const { api } = renderAt(
      OF_AGENT,
      routes(environment({ state: "failed" }), {
        [`POST ${SESSIONS}`]: () => {
          const status = answers.shift();
          if (status === 500) return apiError(500, "INTERNAL", "refused");
          if (status === 403) return apiError(403, "FORBIDDEN", "refused");
          return json(200, { started: false, session_id: null });
        },
      }),
    );
    await head();
    const user = await setupUser();
    await user.click(button("고쳐 달라고 하기") as HTMLElement);
    const window = await screen.findByRole("dialog", {
      name: "에이전트에게 고쳐 달라고 할까요?",
    });
    for (const count of [1, 2, 3]) {
      await user.click(within(window).getByRole("button", { name: "맡기기" }));
      await waitFor(() => expect(asked(api)).toHaveLength(count));
      if (count < 3) await waitFor(() => expect(refusalNote()).not.toBeNull());
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [first, second, third] = asked(api).map(({ headers }) =>
      headers.get("Idempotency-Key"),
    );
    expect(first).toBeString();
    expect(second).toBe(first as string);
    expect(third).not.toBe(first as string);
  });

  const BLOCKED = {
    id: AGENT_ID,
    name: "리뷰 도우미",
    shell_blocked: true,
  } as const;
  test.each([
    [
      "ko",
      NOTHING_YET,
      "에이전트에게 맡기기",
      "셸을 차단한 에이전트에는 맡길 수 없습니다.",
    ],
    ["en", {}, "Ask an agent", "Agents with the shell blocked can't be asked."],
    [
      "ja",
      { state: "failed" },
      "直してもらう",
      "シェルをブロックしたエージェントには任せられません。",
    ],
  ] as const)(
    "one whose shell is blocked cannot be, and the page says why (%s)",
    async (locale, over, name, why) => {
      renderAt(
        OF_AGENT,
        routes(environment({ ...over, agents: [BLOCKED] })),
        locale,
      );
      await head();
      expect(await whyNot(await setupUser(), button(name) as HTMLElement)).toBe(
        why,
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  test("from the workspace's list one whose shell is blocked is not to be picked, and one blocked since says so", async () => {
    let agents: RepositoryEnvironment["agents"] = [
      BLOCKED,
      { id: OTHER_AGENT, name: "배포 도우미" },
    ];
    const { api } = renderAt(
      OF_WORKSPACE,
      routes(() => json(200, environment({ ...NOTHING_YET, agents })), {
        [`POST ${SESSIONS}`]: () => {
          agents = agents.map((agent) => ({ ...agent, shell_blocked: true }));
          return apiError(409, "AGENT_NOT_RUNNABLE", "refused", false, {
            reason_code: "shell_blocked",
          });
        },
      }),
    );
    await head();
    const user = await setupUser();
    await user.click(button("에이전트에게 맡기기") as HTMLElement);
    const window = await screen.findByRole("dialog");
    const option = (name: string) =>
      within(window).getByRole("option", { name }) as HTMLOptionElement;
    expect(option("리뷰 도우미").disabled).toBe(true);
    expect(option("배포 도우미").selected).toBe(true);
    const why = "셸을 차단한 에이전트에는 맡길 수 없습니다.";
    expect(within(window).getByText(why)).toBeDefined();
    await user.click(within(window).getByRole("button", { name: "맡기기" }));
    expect((await refusalNote()).textContent).toBe(why);
    expect(asked(api)[0]?.body).toMatchObject({ agent_id: OTHER_AGENT });
    await waitFor(() => expect(option("배포 도우미").disabled).toBe(true));
  });

  test("from the workspace's list the agent is picked among those the reader may ask", async () => {
    const { api } = renderAt(
      OF_WORKSPACE,
      routes(
        environment({
          ...NOTHING_YET,
          agents: [
            { id: AGENT_ID, name: "리뷰 도우미" },
            { id: OTHER_AGENT, name: "배포 도우미" },
          ],
        }),
        {
          [`POST ${SESSIONS}`]: () =>
            json(200, { started: true, session_id: SESSION }),
        },
      ),
    );
    await head();
    const user = await setupUser();
    await user.click(button("에이전트에게 맡기기") as HTMLElement);
    const window = await screen.findByRole("dialog");
    await user.selectOptions(
      within(window).getByRole("combobox", { name: "맡길 에이전트" }),
      "배포 도우미",
    );
    await user.click(within(window).getByRole("button", { name: "맡기기" }));
    await waitFor(() => expect(asked(api)).toHaveLength(1));
    expect(asked(api)[0]?.body).toEqual({
      agent_id: OTHER_AGENT,
      locale: "ko",
    });
    // The server holds it to the list it was opened from.
    expect(asked(api)[0]?.search).toBe("");
  });
});

describe("where it is opened from", () => {
  test.each([
    [OF_AGENT, `/agents/${AGENT_ID}?tab=github`],
    [OF_WORKSPACE, "/settings/workspace/integrations/github"],
  ])(
    "a phone's line names the repository under GitHub's logo and leads back to the list (%s)",
    async (path, back) => {
      setViewport({ width: 390, height: 844 });
      try {
        const answer = environment({ repository_id: "acme/api" });
        renderAt(
          path.replace(/api$/, "acme%2Fapi"),
          routes(answer, {
            [`GET ${API.replace(/api$/, "acme%2Fapi")}`]: () =>
              json(200, answer),
          }),
        );
        await head();
        const line = document.querySelector(
          "[data-slot=phone-header]",
        ) as HTMLElement;
        await waitFor(() => expect(line.textContent).toContain("acme/api"));
        expect(
          within(line).getByRole("link", { name: "뒤로" }).getAttribute("href"),
        ).toBe(back);
        // The way back's arrow, and the logo.
        expect(line.querySelectorAll("svg")).toHaveLength(2);
      } finally {
        setViewport({ width: 1440, height: 900 });
      }
    },
  );

  test("an agent's leads back to its GitHub page", async () => {
    const { api } = renderAt(OF_AGENT, routes(environment()));
    await head();
    expect(
      within(screen.getByRole("navigation", { name: "위치" }))
        .getByRole("link", { name: "GitHub" })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=github`);
    expect(api.calls.find(({ path }) => path === API)?.search).toBe(
      `?agent_id=${AGENT_ID}`,
    );
  });

  test("the workspace's leads back to the workspace's, and is not for a member", async () => {
    renderAt(OF_WORKSPACE, routes(environment()));
    await head();
    expect(
      within(screen.getByRole("navigation", { name: "위치" }))
        .getByRole("link", { name: "GitHub" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/github");
  });

  test("a member is told the workspace's is not theirs, and nothing is asked for", async () => {
    const { api } = renderAt(
      OF_WORKSPACE,
      routes(environment(), {
        "GET /v1/auth/me": () => json(200, memberMe()),
      }),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-status=forbidden]")).not.toBeNull(),
    );
    expect(api.calls.some(({ path }) => path === API)).toBe(false);
  });
});
