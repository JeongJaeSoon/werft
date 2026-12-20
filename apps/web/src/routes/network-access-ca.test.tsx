import { describe, expect, spyOn, test } from "bun:test";
import type { EgressCa, EgressCaStatus } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/network-access";
const READ = "/v1/workspace/egress-ca";
const ROTATE = `${READ}/rotate`;
const CERTIFICATE =
  "-----BEGIN CERTIFICATE-----\nMIIBtest\n-----END CERTIFICATE-----\n";

function ca(over: Partial<EgressCa>): EgressCa {
  return {
    id: crypto.randomUUID(),
    state: "current",
    fingerprint: crypto.randomUUID().replaceAll("-", "").repeat(2),
    certificate: CERTIFICATE,
    created_at: "2026-12-01T09:00:00.000Z",
    expires_at: "2028-11-30T09:00:00.000Z",
    trusted_until: null,
    ...over,
  };
}

const EXPIRY =
  "Werft는 CA가 끝나기 전에 스스로 돌리지 않습니다. CA가 끝나면 그 CA가 서명한 잎 인증서도 믿기지 않아 풀어 보는 주소의 연결이 실패합니다. 끝나는 날보다 넉넉히 앞서 돌리기를 누르세요.";

const CURRENT = ca({});
const NEXT = ca({ state: "next", created_at: "2026-12-14T09:00:00.000Z" });
const RETIRED = ca({
  state: "retired",
  trusted_until: "2026-12-15T09:00:00.000Z",
});

/** The page with the authority read answering each status in turn, the last one from then on. */
function routes(
  statuses: readonly EgressCaStatus[],
  rotate?: (request: Request) => Response | Promise<Response>,
) {
  let reads = 0;
  return {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
    "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    [`GET ${READ}`]: () => {
      const status = statuses[Math.min(reads, statuses.length - 1)];
      reads += 1;
      return json(200, status);
    },
    ...(rotate === undefined ? {} : { [`POST ${ROTATE}`]: rotate }),
  };
}

type Call = {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
};
const rotations = (calls: readonly Call[]) =>
  calls
    .filter((call) => call.method === "POST" && call.path === ROTATE)
    .map((call) => call.body);
const reads = (calls: readonly Call[]) =>
  calls.filter((call) => call.method === "GET" && call.path === READ).length;

const section = async () =>
  (await screen.findByRole("heading", { name: "HTTPS 풀기" })).closest(
    "section",
  ) as HTMLElement;
const rows = async () =>
  within(await screen.findByRole("list", { name: "HTTPS 풀기" })).getAllByRole(
    "listitem",
  );

