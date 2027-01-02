import { afterEach, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  GITHUB_SETTINGS,
  githubSettings,
  json,
  me,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
afterEach(cleanup);

const PATH = "/settings/workspace/integrations/github";
const LIST = "GET /v1/installation/settings/repositories";
const TITLE = "자기 App을 쓰는 저장소";

const listed = (state: "active" | "needs_value") => ({
  items: [
    {
      id: "platform-app",
      url: "https://github.example.com/acme/platform-app.git",
      app_id: 4242,
      installation_id: 77,
      state,
      credential: {
        source: "stored",
        last4: state === "active" ? "----" : null,
      },
      created_at: "2026-11-04T03:00:00.000Z",
    },
  ],
});

const routes = (extra: Record<string, () => Response>, who = me()) => ({
  "GET /v1/auth/me": () => json(200, who),
  [`GET ${GITHUB_SETTINGS}`]: () =>
    json(200, { ...githubSettings(), connections: [] }),
  [`GET /v1/workspaces/${WORKSPACE_ID}/github-apps`]: () =>
    json(200, { github_apps: [] }),
  ...extra,
});

const section = async () =>
  (await screen.findByRole("heading", { name: TITLE })).closest(
    "section",
  ) as HTMLElement;

test("App을 연결하지 않은 워크스페이스에서도 저장소의 키를 바꾸고, 넣은 값은 화면에 남지 않는다", async () => {
  const pem = `-----BEGIN ${crypto.randomUUID()}-----`;
  const { api } = renderAt(
    PATH,
    routes({
      [LIST]: () => json(200, listed("active")),
      "POST /v1/installation/settings/repositories/platform-app/credential":
        () =>
          json(200, { id: "platform-app", receipt_id: crypto.randomUUID() }),
    }),
  );
  const user = await setupUser();
  const area = within(await section());
  area.getByText(
    "github.example.com/acme/platform-app · App ID 4242 · 설치 ID 77 · 개인 키 저장됨",
  );
  const name = "platform-app 개인 키 바꾸기";
  await user.click(area.getByRole("button", { name }));
  const dialog = await screen.findByRole("dialog", { name });
  await user.upload(
    within(dialog).getByLabelText<HTMLInputElement>(/개인 키 파일/),
    new File([pem], "app.pem"),
  );
  await user.click(within(dialog).getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
  expect(
    api.calls.find(({ path }) => path.endsWith("/credential"))?.body,
  ).toEqual({ value: pem });
  expect(document.body.textContent?.includes(pem)).toBe(false);
});

test("키가 아직 없는 저장소에는 키를 넣게 하고, 목록을 읽지 못하면 다시 시도를 준다", async () => {
  renderAt(PATH, routes({ [LIST]: () => json(200, listed("needs_value")) }));
  const waiting = within(await section());
  waiting.getByRole("button", { name: "platform-app 개인 키 넣기" });
  waiting.getByText(
    "github.example.com/acme/platform-app · App ID 4242 · 설치 ID 77",
  );
  cleanup();
  renderAt(
    PATH,
    routes({ [LIST]: () => apiError(503, "BACKEND_UNAVAILABLE", "down") }),
  );
  await screen.findByRole("button", { name: "다시 시도" });
});

test.each([
  ["그런 저장소가 없으면", () => json(200, { items: [] }), true],
  ["이 목록이 없던 서버면", () => apiError(404, "NOT_FOUND", "no"), true],
  ["권한이 없으면", () => json(200, listed("active")), false],
] as const)("%s 묶음이 나오지 않는다", async (_, answer, permitted) => {
  const who = me();
  const { api } = renderAt(
    PATH,
    routes(
      { [LIST]: answer },
      permitted
        ? who
        : {
            ...who,
            permissions: who.permissions.filter(
              (one) => one !== "installation.settings.manage",
            ),
          },
    ),
  );
  await screen.findByRole("button", { name: "이미 있는 App 연결" });
  const asked = () =>
    api.calls.some(({ path }) => path.endsWith("/settings/repositories"));
  if (permitted) await waitFor(() => expect(asked()).toBe(true));
  expect(asked()).toBe(permitted);
  expect(screen.queryByRole("heading", { name: TITLE }) === null).toBe(true);
});
