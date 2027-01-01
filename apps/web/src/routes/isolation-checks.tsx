import type { InstallationConfig } from "@werft-ai/contracts";
import {
  Badge,
  formatTimestamp,
  SettingRow,
  SettingsSection,
  StatusText,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { DockerGuide } from "../components/docker-guide.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";

type Results = Pick<
  InstallationConfig,
  "docker_gate" | "worker_isolation_check"
>;
type WorkerCheck = NonNullable<Results["worker_isolation_check"]>;
type DockerGate = NonNullable<Results["docker_gate"]>;
type State = WorkerCheck["state"];

const DOT = {
  passed: "done",
  failed: "failed",
  unproven: "wait",
  not_checked: "idle",
} as const satisfies Record<State, string>;

const STATE_WORDS = {
  passed: "isolationChecks.state.passed",
  failed: "isolationChecks.state.failed",
  unproven: "isolationChecks.state.unproven",
  not_checked: "isolationChecks.state.not_checked",
} as const satisfies Record<State, MessageKey>;

const WORKER_WORDS = {
  passed: "isolationChecks.worker.passed",
  failed: "isolationChecks.worker.failed",
  unproven: "isolationChecks.worker.unproven",
  not_checked: "isolationChecks.worker.not_checked",
} as const satisfies Record<State, MessageKey>;

/** What each reason says of the check: that it failed, could not tell, or has no result that counts; and its words. */
export const GATE_REASONS = {
  host_devices_visible: ["failed", "isolationChecks.gate.host_devices_visible"],
  no_virtio_devices: ["failed", "isolationChecks.gate.no_virtio_devices"],
  same_kernel_as_node: ["failed", "isolationChecks.gate.same_kernel_as_node"],
  not_a_vm_runtime: ["failed", "isolationChecks.gate.not_a_vm_runtime"],
  network_reached: ["failed", "isolationChecks.gate.network_reached"],
  admission_missing: ["failed", "isolationChecks.gate.admission_missing"],
  source_spoofed: ["failed", "isolationChecks.gate.source_spoofed"],
  peer_impersonated: ["failed", "isolationChecks.gate.peer_impersonated"],
  no_kata_node: ["unproven", "isolationChecks.gate.no_kata_node"],
  target_unknown: ["unproven", "isolationChecks.gate.target_unknown"],
  probe_unreadable: ["unproven", "isolationChecks.gate.probe_unreadable"],
  ipv6_unproven: ["unproven", "isolationChecks.gate.ipv6_unproven"],
  settings_changed: ["not_checked", "isolationChecks.gate.settings_changed"],
  not_checked: ["not_checked", "isolationChecks.gate.not_checked"],
  check_expired: ["not_checked", "isolationChecks.gate.check_expired"],
} as const satisfies Record<
  DockerGate["reason_codes"][number],
  readonly [Exclude<State, "passed">, MessageKey]
>;

function gateState({ state, reason_codes }: DockerGate): State {
  if (state === "open") return "passed";
  // One a newer API gives counts as nothing here, so never as a pass.
  const states = reason_codes.map((reason) => GATE_REASONS[reason]?.[0]);
  return states.includes("failed")
    ? "failed"
    : states.includes("not_checked")
      ? "not_checked"
      : "unproven";
}

const PLACES = {
  api: "isolationChecks.place.api",
  authorizer: "isolationChecks.place.authorizer",
  internal: "isolationChecks.place.internal",
  dns: "isolationChecks.place.dns",
  metadata: "isolationChecks.place.metadata",
  database: "isolationChecks.place.database",
  node: "isolationChecks.place.node",
  "node-ipv6": "isolationChecks.place.nodeLinkLocal",
  "worker-pod": "isolationChecks.place.workerPod",
  internet: "isolationChecks.place.internet",
} as const;

/** One place may be reached several ways, as `dns/udp` and `dns/tcp`. */
const namesOf = (t: Translate, reached: readonly string[]) =>
  [
    ...new Set(
      reached.map((name) => {
        const place = name.split(/[:/]/)[0] ?? name;
        return Object.hasOwn(PLACES, place)
          ? t(PLACES[place as keyof typeof PLACES])
          : name;
      }),
    ),
  ].join(", ");

/** The installation runs a check: one from Compose, or an older API, has none. */
export const hasIsolationChecks = (config: Results) =>
  Boolean(config.worker_isolation_check || config.docker_gate);

/** What the installation's isolation checks last found; read only. */
export function IsolationChecks({ config }: { readonly config: Results }) {
  const { t } = useI18n();
  const { worker_isolation_check: worker, docker_gate: gate } = config;
  if (!hasIsolationChecks(config)) return null;
  return (
    <SettingsSection
      {...sectionTarget("isolation-checks")}
      title={t("isolationChecks.title")}
      description={t("isolationChecks.description")}
      rows={
        <>
          {worker ? <WorkerRow check={worker} /> : null}
          {gate ? <DockerRow gate={gate} /> : null}
        </>
      }
    />
  );
}

function WorkerRow({ check }: { readonly check: WorkerCheck }) {
  const { t, locale } = useI18n();
  const guide = (anchor: string) => (
    <TextLink
      underline="always"
      href={`${docsSiteUrl(locale)}run-server/self-hosting/kubernetes/#${anchor}`}
      target="_blank"
      newTabLabel={t("shell.docsNewTab")}
    >
      {t("isolationChecks.guide")}
    </TextLink>
  );
  return (
    <CheckRow
      title={t("isolationChecks.worker.title")}
      state={check.state}
      checkedAt={check.checked_at}
      warns={check.node_ports.length > 0}
    >
      <Line>
        {t(WORKER_WORDS[check.state], {
          names: namesOf(t, check.reached),
        })}{" "}
        {check.state === "passed" ? null : guide("isolation-verdict")}
      </Line>
      {check.node_ports.length > 0 ? (
        <Line>
          {t("isolationChecks.worker.nodePorts", {
            ports: check.node_ports.join(", "),
          })}{" "}
          {guide("node-ports")}
        </Line>
      ) : null}
    </CheckRow>
  );
}

function DockerRow({ gate }: { readonly gate: DockerGate }) {
  const { t } = useI18n();
  return (
    <CheckRow
      title={t("isolationChecks.docker.title")}
      state={gateState(gate)}
      checkedAt={gate.checked_at}
    >
      {gate.state === "open" ? (
        <Line>{t("isolationChecks.docker.passed")}</Line>
      ) : (
        gate.reason_codes
          // One a newer API gives has no words here.
          .filter((reason) => Object.hasOwn(GATE_REASONS, reason))
          .map((reason) => (
            <Line key={reason}>
              {t(GATE_REASONS[reason][1], {
                names: namesOf(t, gate.reached),
              })}
            </Line>
          ))
      )}
      <Line>{t("isolationChecks.docker.notYet")}</Line>
      <Line>
        {t("isolationChecks.docker.credentials")} <DockerGuide />
      </Line>
    </CheckRow>
  );
}

const Line = ({ children }: { readonly children: ReactNode }) => (
  <Text as="span" variant="sub">
    {children}
  </Text>
);

function CheckRow({
  title,
  state,
  checkedAt,
  warns = false,
  children,
}: {
  readonly title: string;
  readonly state: State;
  readonly checkedAt: string | null;
  readonly warns?: boolean;
  readonly children: ReactNode;
}) {
  const { t, locale } = useI18n();
  return (
    <SettingRow
      className="gap-x-0"
      title={title}
      // The state ends the title's own line, so the text below has the card's
      // whole width.
      badge={
        <>
          {warns ? (
            <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
          ) : null}
          <StatusText status={DOT[state]} className="ml-auto">
            {t(
              // One that no longer counts says when it ran; no check says none.
              state === "not_checked" && checkedAt !== null
                ? "isolationChecks.state.recheck"
                : STATE_WORDS[state],
            )}
          </StatusText>
        </>
      }
      meta={
        <>
          {children}
          {checkedAt === null ? null : (
            <Line>
              {t("isolationChecks.checkedAt", {
                time: formatTimestamp(checkedAt, locale),
              })}
            </Line>
          )}
        </>
      }
    />
  );
}
