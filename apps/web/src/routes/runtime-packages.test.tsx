import { describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/runtime/packages";
const LIST = "GET /v1/workspace/image-packages";

const digest = () =>
  createHash("sha256").update(crypto.randomUUID()).digest("hex");

const NEWER = {
  digest: digest(),
  reported_at: "2026-12-15T09:00:00.000Z",
  packages: {
    python: { reportlab: "4.4.4", pypdf: "6.1.3" },
    system: { "poppler-utils": "25.03.0-5" },
    commands: ["pdftotext", "git"],
  },
};
const OLDER = {
  digest: digest(),
  reported_at: "2026-12-01T09:00:00.000Z",
  packages: {
    python: {},
    system: { git: "1:2.47.3-0+deb13u1" },
    commands: ["git"],
  },
};

const tableNamed = (name: string) => screen.findByRole("region", { name });
const namesIn = (region: HTMLElement) =>
  within(region)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent);

describe("Settings > Runtime > Packages", () => {
  test("shows the latest image's packages by kind, names sorted, and the sidebar names the page for an admin", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => json(200, { items: [NEWER, OLDER] }),
    });
    const python = await tableNamed("Python 패키지");
    expect(namesIn(python)).toEqual(["pypdf6.1.3", "reportlab4.4.4"]);
    expect(namesIn(await tableNamed("시스템 패키지"))).toEqual([
      "poppler-utils25.03.0-5",
    ]);
    expect(namesIn(await tableNamed("명령"))).toEqual(["git", "pdftotext"]);
    const image = screen.getByRole("combobox", { name: "이미지" });
    expect((image as HTMLSelectElement).value).toBe(NEWER.digest);
    expect(
      within(image)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(
        new RegExp(`^${NEWER.digest.slice(0, 12)} · .+ · 가장 최근$`),
      ),
      expect.stringMatching(new RegExp(`^${OLDER.digest.slice(0, 12)} · `)),
    ]);
    expect(screen.getByText(`목록 digest ${NEWER.digest}`)).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "주요 메뉴" });
    // No row of its own: the list opens from the session rules, whose row
    // stays lit.
    expect(
      within(nav)
        .getByRole("link", { name: "세션 규칙" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  test("choosing an older image shows its list", async () => {
    const user = await setupUser();
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => json(200, { items: [NEWER, OLDER] }),
    });
    const image = await screen.findByRole("combobox", { name: "이미지" });
    await user.selectOptions(image, OLDER.digest);
    expect(namesIn(await tableNamed("시스템 패키지"))).toEqual([
      "git1:2.47.3-0+deb13u1",
    ]);
    expect(screen.getByText("이 이미지에는 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Python 패키지" })).toBeNull();
  });

  test("a search keeps the names that contain it in every kind", async () => {
    const user = await setupUser();
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => json(200, { items: [NEWER] }),
    });
    const search = await screen.findByRole("searchbox", {
      name: "이름으로 찾기",
    });
    await user.type(search, "PDF");
    expect(namesIn(await tableNamed("Python 패키지"))).toEqual(["pypdf6.1.3"]);
    expect(namesIn(await tableNamed("명령"))).toEqual(["pdftotext"]);
    expect(screen.queryByRole("region", { name: "시스템 패키지" })).toBeNull();
    expect(screen.getByText("찾는 이름이 없습니다.")).toBeTruthy();
  });

  test("before any worker reported a list, says so", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => json(200, { items: [] }),
    });
    expect(await screen.findByText("아직 보고된 목록이 없습니다")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "이미지" })).toBeNull();
  });

  test("a member reads the page at its address, with no sidebar entry", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [LIST]: () => json(200, { items: [NEWER] }),
    });
    expect(namesIn(await tableNamed("명령"))).toEqual(["git", "pdftotext"]);
    expect(screen.queryByRole("link", { name: "패키지" })).toBeNull();
  });

  test("a command named twice is drawn twice, with no duplicate-key warning", async () => {
    const warn = spyOn(console, "error").mockImplementation(() => {});
    try {
      renderAt(PAGE, {
        "GET /v1/auth/me": () => json(200, me()),
        [LIST]: () =>
          json(200, {
            items: [
              {
                ...OLDER,
                packages: { ...OLDER.packages, commands: ["git", "git"] },
              },
            ],
          }),
      });
      expect(namesIn(await tableNamed("명령"))).toEqual(["git", "git"]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a refused read shows the failure", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => apiError(403, "FORBIDDEN", "no", false),
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });
});
