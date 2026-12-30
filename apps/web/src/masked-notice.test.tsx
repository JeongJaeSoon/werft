import { describe, expect, test } from "bun:test";
import {
  type ListMemberApiKeysResponse,
  MASKED_HEADER_NAME,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "./i18n/en.ts";
import { ja } from "./i18n/ja.ts";
import { ko } from "./i18n/ko.ts";
import { apiError, json, me, RECEIPT_ID } from "./test-support/fake-api.ts";
import { appHarness } from "./test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const MATE_ID = crypto.randomUUID();
const KEY_ID = crypto.randomUUID();

const listed: ListMemberApiKeysResponse = {
  member: { display_name: "Mate" },
  items: [
    {
      id: KEY_ID,
      name: "laptop",
      created_at: "2026-10-02T00:00:00.000Z",
      last_used_at: null,
    },
  ],
  next_cursor: null,
};

const masked = (response: Response) => {
  response.headers.set(MASKED_HEADER_NAME, "true");
  return response;
};

/** Revokes a member's key, a save that asks why, and answers with `answer`. */
async function revoke(
  words: typeof ko | typeof en | typeof ja,
  locale: "ko" | "en" | "ja",
  answer: () => Response,
) {
  const user = await setupUser();
  renderAt(
    `/members/${MATE_ID}/keys`,
    {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET /v1/members/${MATE_ID}/api-keys`]: () => json(200, listed),
      [`POST /v1/members/${MATE_ID}/api-keys/${KEY_ID}/revoke`]: answer,
    },
    locale,
  );
  await user.click(
    await screen.findByRole("button", {
      name: words["apiKeys.revokeFor"].replace("{key}", "laptop"),
    }),
  );
  const dialog = await screen.findByRole("alertdialog");
  await user.type(within(dialog).getByRole("textbox"), "leaked");
  await user.click(
    within(dialog).getByRole("button", {
      name: words["members.keys.revokeConfirm"],
    }),
  );
  return user;
}

describe("the notice that a pasted key was masked", () => {
  for (const [locale, words] of [
    ["ko", ko],
    ["en", en],
    ["ja", ja],
  ] as const) {
    test(`${locale}: is shown when the save's answer says so, until dismissed`, async () => {
      const user = await revoke(words, locale, () =>
        masked(json(200, { receipt_id: RECEIPT_ID })),
      );
      const notice = await screen.findByText(words["common.reasonMasked"]);
      const box = notice.closest("[data-slot=toast]") as HTMLElement;
      await user.click(
        within(box).getByRole("button", { name: words["common.dismiss"] }),
      );
      await waitFor(() =>
        expect(
          screen.queryAllByText(words["common.reasonMasked"]),
        ).toHaveLength(0),
      );
    });
  }

  // `taken` is what the screen says once it has read the answer.
  for (const [what, answer, taken] of [
    [
      "a save with nothing masked",
      () => json(200, { receipt_id: RECEIPT_ID }),
      ko["members.keys.revoked"].replace("{key}", "laptop"),
    ],
    [
      "a refused save",
      () => masked(apiError(403, "FORBIDDEN", "no")),
      ko["error.FORBIDDEN"],
    ],
  ] as const) {
    test(`is not shown after ${what}`, async () => {
      await revoke(ko, "ko", answer);
      expect(await screen.findByText(taken)).toBeDefined();
      // A toast's words follow its region, so one raised now is not read yet.
      await Bun.sleep(150);
      expect(screen.queryByText(ko["common.reasonMasked"])).toBeNull();
    });
  }
});
