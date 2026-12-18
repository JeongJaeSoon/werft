/**
 * The stack a load run measures, and how it reaches the stack's containers.
 *
 *   compose (default)  a stack tests/e2e/run.sh left up, its vars.sh sourced:
 *                      E2E_API_URL, E2E_COMPOSE_PROJECT (e2e-...)
 *   kind               a stack deploy/kind/up.sh installed, named by
 *                      arguments alone: --stack kind --namespace <ns>
 *                      --api-url <api, e.g. a port-forward>
 *                      --kubeconfig <the file up.sh wrote>
 *
 * The kubeconfig is required so a run never falls back to whatever cluster
 * the default kubeconfig points at.
 */
export type Stack =
  | { kind: "compose"; apiUrl: string; project: string }
  | { kind: "kind"; apiUrl: string; namespace: string; kubeconfig: string };

/** The deployments of deploy/kind/deps*.yaml, the services of the compose stack. */
export type Service = "postgres" | "fake-messages";

const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

function httpUrl(value: string, name: string): string {
  const protocol = URL.parse(value)?.protocol;
  if (protocol !== "http:" && protocol !== "https:")
    throw new Error(
      `${name} must be an http(s) URL, not ${JSON.stringify(value)}`,
    );
  return value.replace(/\/+$/, "");
}

export function stackOf(
  args: Map<string, string>,
  env: { [name: string]: string | undefined },
): Stack {
  const kind = args.get("--stack") ?? "compose";
  if (kind === "compose") {
    const apiUrl = env.E2E_API_URL ?? "";
    const project = env.E2E_COMPOSE_PROJECT ?? "";
    if (!apiUrl || !/^e2e-[0-9a-zA-Z-]+$/.test(project))
      throw new Error(
        "source the vars.sh of tests/e2e/run.sh (E2E_UP_ONLY=1) first",
      );
    return { kind, apiUrl, project };
  }
  if (kind !== "kind")
    throw new Error(
      `--stack must be compose or kind, not ${JSON.stringify(kind)}`,
    );
  const namespace = args.get("--namespace") ?? "";
  if (!NAMESPACE.test(namespace))
    throw new Error(
      `--stack kind needs --namespace <a Kubernetes namespace>, not ${JSON.stringify(namespace)}`,
    );
  const kubeconfig = args.get("--kubeconfig") ?? "";
  if (!kubeconfig)
    throw new Error(
      "--stack kind needs --kubeconfig <the file deploy/kind/up.sh wrote>",
    );
  return {
    kind,
    apiUrl: httpUrl(args.get("--api-url") ?? "", "--api-url"),
    namespace,
    kubeconfig,
  };
}

/** The argv that runs `command` in the stack's `service`. */
export function execArgv(
  stack: Stack,
  service: Service,
  command: string[],
): string[] {
  if (stack.kind === "compose")
    return ["docker", "exec", `${stack.project}-${service}-1`, ...command];
  return [
    "kubectl",
    `--kubeconfig=${stack.kubeconfig}`,
    "-n",
    stack.namespace,
    "exec",
    `deploy/${service}`,
    "--",
    ...command,
  ];
}

/** The argv of one read of the sessions database, unaligned rows. */
export function psqlArgv(stack: Stack, sql: string): string[] {
  return execArgv(stack, "postgres", [
    "psql",
    "-U",
    "postgres",
    "-d",
    "sessions",
    "-At",
    "-c",
    sql,
  ]);
}

/** How the result names the stack. */
export function stackName(stack: Stack): string {
  return stack.kind === "compose" ? stack.project : `kind/${stack.namespace}`;
}
