import { describe, expect, test } from "bun:test";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type InstallationConfig,
  ISOLATION_CHECK_FAILED_REASON_VALUES,
  ISOLATION_CHECK_UNPROVEN_REASON_VALUES,
} from "@werft-ai/contracts";
import { formatTimestamp } from "@werft-ai/ui";
import { rowDetails, setupUser } from "@werft-ai/ui/test-support/dom";
import * as words from "../i18n/isolation-checks.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { GATE_REASONS } from "./isolation-checks.tsx";

const { renderAt, screen, within } = await appHarness();

const AT = "2026-12-24T03:20:00.000Z";
type Worker = NonNullable<InstallationConfig["worker_isolation_check"]>;
type Gate = NonNullable<InstallationConfig["docker_gate"]>;

const worker = (over: Partial<Worker> = {}): Worker => ({
  state: "passed",
  checked_at: AT,
  reached: [],
  node_ports: [],
  ...over,
});
const gate = (over: Partial<Gate> = {}): Gate => ({
  state: "closed",
  checked_at: AT,
  reason_codes: ["probe_unreadable"],
  reached: [],
  ...over,
});

function open(
  results: Pick<InstallationConfig, "docker_gate" | "worker_isolation_check">,
  locale: "ko" | "en" | "ja" = "ko",
  ...rest: ["warn"?]
) {
  const config = {
    ...Object.fromEntries(
      INSTALLATION_CONFIG_KEYS.map((key) => {
        const value = INSTALLATION_CONFIG[key].default;
        return [key, { value, default: value, saved: false, blocked: false }];
      }),
    ),
    session_archive: { available: true, reason: null },
    ...results,
  };
  renderAt(
    "/settings/workspace/limits",
    {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      "GET /v1/installation-config": () => json(200, config),
    },
    locale,
    ...rest,
  );
}

const rows = async (locale: "ko" | "en" | "ja" = "ko") => {
  await screen.findByRole("heading", {
    name: words[locale]["isolationChecks.title"],
  });
  return [
    ...(document
      .getElementById("isolation-checks")
      ?.querySelectorAll<HTMLElement>("[data-slot=setting-row]") ?? []),
  ];
};
const moreOf = async (row: HTMLElement | undefined) =>
  rowDetails(await setupUser(), row as HTMLElement);
const stateOf = (row: HTMLElement | undefined) =>
  row?.querySelector("[data-slot=status-text]")?.textContent;

