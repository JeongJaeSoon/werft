import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page, Request, Route } from "playwright-core";
import fixtures from "../../apps/web/src/demo/fixtures.json" with {
  type: "json",
};
import { commonEn } from "../../apps/web/src/i18n/common.ts";
import { errorsEn } from "../../apps/web/src/i18n/errors.ts";
import { membersEn } from "../../apps/web/src/i18n/members.ts";
import { ERROR_GUIDANCE_BY_LOCALE } from "../../packages/react/src/components/feedback/error-guidance.ts";
import axeBaseline from "./axe-baseline.json" with { type: "json" };
import {
  apiError,
  type Console,
  closePage,
  openPage,
  startConsole,
} from "./harness.ts";

/**
 * What the console does when the API answers other than the fixtures do, in
 * a real browser: the later of two tabs is told someone changed it first, a
 * 401 sends the reader to sign in, a 500 and a dropped connection say so and
 * a retry recovers, and a confirm pressed twice sends one request. Messages
 * are the i18n tables' own entries, in English.
 */

const GUIDANCE = ERROR_GUIDANCE_BY_LOCALE.en;
const TIMEOUT = 60_000;
let site: Console;

beforeAll(async () => {
  site = await startConsole();
});
afterAll(async () => {
  await site?.close();
});

/** A test whose pages are closed, their traces kept, however it ends. */
function scene(
  name: string,
  body: (open: () => Promise<Page>) => Promise<void>,
) {
  test(
    name,
    async () => {
      const pages: Page[] = [];
      try {
        await body(async () => {
          const page = await openPage(site);
          pages.push(page);
          return page;
        });
      } finally {
        for (const [index, page] of pages.entries()) {
          await closePage(page, `${name}-${index}`);
        }
      }
    },
    TIMEOUT,
  );
}

type Member = { user_id: string; display_name: string; role: string };
const members = (
  fixtures.responses["/v1/members"] as { json: { items: Member[] } }
).json.items;
/** A member the fixtures let the viewer make an admin. */
const found = members.find((member) => member.display_name === "김도현");
if (!found) throw new Error("the fixtures lost 김도현");
const doHyun = found;
const MEMBER_PATH = `/v1/members/${doHyun.user_id}`;
const madeAdmin = membersEn["members.roleChanged"]
  .replace("{name}", doHyun.display_name)
  .replace("{role}", commonEn["role.admin"]);

const changed = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...doHyun, role: "admin" }),
  });

/** Opens /members, picks admin for 김도현 and returns the confirm button. */
async function roleConfirm(page: Page) {
  await page.goto(`${site.url}/members`);
  await page
    .getByRole("button", {
      name: membersEn["members.menuFor"].replace("{name}", doHyun.display_name),
    })
    .click();
  await page
    .getByRole("menuitem", { name: membersEn["members.edit.title"] })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: commonEn["role.admin"] }).click();
  return dialog.getByRole("button", {
    name: membersEn["members.roleChangeConfirm"],
  });
}

scene(
  "two tabs change one member: the later one is told someone changed it first",
  async (open) => {
    let answered = 0;
    const answer = (route: Route) => {
      answered += 1;
      return answered === 1
        ? changed(route)
        : apiError(route, 409, "REVISION_CONFLICT");
    };
    const first = await open();
    const second = await open();
    await first.route(`**${MEMBER_PATH}`, answer);
    await second.route(`**${MEMBER_PATH}`, answer);
    const firstConfirm = await roleConfirm(first);
    const secondConfirm = await roleConfirm(second);
    await firstConfirm.click();
    await first.getByText(madeAdmin).waitFor();
    await secondConfirm.click();
    await second.getByText(GUIDANCE.REVISION_CONFLICT).waitFor();
    expect(answered).toBe(2);
  },
);

scene("a 401 sends the reader to sign in", async (open) => {
  const page = await open();
  await page.route("**/v1/auth/me", (route) =>
    apiError(route, 401, "UNAUTHORIZED"),
  );
  await page.goto(`${site.url}/members`);
  await page.waitForURL((url) => url.pathname === "/login");
});

scene("a 500 says what failed and its retry reads again", async (open) => {
  const page = await open();
  let failing = true;
  await page.route("**/v1/members", (route) =>
    failing ? apiError(route, 500, "INTERNAL_ERROR") : route.fallback(),
  );
  await page.goto(`${site.url}/members`);
  await page.getByText(GUIDANCE.INTERNAL_ERROR).waitFor();
  failing = false;
  await page.getByRole("button", { name: commonEn["common.retry"] }).click();
  await page.getByText(doHyun.display_name).first().waitFor();
});

scene(
  "a dropped connection offers a retry, and the retry succeeds",
  async (open) => {
    const page = await open();
    // Dropped until the screen offers its retry: the client may try a read
    // again on its own first.
    let dropping = true;
    await page.route("**/v1/members", (route) =>
      dropping ? route.abort("connectionreset") : route.fallback(),
    );
    await page.goto(`${site.url}/members`);
    await page.getByText(errorsEn["error.NETWORK_ERROR"]).waitFor();
    dropping = false;
    await page.getByRole("button", { name: commonEn["common.retry"] }).click();
    await page.getByText(doHyun.display_name).first().waitFor();
  },
);

scene("a confirm pressed twice sends one request", async (open) => {
  const page = await open();
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === MEMBER_PATH
    )
      sent.push(request);
  });
  await page.route(`**${MEMBER_PATH}`, async (route) => {
    // Slow enough that the second press lands while the first is out.
    await Bun.sleep(500);
    await changed(route);
  });
  const confirm = await roleConfirm(page);
  await confirm.dblclick();
  await page.getByText(madeAdmin).waitFor();
  expect(sent).toHaveLength(1);
});

const AXE_SCRIPT = Bun.resolveSync("axe-core/axe.min.js", import.meta.dir);
const AXE_SCREENS = [
  "/",
  "/sessions",
  "/agents",
  "/members",
  "/teams",
  "/inbox",
  "/settings",
];

type AxeViolation = { id: string; impact: string; targets: string[] };

scene(
  "the main screens break no WCAG A or AA rule axe checks beyond the baseline",
  async (open) => {
    const page = await open();
    const found: Record<string, AxeViolation[]> = {};
    for (const path of AXE_SCREENS) {
      await page.goto(`${site.url}${path}`);
      await page.getByRole("main").waitFor();
      // The console polls, so the network never goes idle; wait for the
      // screen to stop saying it is loading instead.
      await page.waitForFunction(
        () => !document.querySelector('[aria-busy="true"]'),
      );
      await page.waitForTimeout(300);
      await page.addScriptTag({ path: AXE_SCRIPT });
      const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as {
          axe: {
            run: (
              context: Document,
              options: object,
            ) => Promise<{
              violations: {
                id: string;
                impact: string;
                nodes: { target: string[] }[];
              }[];
            }>;
          };
        };
        const result = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
        });
        return result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          targets: violation.nodes.map((node) => node.target.join(" ")),
        }));
      });
      console.log(
        `axe ${path}: ${violations.length} violations ${JSON.stringify(violations)}`,
      );
      if (violations.length > 0) found[path] = violations;
    }
    // Rule ids per screen, not targets: Radix ids change between builds. A
    // baseline entry that no longer fires fails too, so the file only shrinks.
    const ids = Object.fromEntries(
      Object.entries(found).map(([path, violations]) => [
        path,
        violations.map((violation) => violation.id).sort(),
      ]),
    );
    expect(ids).toEqual(axeBaseline);
  },
);
