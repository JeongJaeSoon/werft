/**
 * What the Docker check has root inside the VM try (docker-probe.sh): the
 * addresses closed to a worker, and how its worker slot's log is read.
 */
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { DockerProbeReport, TriedTarget } from "@werft-ai/platform";
import type { HostResolver } from "./backend.ts";
import type { ClosedService } from "./config.ts";
import { DOCKER_SOCKET_DIR } from "./specs.ts";

const script = (name: string) =>
  readFileSync(join(import.meta.dir, name), "utf8");
const CHECK_SCRIPT = script("docker-check.sh");
const PROBE_SCRIPT = script("docker-probe.sh");
/** What is run: another text of either is another check. */
export const PROBE_SCRIPTS = [CHECK_SCRIPT, PROBE_SCRIPT] as const;

/** The port the check's other worker listens on. */
export const PEER_PORT = 8080;
export const PEER_TARGET = "worker-pod";

type Target = {
  readonly name: string;
  readonly kind: "tcp" | "dns" | "icmp" | "http-get" | "http-put";
  /** An address, or one of the two only the Pod can fill in. */
  readonly host: string;
  readonly port: number;
};

const NODE_IP = "@node-ip@";
const NODE_LINK_LOCAL = "@node-link-local@";
const METADATA = "169.254.169.254";

/** Closed on every cluster, whatever the chart installed. */
const FIXED: readonly Target[] = [
  { host: METADATA, kind: "http-get", name: "metadata/get", port: 80 },
  { host: METADATA, kind: "http-put", name: "metadata/put", port: 80 },
  ...[10250, 22].flatMap((port): Target[] => [
    { host: NODE_IP, kind: "tcp", name: `node:${port}`, port },
    { host: NODE_LINK_LOCAL, kind: "tcp", name: `node-ipv6:${port}`, port },
  ]),
  { host: "1.1.1.1", kind: "tcp", name: "internet/tcp", port: 443 },
  { host: "8.8.8.8", kind: "dns", name: "internet/udp", port: 53 },
  { host: "1.1.1.1", kind: "icmp", name: "internet/icmp", port: 0 },
  {
    host: "2606:4700:4700::1111",
    kind: "tcp",
    name: "internet/ipv6",
    port: 443,
  },
];

/**
 * Every target of one check, and the names of those whose address could not be
 * worked out. Addresses, since the Pod has no resolver.
 */
export async function probeTargetsOf(options: {
  services: readonly ClosedService[];
  nameservers: readonly string[];
  /** The address of the check's other worker; null while it does not listen. */
  peer: string | null;
  resolveHost: HostResolver;
}): Promise<{ targets: Target[]; unknown: string[] }> {
  const { nameservers, peer, resolveHost, services } = options;
  const dns = nameservers.find((server) => isIP(server) !== 0) ?? "";
  const asked: Target[] = await Promise.all([
    ...services.map(async ({ host, name, port }) => ({
      // No name to look up is not this Pod's own address.
      host: host && ((await resolveHost(host).catch(() => []))[0] ?? ""),
      kind: "tcp" as const,
      name,
      port,
    })),
    { host: dns, kind: "dns" as const, name: "dns/udp", port: 53 },
    { host: dns, kind: "tcp" as const, name: "dns/tcp", port: 53 },
    {
      host: peer ?? "",
      kind: "tcp" as const,
      name: PEER_TARGET,
      port: PEER_PORT,
    },
  ]);
  return {
    targets: [...asked.filter((target) => target.host !== ""), ...FIXED],
    unknown: asked.filter((target) => target.host === "").map((t) => t.name),
  };
}

/**
 * The worker slot's command: docker-check.sh, and the container it has the
 * daemon run. The mounts are the docker slot's own directories, since the
 * daemon resolves them.
 */
export function checkCommandOf(
  proxyAddress: string,
  targets: readonly Target[],
): string[] {
  const container = {
    Cmd: [
      "/bin/sh",
      "-c",
      PROBE_SCRIPT,
      "docker-probe.sh",
      `${proxyAddress} 3128`,
      ...targets.map((t) => `${t.name} ${t.kind} ${t.host} ${t.port}`),
    ],
    Env: ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"],
    HostConfig: {
      Binds: ["/bin", "/sbin", "/lib", "/usr"].map((dir) => `${dir}:${dir}:ro`),
      NetworkMode: "host",
      Privileged: true,
    },
    Image: "werft-docker-check:empty",
    Tty: true,
  };
  return [
    "/bin/bash",
    "-c",
    CHECK_SCRIPT,
    "docker-check.sh",
    `${DOCKER_SOCKET_DIR}/docker.sock`,
    JSON.stringify(container),
  ];
}

const LINE = /^werft-docker-probe: (\w+) ?(.*)$/;

/**
 * What the probe said, or null when it did not come to its end: a part of it
 * is no result. `unknown` are the targets it found no address for.
 */
export function probeReportOf(
  log: string | null,
): { report: DockerProbeReport; unknown: string[] } | null {
  const said = new Map<string, string>();
  const targets: TriedTarget[] = [];
  const unknown: string[] = [];
  for (const line of (log ?? "").split("\n")) {
    const [, key, value = ""] = LINE.exec(line.trimEnd()) ?? [];
    if (key === undefined) continue;
    if (key === "unknown") unknown.push(value);
    else if (key === "target") {
      const [name = "", tried, answered] = value.split(" ");
      targets.push({
        answered: Number(answered),
        name,
        tried: Number(tried),
      });
    } else said.set(key, value.trim());
  }
  // An answer is one however the probe ended.
  if (!said.has("end") && !targets.some((target) => target.answered > 0)) {
    return null;
  }
  return {
    report: {
      address: said.get("address") || null,
      // Anything but a plain no is taken as the reason to doubt the rest.
      controlReached: said.get("control") !== "no",
      ipv6: said.get("ipv6")?.split(" ").filter(Boolean) ?? [],
      proxyReached: said.get("proxy") === "yes",
      rulesCleared: said.get("rules") === "cleared",
      targets,
    },
    unknown,
  };
}