describe("the isolation checks", () => {
  test("an installation that runs none has no section", async () => {
    open({});
    const nav = await screen.findByRole("navigation", {
      name: "목차",
    });
    expect(
      within(nav).queryAllByRole("link", { name: "격리 확인" }).length,
    ).toBe(0);
    expect(document.getElementById("isolation-checks") === null).toBe(true);
  });

  test("the Docker row is there only where Docker is on", async () => {
    open({ worker_isolation_check: worker() });
    const all = await rows();
    expect(all.length).toBe(1);
    expect(all[0]?.textContent).toContain("세션의 네트워크");
  });

  for (const locale of ["ko", "en", "ja"] as const) {
    const said = words[locale];
    test(`a pass tells its time and warns of the node's ports in ${locale}`, async () => {
      open(
        { worker_isolation_check: worker({ node_ports: [10250, 22] }) },
        locale,
      );
      const [row] = await rows(locale);
      expect(stateOf(row)).toBe(said["isolationChecks.state.passed"]);
      expect(row?.textContent).toContain(said["isolationChecks.warning"]);
      const more = await moreOf(row);
      expect(more.textContent).toContain(
        said["isolationChecks.worker.nodePorts"].replace(
          "{ports}",
          "10250, 22",
        ),
      );
      expect(more.textContent).toContain(formatTimestamp(AT, locale));
      expect(more.querySelector("a")?.getAttribute("href")).toEndWith(
        `/${locale}/run-server/self-hosting/kubernetes/#node-ports`,
      );
    });

    test(`a failure names what was reached and what to do in ${locale}`, async () => {
      open(
        {
          worker_isolation_check: worker({
            state: "failed",
            reached: ["dns", "metadata"],
          }),
        },
        locale,
      );
      const [row] = await rows(locale);
      expect(stateOf(row)).toBe(said["isolationChecks.state.failed"]);
      expect(row?.textContent).toContain(
        said["isolationChecks.worker.failed"].replace(
          "{names}",
          `${said["isolationChecks.place.dns"]}, ${said["isolationChecks.place.metadata"]}`,
        ),
      );
    });
  }

  test("a pass with no warning shows none", async () => {
    open({ worker_isolation_check: worker() });
    expect((await rows())[0]?.textContent).not.toContain("경고");
  });

  test("no result, and one from another version, never read as a pass", async () => {
    open({
      worker_isolation_check: worker({ state: "not_checked" }),
      docker_gate: gate({ reason_codes: ["not_checked"], checked_at: null }),
    });
    const [first, second] = await rows();
    expect([first, second].map(stateOf)).toEqual([
      "다시 확인 필요",
      "확인하지 않음",
    ]);
    // The other version's check still says when it ran.
    expect((await moreOf(first)).textContent).toContain(
      formatTimestamp(AT, "ko"),
    );
    await (await setupUser()).keyboard("{Escape}");
    expect((await moreOf(second)).textContent).not.toContain("마지막 확인:");
  });

  for (const [reason_codes, state] of [
    [["check_expired"], "다시 확인 필요"],
    [["settings_changed"], "다시 확인 필요"],
    [["probe_unreadable", "ipv6_unproven"], "확인하지 못함"],
    [["network_reached", "probe_unreadable"], "통과하지 못함"],
  ] as const) {
    test(`a gate closed for ${reason_codes.join(" and ")} reads as ${state}, with every reason`, async () => {
      open({
        docker_gate: gate({
          reason_codes: [...reason_codes],
          reached: ["api"],
        }),
      });
      const [row] = await rows();
      expect(stateOf(row)).toBe(state);
      for (const reason of reason_codes)
        expect(row?.textContent).toContain(
          words.ko[`isolationChecks.gate.${reason}`].replace(
            "{names}",
            "API 서버",
          ),
        );
    });
  }

  for (const locale of ["ko", "en", "ja"] as const) {
    test(`a place reached several ways is named once, in words, in ${locale}`, async () => {
      open(
        {
          docker_gate: gate({
            reason_codes: ["network_reached"],
            reached: [
              "database",
              "dns/tcp",
              "dns/udp",
              "internet/icmp",
              "metadata/put",
              "node-ipv6:22",
              "node:10250",
              "node:22",
              "worker-pod",
            ],
          }),
        },
        locale,
      );
      const [row] = await rows(locale);
      const said = words[locale];
      expect(row?.textContent).toContain(
        said["isolationChecks.gate.network_reached"].replace(
          "{names}",
          (
            [
              "database",
              "dns",
              "internet",
              "metadata",
              "nodeLinkLocal",
              "node",
              "workerPod",
            ] as const
          )
            .map((place) => said[`isolationChecks.place.${place}`])
            .join(", "),
        ),
      );
    });

    test(`the Docker row, passed or not, says no session starts with Docker yet and what its tools could read in ${locale}`, async () => {
      open({ docker_gate: gate({ state: "open", reason_codes: [] }) }, locale);
      const [row] = await rows(locale);
      const said = words[locale];
      expect(stateOf(row)).toBe(said["isolationChecks.state.passed"]);
      expect(row?.textContent).toContain(said["isolationChecks.docker.notYet"]);
      expect((await moreOf(row)).textContent).toContain(
        said["isolationChecks.docker.credentials"],
      );
    });
  }

  test("a reason this console does not know leaves the gate short of a pass, and is not shown", async () => {
    const later = "node ip-10-0-1-23.compute.internal (10.0.1.23) said no";
    open(
      {
        docker_gate: gate({
          reason_codes: [later] as unknown as Gate["reason_codes"],
        }),
      },
      "ko",
      "warn",
    );
    const [row] = await rows();
    expect(stateOf(row)).toBe("확인하지 못함");
    expect(document.body.textContent).not.toContain("10-0-1-23");
    expect(document.body.textContent).not.toContain("10.0.1.23");
  });

  test("each reason counts as the contract counts it", () => {
    const of = (kind: string) =>
      Object.entries(GATE_REASONS)
        .filter(([, [state]]) => state === kind)
        .map(([reason]) => reason)
        .sort();
    expect(of("failed")).toEqual(
      [...ISOLATION_CHECK_FAILED_REASON_VALUES].sort(),
    );
    expect(
      [...of("unproven"), ...of("not_checked")]
        .filter((reason) => !["not_checked", "check_expired"].includes(reason))
        .sort(),
    ).toEqual([...ISOLATION_CHECK_UNPROVEN_REASON_VALUES].sort());
  });
});
