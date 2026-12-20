import { isIP } from "node:net";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import { type DatabaseCommandIo, runIoCommand } from "./database-command.ts";

/**
 * The chart's hook for an install whose workers have a namespace of their own.
 * Run in the release namespace, where the kubelet fills in the Service
 * variables of the release's Services, it hands their addresses to the
 * isolation check by patching one ConfigMap of the worker namespace. Every
 * failure is a line on stderr and exit 0: a failed hook fails the release, and
 * the check says "no Service address was handed over" itself.
 */

const NAME = "isolation-check-targets";

export const USAGE = `Usage: bun run apps/control-host/src/cli/isolation-check-targets.ts --namespace <namespace> --config-map <name>
  Writes the Service addresses the isolation check dials into data.PROXY and data.CLOSED of an
  existing ConfigMap of <namespace>.
Environment: WERFT_HANDOFF_PROXY (<host>:<port>), WERFT_HANDOFF_CLOSED (<what>=<host>:<port>,
separated by spaces); the Pod's ServiceAccount
Output: one line of JSON on stdout
Exit codes: 0 always, a refusal or a failed write is a line on stderr`;

const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const CONFIG_MAP = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
// What the kubelet leaves where a Service has no address yet.
const UNFILLED = /^\$\([A-Z0-9_]+\)$/;
const WHAT = /^[a-z]+$/;

/** A `<host>:<port>` the check can dial: an address, or a variable left unfilled. */
function addressProblem(address: string): string | null {
  const colon = address.lastIndexOf(":");
  if (colon < 1) return "it is not <host>:<port>";
  const host = address.slice(0, colon);
  const port = address.slice(colon + 1);
  // isIP takes a zone ID (fe80::1%eth0), which the check's /dev/tcp cannot dial.
  if (host.includes("%")) return "its host carries a zone ID";
  if (isIP(host) === 0 && !UNFILLED.test(host)) {
    return "its host is neither an IP address nor an unfilled Service variable";
  }
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
    return "its port is not 1 to 65535";
  }
  return null;
}

export type Handoff = { PROXY: string; CLOSED: string };

/** The two values to hand over, or `refused: <which>: <why>`; nothing is trusted but its shape. */
export function handoffData(
  env: Record<string, string | undefined>,
): { data: Handoff } | { refused: string } {
  const proxy = env.WERFT_HANDOFF_PROXY?.trim() ?? "";
  if (proxy === "") return { refused: "PROXY: it is not set" };
  const proxyProblem = addressProblem(proxy);
  if (proxyProblem) return { refused: `PROXY: ${proxyProblem}` };
  const closed = env.WERFT_HANDOFF_CLOSED?.trim() ?? "";
  if (closed === "") return { refused: "CLOSED: it is not set" };
  for (const target of closed.split(/\s+/)) {
    const equals = target.indexOf("=");
    if (equals < 1 || !WHAT.test(target.slice(0, equals))) {
      return { refused: "CLOSED: a target is not <what>=<host>:<port>" };
    }
    const problem = addressProblem(target.slice(equals + 1));
    if (problem) return { refused: `CLOSED: ${problem}` };
  }
  return { data: { PROXY: proxy, CLOSED: closed.split(/\s+/).join(" ") } };
}

/** The patch the hook sends, as the status code the API server answered. */
export type KubeRequest = (request: {
  method: "PATCH";
  path: string;
  contentType: string;
  body: string;
}) => Promise<number>;

type Io = DatabaseCommandIo & { kubeRequest: KubeRequest };

export async function isolationCheckTargetsMain(
  argv: string[],
  io: Io,
): Promise<number> {
  const refuse = (message: string) => {
    io.err(`${NAME}: ${message}`);
    return 0;
  };
  let values: { namespace?: string; "config-map"?: string };
  try {
    ({ values } = readArgs(
      argv,
      { namespace: { type: "string" }, "config-map": { type: "string" } },
      () => new Error(withUsage(USAGE, UNREADABLE_ARGS)),
      { positionals: false },
    ));
  } catch (error) {
    return refuse((error as Error).message);
  }
  const namespace = values.namespace ?? "";
  const configMap = values["config-map"] ?? "";
  if (!NAMESPACE.test(namespace) || !CONFIG_MAP.test(configMap)) {
    return refuse(
      withUsage(USAGE, "--namespace and --config-map must be Kubernetes names"),
    );
  }
  const handoff = handoffData(io.env);
  if ("refused" in handoff) return refuse(`refused ${handoff.refused}`);
  let status: number;
  try {
    status = await io.kubeRequest({
      method: "PATCH",
      path: `/api/v1/namespaces/${namespace}/configmaps/${configMap}`,
      contentType: "application/merge-patch+json",
      body: JSON.stringify({ data: handoff.data }),
    });
  } catch (error) {
    // The class alone: a message may quote the address or the credential.
    return refuse(
      `the API server was not reached (${error instanceof Error ? error.name : typeof error}), so no address was handed over`,
    );
  }
  if (status < 200 || status > 299) {
    return refuse(
      `the API server answered ${status}, so no address was handed over`,
    );
  }
  io.out(JSON.stringify({ handed_over: handoff.data }));
  return 0;
}

if (import.meta.main) {
  await runIoCommand(NAME, isolationCheckTargetsMain, {
    // A plain in-cluster request: only the scheduler reaches the Kubernetes backend.
    async kubeRequest(request) {
      const host = process.env.KUBERNETES_SERVICE_HOST;
      const port = process.env.KUBERNETES_SERVICE_PORT;
      if (!host || !port) throw new Error("not running in a cluster");
      const account = "/var/run/secrets/kubernetes.io/serviceaccount";
      const [credential, ca] = await Promise.all([
        Bun.file(`${account}/token`).text(),
        Bun.file(`${account}/ca.crt`).text(),
      ]);
      const response = await fetch(
        `https://${host.includes(":") ? `[${host}]` : host}:${port}${request.path}`,
        {
          method: request.method,
          headers: {
            authorization: `Bearer ${credential.trim()}`,
            "content-type": request.contentType,
          },
          body: request.body,
          tls: { ca },
          signal: AbortSignal.timeout(10_000),
        },
      );
      return response.status;
    },
  });
}