describe("HTTPS 풀기 절", () => {
  test("탭 아래에 늘 보인다: 어느 탭에서도 절이 그대로다", async () => {
    renderAt(PAGE, routes([{ items: [CURRENT], waiting: false }]));
    expect((await rows()).length).toBe(1);
    const user = await setupUser();
    for (const tab of ["요청", "막힌 주소", "허용 주소"]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByRole("heading", { name: "HTTPS 풀기" })).toBeDefined();
      expect(screen.getByRole("list", { name: "HTTPS 풀기" })).toBeDefined();
    }
    // Below the tabs, not inside a panel.
    expect((await section()).closest("[role=tabpanel]")).toBeNull();
  });

  test("아직 없으면 그렇게 적고, 지금 만들기는 확인 창 없이 만들기로 듣는다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(
        [
          { items: [], waiting: false },
          { items: [CURRENT], waiting: false },
        ],
        () =>
          json(200, {
            items: [CURRENT],
            waiting: false,
            receipt_id: crypto.randomUUID(),
          }),
      ),
    );
    const here = within(await section());
    expect(
      await here.findByText(
        "아직 만들지 않았습니다. 처음 필요할 때 만들어집니다.",
      ),
    ).toBeDefined();
    expect(here.queryByRole("button", { name: "돌리기" })).toBeNull();
    expect(here.queryByRole("button", { name: "지금 바꾸기" })).toBeNull();
    const before = reads(api.calls);
    const user = await setupUser();
    await user.click(here.getByRole("button", { name: "지금 만들기" }));
    expect(await screen.findByText("CA를 만들었습니다.")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rotations(api.calls)).toEqual([{ mode: "staged" }]);
    await waitFor(() => expect(reads(api.calls)).toBe(before + 1));
    expect((await rows()).length).toBe(1);
  });

  test("줄마다 상태, 지문, 만든 날과 끝나는 날이 보이고, 물러난 CA는 언제까지 믿는지 보인다", async () => {
    renderAt(PAGE, routes([{ items: [CURRENT, RETIRED], waiting: false }]));
    const [first, second] = await rows();
    expect(first?.textContent).toContain("지금");
    expect(first?.textContent).toContain("지문(SHA-256)");
    expect(first?.textContent).toContain(CURRENT.fingerprint);
    expect(first?.textContent).toContain("만든 날");
    expect(first?.textContent).toContain("끝나는 날");
    expect(first?.textContent).not.toContain("까지 믿습니다");
    expect(second?.textContent).toContain("물러남");
    expect(second?.textContent).toContain(RETIRED.fingerprint);
    expect(second?.textContent).toMatch(/새 세션이 .+까지 믿습니다\./);
    // The certificate's own text is for the download, not the screen.
    expect((await section()).textContent).not.toContain("BEGIN CERTIFICATE");
  });

  test("CA가 있으면 끝나기 전에 스스로 돌지 않으니 미리 돌리라고 적는다", async () => {
    renderAt(PAGE, routes([{ items: [CURRENT], waiting: false }]));
    expect(await within(await section()).findByText(EXPIRY)).toBeDefined();
  });

  test("CA가 아직 없으면 만료 안내를 적지 않는다", async () => {
    renderAt(PAGE, routes([{ items: [], waiting: false }]));
    const here = within(await section());
    await here.findByText(
      "아직 만들지 않았습니다. 처음 필요할 때 만들어집니다.",
    );
    expect(here.queryByText(EXPIRY)).toBeNull();
  });

  test("a state this console does not know shows as sent, and the section and tabs stay up", async () => {
    // Production only warns on a value the contract does not list.
    renderAt(
      PAGE,
      routes([
        {
          items: [CURRENT, { ...RETIRED, state: "revoked" as "retired" }],
          waiting: false,
        },
      ]),
      "ko",
      "warn",
    );
    const [first, second] = await rows();
    expect(first?.textContent).toContain("지금");
    expect(second?.textContent).toContain("revoked");
    expect(
      screen.getByRole("button", { name: "revoked CA의 인증서 내려받기" }),
    ).toBeDefined();
    expect(screen.queryByText("문제가 생겼습니다")).toBeNull();
    for (const tab of ["요청", "막힌 주소", "허용 주소"]) {
      expect(screen.getByRole("tab", { name: tab })).toBeDefined();
    }
  });

  test("[보안] 내려받기는 그 줄의 공개 인증서 글만 파일로 낸다", async () => {
    const saved: Blob[] = [];
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    const names: string[] = [];
    // The link is never attached, so the click is caught on the prototype.
    const click = spyOn(
      HTMLAnchorElement.prototype,
      "click",
    ).mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    try {
      renderAt(PAGE, routes([{ items: [CURRENT, RETIRED], waiting: false }]));
      await rows();
      const user = await setupUser();
      await user.click(
        screen.getByRole("button", { name: "물러남 CA의 인증서 내려받기" }),
      );
      expect(saved.length).toBe(1);
      expect(await saved[0]?.text()).toBe(CERTIFICATE);
      expect(names).toEqual([
        `werft-egress-ca-${RETIRED.fingerprint.slice(0, 8)}.crt`,
      ]);
      expect(
        screen.getByRole("button", { name: "지금 CA의 인증서 내려받기" }),
      ).toBeDefined();
    } finally {
      click.mockRestore();
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
    }
  });

  test("돌리기: 확인 창이 넘겨받는 때와 옛 키가 지워지는 때를 말하고, 확인 뒤에만 staged를 보낸다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(
        [
          { items: [CURRENT], waiting: false },
          { items: [CURRENT, NEXT], waiting: false },
        ],
        () =>
          json(200, {
            items: [CURRENT, NEXT],
            waiting: false,
            receipt_id: crypto.randomUUID(),
          }),
      ),
    );
    await rows();
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", { name: "돌리기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "CA를 돌릴까요?",
    });
    expect(dialog.textContent).toContain(
      "새 CA를 '다음'으로 만듭니다. 그 뒤에 시작하는 세션은 둘 다 믿습니다. 그 전에 시작한 실행이 모두 끝나면 새 CA가 서명을 넘겨받고, 옛 CA의 개인키는 그때 지워집니다.",
    );
    expect(rotations(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "돌리기" }));
    expect(
      await screen.findByText(
        "새 CA를 '다음'으로 만들었습니다. 그 전에 시작한 실행이 모두 끝나면 넘겨받습니다.",
      ),
    ).toBeDefined();
    expect(rotations(api.calls)).toEqual([{ mode: "staged" }]);
    await waitFor(async () => expect((await rows()).length).toBe(2));
    // One is waiting now: no second staged rotation is offered.
    expect(
      within(await section()).queryByRole("button", { name: "돌리기" }),
    ).toBeNull();
  });

  test("돌리기 확인을 취소하면 아무것도 보내지 않는다", async () => {
    const { api } = renderAt(
      PAGE,
      routes([{ items: [CURRENT], waiting: false }]),
    );
    await rows();
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", { name: "돌리기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "CA를 돌릴까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(rotations(api.calls)).toEqual([]);
  });

  test("[보안] 넘김을 기다리면 그 알림 자리에서 지금 바꾸기를 고를 수 있고, 확인 창이 지금 도는 세션의 인증서 오류를 말한 뒤에만 now를 보낸다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(
        [
          { items: [CURRENT, NEXT], waiting: true },
          { items: [{ ...NEXT, state: "current" }, RETIRED], waiting: false },
        ],
        () =>
          json(200, {
            items: [{ ...NEXT, state: "current" }, RETIRED],
            waiting: false,
            receipt_id: crypto.randomUUID(),
          }),
      ),
    );
    const note = (
      await screen.findByText(
        "넘김을 기다리는 중: 옛 CA로 시작한 실행이 아직 있습니다.",
      )
    ).closest("[role=note]") as HTMLElement;
    const here = within(await section());
    // The one way on is in the notice itself.
    expect(here.getAllByRole("button", { name: "지금 바꾸기" }).length).toBe(1);
    expect(here.queryByRole("button", { name: "돌리기" })).toBeNull();
    const user = await setupUser();
    await user.click(within(note).getByRole("button", { name: "지금 바꾸기" }));
    const dialog = await screen.findByRole("dialog", {
      name: "CA를 지금 바꿀까요?",
    });
    expect(dialog.textContent).toContain(
      "지금 도는 세션은 풀어 보는 주소에서 인증서 오류를 봅니다(닫힌 쪽).",
    );
    expect(dialog.textContent).toContain("옛 CA의 개인키는 바로 지워집니다.");
    expect(rotations(api.calls)).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "지금 바꾸기" }),
    );
    expect(await screen.findByText("새 CA로 바꿨습니다.")).toBeDefined();
    expect(rotations(api.calls)).toEqual([{ mode: "now" }]);
    await waitFor(() =>
      expect(
        screen.queryByText(
          "넘김을 기다리는 중: 옛 CA로 시작한 실행이 아직 있습니다.",
        ),
      ).toBeNull(),
    );
  });

  test("기다리는 것이 없을 때의 지금 바꾸기도 같은 확인 창을 거친다", async () => {
    const { api } = renderAt(
      PAGE,
      routes([{ items: [CURRENT], waiting: false }], () =>
        json(200, {
          items: [CURRENT],
          waiting: false,
          receipt_id: crypto.randomUUID(),
        }),
      ),
    );
    await rows();
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", { name: "지금 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "CA를 지금 바꿀까요?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "지금 바꾸기" }),
    );
    await waitFor(() =>
      expect(rotations(api.calls)).toEqual([{ mode: "now" }]),
    );
  });

  const REFUSED: readonly (readonly [number, string, string, string])[] = [
    [
      409,
      "REVISION_CONFLICT",
      "rotation_pending",
      "넘김을 기다리는 CA가 이미 있습니다. 목록을 새로 읽었습니다.",
    ],
    [
      403,
      "FORBIDDEN",
      "web_session_required",
      "CA는 콘솔에 로그인한 세션에서만 돌릴 수 있습니다.",
    ],
  ];
  for (const [status, code, reason, text] of REFUSED) {
    test(`거절 ${reason}: 그 까닭의 문장을 보이고 창을 닫고 목록을 다시 읽는다`, async () => {
      const { api } = renderAt(
        PAGE,
        routes([{ items: [CURRENT], waiting: false }], () =>
          apiError(status, code, "refused", false, { reason_code: reason }),
        ),
      );
      await rows();
      const before = reads(api.calls);
      const user = await setupUser();
      await user.click(
        within(await section()).getByRole("button", { name: "돌리기" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "CA를 돌릴까요?",
      });
      await user.click(within(dialog).getByRole("button", { name: "돌리기" }));
      expect(await screen.findByText(text)).toBeDefined();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(reads(api.calls)).toBe(before + 1));
    });
  }

  test("읽기가 실패하면 빈 상태가 아니라 실패 알림과 다시 시도가 뜨고, 돌리기 동작은 남지 않는다", async () => {
    renderAt(PAGE, {
      ...routes([{ items: [], waiting: false }]),
      [`GET ${READ}`]: () => apiError(500, "INTERNAL", "failed"),
    });
    const here = within(await section());
    expect(
      await here.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(
      here.queryByText("아직 만들지 않았습니다. 처음 필요할 때 만들어집니다."),
    ).toBeNull();
    for (const name of ["지금 만들기", "돌리기", "지금 바꾸기"]) {
      expect(here.queryByRole("button", { name })).toBeNull();
    }
  });
});
