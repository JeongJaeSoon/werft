import { describe, expect, test } from "bun:test";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, WORKSPACE_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace";
const RENAME = `PATCH /v1/workspaces/${WORKSPACE_ID}`;

const named = (name: string): AuthMeResponse => {
  const body = me(undefined, "admin");
  return {
    ...body,
    workspace: body.workspace && { ...body.workspace, name },
  };
};
const openRename = async () => {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", { name: "워크스페이스 이름 변경" }),
  );
  const form = within(await screen.findByRole("dialog"));
  const field = form.getByRole("textbox", { name: "워크스페이스 이름" });
  return { user, form, field: field as HTMLInputElement };
};

describe("워크스페이스 이름 변경", () => {
  test("읽은 이름과 함께 보내고, 새 이름이 바로 보이며 초점은 단추로 돌아간다", async () => {
    let name = "Acme";
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, named(name)),
      [RENAME]: () => {
        name = "Hanbit Lab";
        return json(200, { name, receipt_id: crypto.randomUUID() });
      },
    });
    const { user, form, field } = await openRename();
    expect(field.value).toBe("Acme");
    expect(field.maxLength).toBe(120);
    await user.clear(field);
    await user.type(field, "Hanbit Lab");
    await user.click(form.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      name: "Hanbit Lab",
      expected_name: "Acme",
    });
    const basics = within(screen.getByRole("region", { name: "기본 정보" }));
    basics.getByText("Hanbit Lab");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "워크스페이스 이름 변경",
    );
  });

  test("다른 사람이 먼저 바꿨으면 지금 이름을 말하고, 다시 저장해야 덮어쓴다", async () => {
    let name = "Acme";
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, named(name)),
      [RENAME]: async (request) => {
        const { expected_name } = await request.json();
        if (expected_name === "Acme") {
          name = "Theirs";
          return apiError(412, "VERSION_MISMATCH", "renamed since");
        }
        name = "Mine";
        return json(200, { name, receipt_id: crypto.randomUUID() });
      },
    });
    const { user, form, field } = await openRename();
    await user.clear(field);
    await user.type(field, "Mine");
    await user.click(form.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "지금 이름은 Theirs입니다.",
      ),
    );
    expect(field.value).toBe("Mine");
    expect(api.calls.filter((call) => call.method === "PATCH").length).toBe(1);

    await user.click(form.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([
      { name: "Mine", expected_name: "Acme" },
      { name: "Mine", expected_name: "Theirs" },
    ]);
  });

  test("거절되면 적은 글이 남고 까닭을 말한다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, named("Acme")),
      [RENAME]: () => apiError(400, "BAD_REQUEST", "invalid"),
    });
    const { user, form, field } = await openRename();
    await user.clear(field);
    await user.type(field, "Bad");
    await user.click(form.getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "저장하지 않았습니다.",
    );
    expect(field.value).toBe("Bad");
  });
});
