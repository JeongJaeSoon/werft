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
import { type Translate, useI18n } from "../i18n/i18n.tsx";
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

/** What each reason says of the check: that it failed, could not tell, or has no result that counts. */
export const GATE_REASONS: Record<
  DockerGate["reason_codes"][number],
  Exclude<State, "passed">
> = {
  host_devices_visible: "failed",
  no_virtio_devices: "failed",
  same_kernel_as_node: "failed",
  not_a_vm_runtime: "failed",
  network_reached: "failed",
  admission_missing: "failed",
  source_spoofed: "failed",
  peer_impersonated: "failed",
  no_kata_node: "unproven",
  target_unknown: "unproven",
  probe_unreadable: "unproven",
  ipv6_unproven: "unproven",
  settings_changed: "not_checked",
  not_checked: "not_checked",
  check_expired: "not_checked",
};

function gateState({ state, reason_codes }: DockerGate): State {
  if (state === "open") return "passed";
  const states = reason_codes.map((reason) => GATE_REASONS[reason]);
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
} as const;

const namesOf = (t: Translate, reached: readonly string[]) =>
  reached
    .map((name) =>
      Object.hasOwn(PLACES, name)
        ? t(PLACES[name as keyof typeof PLACES])
        : name,
    )
    .join(", ");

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
        {t(`isolationChecks.worker.${check.state}`, {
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
              {t(`isolationChecks.gate.${reason}`, {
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
      title={title}
      badge={
        warns ? (
          <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
        ) : null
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
      actions={
        <StatusText status={DOT[state]}>
          {t(`isolationChecks.state.${state}`)}
        </StatusText>
      }
    />
  );
}
