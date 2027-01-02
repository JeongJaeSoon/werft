import { afterEach, expect, test } from "bun:test";
import type { AgentDetail, SecurityLevel } from "@werft-ai/contracts";
import {
  refusalNote,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const path = `/v1/agents/${AGENT_ID}`;
const page = `/agents/${AGENT_ID}?tab=runtime`;

function routes({
  start = "standard",
  unavailable = [],
  gvisor,
  refuse,
  member = false,
}: {
  start?: SecurityLevel;
  unavailable?: AgentDetail["unavailable_security_levels"];
  /** Left out, as a server older than the field answers. */
  gvisor?: boolean;
  /** The reason code the server refuses every save with. */
  refuse?: string;
  member?: boolean;
} = {}) {
  const server = agentServer(member ? { actions: [] } : {});
  const patches: unknown[] = [];
  let level = start;
  const detail = () => {
    const read = server.detail();
    return {
      ...read,
      agent: { ...read.agent, security_level: level },
      unavailable_security_levels: unavailable,
      ...(gvisor === undefined ? {} : { standard_runtime_available: gvisor }),
    };
  };
  return {
    patches,
    /** Another window saves this level. */
    elsewhere: (saved: SecurityLevel) => {
      level = saved;
    },
    api: {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${path}`]: () => json(200, detail()),
      [`PATCH ${path}`]: async (request: Request) => {
        const body = await request.json();
        patches.push(body);
        if (refuse)
          return apiError(400, "BAD_REQUEST", "refused", false, {
            field: "security_level",
            reason_code: refuse,
          });
        level = body.security_level;
        return json(200, {
          ...detail(),
          settings_save: {
            status: "unchanged",
            reason: null,
            settings_id: null,
            version_id: null,
          },
        });
      },
    },
  };
}

const NAMES = {
  ko: "기본 격리 수준",
  en: "Default isolation level",
  ja: "既定の分離レベル",
} as const;

const group = async (name: string = NAMES.ko) =>
  within(await screen.findByRole("radiogroup", { name }));
const describedBy = (radio: HTMLElement) =>
  (radio.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent);
const checked = (radio: HTMLElement) => radio.getAttribute("aria-checked");

test.each([
  [
    "ko",
    "에이전트가 할 수 있는 일은 바꾸지 않습니다. 실행 칸을 서버와 얼마나 단단히 떼어 놓을지만 정합니다.",
    ["가벼움 · 컨테이너", "표준 · gVisor", "전용 VM · Kata"],
  ],
  [
    "en",
    "This does not change what the agent can do. It only controls how closely its runtime is isolated from the server.",
    ["Light · Container", "Standard · gVisor", "Dedicated VM · Kata"],
  ],
  [
    "ja",
    "エージェントができることは変わりません。実行環境をサーバーからどの程度分離するかだけを決めます。",
    ["軽量 · コンテナ", "標準 · gVisor", "専用VM · Kata"],
  ],
] as const)(
  "%s: a section of its own says it is no permission, and names three levels each with a line",
  async (locale, guide, levels) => {
    renderAt(page, routes().api, locale);
    const radios = (await group(NAMES[locale])).getAllByRole("radio");
    expect(screen.getByText(guide)).toBeTruthy();
    expect(
      radios.map(
        (radio) =>
          document.querySelector(`label[for="${radio.id}"]`)?.textContent,
      ),
    ).toEqual([...levels]);
    expect(radios.map((radio) => describedBy(radio).length)).toEqual([1, 1, 1]);
    expect(radios.map(checked)).toEqual(["false", "true", "false"]);
  },
);

test("raising saves at once; lowering says what gets weaker and saves only once confirmed", async () => {
  const { api, patches } = routes();
  renderAt(page, api);
  const radios = await group();
  const [reduced, standard, highest] = radios.getAllByRole("radio") as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  const user = await setupUser();
  await user.click(highest);
  await waitFor(() => expect(checked(highest)).toBe("true"));
  expect(patches).toEqual([{ security_level: "highest" }]);
  await waitFor(() => expect(standard.hasAttribute("disabled")).toBe(false));

  await user.click(standard);
  const toStandard = await screen.findByRole("alertdialog");
  expect(toStandard.textContent).toContain(
    "별도 커널을 쓰는 가상 머신을 더는 쓰지 않아",
  );
  await user.click(within(toStandard).getByRole("button", { name: "취소" }));
  expect(patches).toHaveLength(1);
  expect(checked(highest)).toBe("true");

  await user.click(reduced);
  const toReduced = await screen.findByRole("alertdialog");
  expect(toReduced.textContent).toContain("‘가벼움 · 컨테이너’로 낮출까요?");
  expect(toReduced.textContent).toContain("서버의 커널을 함께 쓰게 되어");
  await user.click(within(toReduced).getByRole("button", { name: "낮추기" }));
  await waitFor(() => expect(checked(reduced)).toBe("true"));
  expect(patches).toEqual([
    { security_level: "highest" },
    { security_level: "reduced" },
  ]);
});

const phone = () => setViewport({ width: 390, height: 844 });
afterEach(() => setViewport({ width: 1024, height: 768 }));

test("on a phone it is one row with the level, picked in a window that says what each does and still asks before lowering", async () => {
  phone();
  const { api, patches } = routes({ start: "highest" });
  renderAt(page, api);
  const user = await setupUser();
  const row = await screen.findByRole("button", {
    name: "격리 수준 전용 VM · Kata",
  });
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  await user.click(row);
  const window = within(await screen.findByRole("dialog"));
  const level = (name: string) =>
    window
      .getAllByRole("button")
      .find((button) => button.textContent?.startsWith(name)) as HTMLElement;
  expect(level("전용 VM · Kata").getAttribute("aria-pressed")).toBe("true");
  expect(level("표준 · gVisor").textContent?.length).toBeGreaterThan(
    "표준 · gVisor".length,
  );
  await user.click(level("표준 · gVisor"));
  const asked = await screen.findByRole("alertdialog");
  expect(patches).toHaveLength(0);
  await user.click(within(asked).getByRole("button", { name: "낮추기" }));
  await screen.findByRole("button", { name: "격리 수준 표준 · gVisor" });
  expect(patches).toEqual([{ security_level: "standard" }]);
});

test("on a phone someone who does not manage the agent reads why, and can pick none", async () => {
  phone();
  renderAt(page, routes({ member: true }).api);
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", { name: /^격리 수준 표준 · gVisor/ }),
  );
  const window = await screen.findByRole("dialog");
  expect(window.textContent).toContain(
    "에이전트 관리자와 오너만 할 수 있습니다.",
  );
  expect(window.textContent).not.toContain("전용 VM · Kata");
});

test("a level someone else raised meanwhile is not lowered without asking", async () => {
  const { api, patches, elsewhere } = routes({ start: "reduced" });
  renderAt(page, api);
  const [, standard, highest] = (await group()).getAllByRole("radio") as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  elsewhere("highest");
  const user = await setupUser();
  await user.click(standard);
  const asked = await screen.findByRole("alertdialog");
  expect(asked.textContent).toContain(
    "별도 커널을 쓰는 가상 머신을 더는 쓰지 않아",
  );
  expect(checked(highest)).toBe("true");
  expect(patches).toEqual([]);
  await user.click(within(asked).getByRole("button", { name: "낮추기" }));
  await waitFor(() => expect(checked(standard)).toBe("true"));
  expect(patches).toEqual([{ security_level: "standard" }]);
});

test("a level the installation refuses cannot be chosen and says why, but the one the agent has stays its choice", async () => {
  const { api } = routes({
    start: "reduced",
    unavailable: [
      { level: "reduced", reason: "isolation_level_below_lowest" },
      { level: "highest", reason: "isolation_level_unavailable" },
    ],
  });
  renderAt(page, api);
  const radios = (await group()).getAllByRole("radio");
  expect(radios.map((radio) => radio.hasAttribute("disabled"))).toEqual([
    false,
    false,
    true,
  ]);
  expect(radios.map((radio) => describedBy(radio)[0])).toEqual([
    "서버의 커널을 함께 씁니다. 표준보다 덜 단단히 가둡니다.이 설치가 허용하는 가장 낮은 수준보다 낮습니다.",
    "gVisor가 시스템 호출을 중간에서 처리합니다.",
    "별도 커널을 쓰는 가상 머신에서 실행합니다. 별도 서버와 추가 메모리를 사용합니다.이 설치에는 전용 VM이 준비되어 있지 않습니다.",
  ]);
});

const NO_VM = {
  level: "highest",
  reason: "isolation_level_unavailable",
} as const;
const BELOW = { reason: "isolation_level_below_lowest" } as const;

test.each([
  [
    "ko",
    "서버의 커널을 함께 씁니다.",
    "이 설치에는 gVisor가 없어 가벼움과 같게 실행됩니다.",
  ],
  [
    "en",
    "Shares the server kernel.",
    "This installation has no gVisor, so it runs the same as Light.",
  ],
  [
    "ja",
    "サーバーのカーネルを共有します。",
    "このインストールには gVisor がないため、軽量と同じように実行されます。",
  ],
] as const)(
  "%s: without gVisor, Standard stays a choice and says it runs as Light does",
  async (locale, light, standard) => {
    const { api, patches } = routes({
      start: "reduced",
      gvisor: false,
      unavailable: [NO_VM],
    });
    renderAt(page, api, locale);
    const radios = (await group(NAMES[locale])).getAllByRole("radio");
    expect(radios.slice(0, 2).map((radio) => describedBy(radio)[0])).toEqual([
      light,
      standard,
    ]);
    expect(radios.map((radio) => radio.hasAttribute("disabled"))).toEqual([
      false,
      false,
      true,
    ]);
    const user = await setupUser();
    await user.click(radios[1] as HTMLElement);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches).toEqual([{ security_level: "standard" }]);
  },
);

test("with gVisor, Standard says what gVisor does", async () => {
  renderAt(page, routes({ gvisor: true }).api);
  const standard = (await group()).getAllByRole("radio")[1] as HTMLElement;
  expect(describedBy(standard)).toEqual([
    "gVisor가 시스템 호출을 중간에서 처리합니다.",
  ]);
});

test("without gVisor and with Standard as the lowest level, Standard says its sessions wait", async () => {
  const { api } = routes({
    gvisor: false,
    unavailable: [{ level: "reduced", ...BELOW }, NO_VM],
  });
  renderAt(page, api);
  const standard = (await group()).getAllByRole("radio")[1] as HTMLElement;
  expect(describedBy(standard)).toEqual([
    "이 설치에는 gVisor가 없어 세션이 시작되지 않고 기다립니다.",
  ]);
});

test("a Standard below the lowest level says only that, with or without gVisor to run it", async () => {
  const { api } = routes({
    gvisor: false,
    unavailable: [
      { level: "reduced", ...BELOW },
      { level: "standard", ...BELOW },
    ],
  });
  renderAt(page, api);
  const standard = (await group()).getAllByRole("radio")[1] as HTMLElement;
  expect(describedBy(standard)).toEqual([
    "이 설치가 허용하는 가장 낮은 수준보다 낮습니다.",
  ]);
});

test.each<
  [
    string,
    SecurityLevel,
    number,
    boolean,
    AgentDetail["unavailable_security_levels"],
    string,
  ]
>([
  [
    "standard to light without gVisor changes nothing now",
    "standard",
    0,
    false,
    [NO_VM],
    "이 설치에는 gVisor가 없어 지금 달라지는 것은 없습니다. 나중에 gVisor를 설정해도 이 에이전트는 서버의 커널을 함께 씁니다.",
  ],
  [
    "VM to standard without a VM changes nothing now",
    "highest",
    1,
    true,
    [NO_VM],
    "이 설치에는 전용 VM이 없어 지금도 표준으로 실행되므로 달라지는 것은 없습니다. 나중에 전용 VM을 준비해도 이 에이전트는 표준으로 실행됩니다.",
  ],
  [
    "VM to standard with neither starts what waits",
    "highest",
    1,
    false,
    [NO_VM],
    "이 설치에는 전용 VM도 gVisor도 없어 지금은 세션이 시작되지 않고 기다립니다. 낮추면 서버의 커널을 함께 쓰는 컨테이너에서 실행됩니다.",
  ],
  [
    "VM to a standard that is the lowest level and has no gVisor waits",
    "highest",
    1,
    false,
    [{ level: "reduced", ...BELOW }],
    "이 설치에는 gVisor가 없어 이 에이전트의 세션이 시작되지 않고 기다립니다. 이미 실행 중인 작업은 끝날 때까지 그대로입니다.",
  ],
  [
    "VM to standard without gVisor gets weaker",
    "highest",
    1,
    false,
    [],
    "별도 커널을 쓰는 가상 머신을 더는 쓰지 않아 지금보다 덜 단단히 갇힙니다. 이미 실행 중인 작업은 끝날 때까지 그대로입니다.",
  ],
  [
    "VM that runs at standard to light gets weaker",
    "highest",
    0,
    true,
    [NO_VM],
    "실행 칸이 서버의 커널을 함께 쓰게 되어 지금보다 덜 단단히 갇힙니다. 이미 실행 중인 작업은 끝날 때까지 그대로입니다.",
  ],
])(
  "lowering says what this installation changes: %s",
  async (_name, start, to, gvisor, unavailable, consequence) => {
    renderAt(page, routes({ start, gvisor, unavailable }).api);
    const radio = (await group()).getAllByRole("radio")[to] as HTMLElement;
    const user = await setupUser();
    await user.click(radio);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(consequence).textContent).toBe(consequence);
  },
);

test("a refusal of the server is said in words and the level stays", async () => {
  const { api, patches } = routes({ refuse: "isolation_level_unavailable" });
  renderAt(page, api);
  const highest = (await group()).getAllByRole("radio")[2] as HTMLElement;
  const user = await setupUser();
  await user.click(highest);
  expect((await refusalNote()).textContent).toBe(
    "이 설치에는 전용 VM이 준비되어 있지 않습니다.",
  );
  expect(patches).toHaveLength(1);
  expect(checked(highest)).toBe("false");
});

test("someone who does not manage the agent reads the level and cannot change it", async () => {
  renderAt(page, routes({ member: true }).api);
  const radios = (await group()).getAllByRole("radio");
  expect(radios.map(checked)).toEqual(["false", "true", "false"]);
  expect(radios.every((radio) => radio.hasAttribute("disabled"))).toBe(true);
});
