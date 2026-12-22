import { describe, expect, test } from "bun:test";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  checkHoursOf,
  utcMinuteOf,
  utcTimeText,
} from "./slack-channel-kind-check.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/limits";
const API = "/v1/installation-config";

const entry = (value: number, fallback: number) => ({
  value,
  default: fallback,
  saved: value !== fallback,
  blocked: false,
});
// The rest of the screen needs every key.
const config = (minute: number, hours: number) => ({
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => {
      const value = INSTALLATION_CONFIG[key].default;
      return [key, { value, default: value, saved: false, blocked: false }];
    }),
  ),
  slack_channel_kind_check_utc_minute: entry(minute, 240),
  slack_channel_kind_check_interval_hours: entry(hours, 24),
  session_archive: { available: true, reason: null },
});

function open(locale: "ko" | "en" | "ja" = "ko") {
  return renderAt(
    PAGE,
    {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      [`GET ${API}`]: () => json(200, config(240, 24)),
      [`PATCH ${API}`]: () => json(200, config(630, 6)),
    },
    locale,
  );
}

test("minutes and HH:MM are one value; hours are 1 to a week", () => {
  expect(utcTimeText(0)).toBe("00:00");
  expect(utcTimeText(1439)).toBe("23:59");
  expect(utcMinuteOf("10:30")).toBe(630);
  expect(["24:00", "4:00", "10:60", ""].map(utcMinuteOf)).toEqual([
    null,
    null,
    null,
    null,
  ]);
  expect(["1", "168", "0", "169", "1.5"].map(checkHoursOf)).toEqual([
    1,
    168,
    null,
    null,
    null,
  ]);
});

describe("the Slack channel kind check setting", () => {
  for (const [locale, title] of [
    ["ko", "Slack 채널 종류 맞춤"],
    ["en", "Slack channel kind check"],
    ["ja", "Slack チャンネル種別の確認"],
  ] as const) {
    test(`is titled in ${locale}`, async () => {
      open(locale);
      expect(await screen.findByRole("group", { name: title })).toBeInstanceOf(
        HTMLElement,
      );
    });
  }

  test("an API older than the keys gets no row, and the screen still loads", async () => {
    const {
      slack_channel_kind_check_utc_minute: _minute,
      slack_channel_kind_check_interval_hours: _hours,
      ...older
    } = config(240, 24);
    renderAt(
      PAGE,
      {
        "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
        [`GET ${API}`]: () => json(200, older),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("button", { name: "저장" });
    expect(
      screen.queryByRole("group", { name: "Slack 채널 종류 맞춤" }) === null,
    ).toBe(true);
  });

  test("shows the saved values, refuses a range outside and saves minutes", async () => {
    const { api } = open();
    const area = await screen.findByRole("group", {
      name: "Slack 채널 종류 맞춤",
    });
    const input = (name: string) =>
      within(area).getByRole("textbox", { name }) as HTMLInputElement;
    const time = input("확인 시각 (UTC, HH:MM)");
    const hours = input("확인 주기 (시간)");
    expect([time.value, hours.value]).toEqual(["04:00", "24"]);

    const user = await setupUser();
    // The form's one save button.
    const save = screen.getByRole("button", { name: "저장" });
    await user.clear(time);
    await user.type(time, "24:00");
    await user.clear(hours);
    await user.type(hours, "0");
    await user.click(save);
    expect(area.textContent).toContain(
      "00:00부터 23:59까지 HH:MM으로 적으세요.",
    );
    expect(area.textContent).toContain(
      "1부터 168까지의 정수(시간)를 적으세요.",
    );
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);

    await user.clear(time);
    await user.type(time, "10:30");
    await user.clear(hours);
    await user.type(hours, "6");
    await user.click(save);
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
        slack_channel_kind_check_utc_minute: 630,
        slack_channel_kind_check_interval_hours: 6,
      }),
    );
  });

  test("offers the defaults back only once a value differs, and puts both in", async () => {
    open();
    const area = await screen.findByRole("group", {
      name: "Slack 채널 종류 맞춤",
    });
    const input = (name: string) =>
      within(area).getByRole("textbox", { name }) as HTMLInputElement;
    const useDefault = () =>
      within(area).queryByRole("button", { name: "기본값으로" });
    expect(useDefault()).toBeNull();

    const user = await setupUser();
    await user.clear(input("확인 주기 (시간)"));
    await user.type(input("확인 주기 (시간)"), "6");
    await user.clear(input("확인 시각 (UTC, HH:MM)"));
    await user.type(input("확인 시각 (UTC, HH:MM)"), "10:30");
    await user.click(useDefault() as HTMLElement);
    expect([
      input("확인 시각 (UTC, HH:MM)").value,
      input("확인 주기 (시간)").value,
    ]).toEqual(["04:00", "24"]);
    expect(useDefault()).toBeNull();
  });

  for (const [what, name, text] of [
    ["the interval alone", "확인 주기 (시간)", "6"],
    ["the time alone", "확인 시각 (UTC, HH:MM)", "10:30"],
  ] as const) {
    test(`offers the defaults back when ${what} differs`, async () => {
      open();
      const area = await screen.findByRole("group", {
        name: "Slack 채널 종류 맞춤",
      });
      const field = within(area).getByRole("textbox", { name });
      const user = await setupUser();
      await user.clear(field);
      await user.type(field, text);
      expect(
        within(area).queryByRole("button", { name: "기본값으로" }),
      ).not.toBeNull();
    });
  }
});
