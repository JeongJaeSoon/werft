import { readFile } from "node:fs/promises";

/**
 * Why a `--backend kubernetes` run must not touch the cluster KUBECONFIG
 * names, or null when its current context is a throwaway scale cluster.
 * The rule is kwok-up.sh's: the name starts with werft-scale-. kind writes
 * the cluster of `kind create cluster --name werft-scale-x` as
 * kind-werft-scale-x, so that prefix is taken off first.
 */
export async function scaleClusterRefusal(environment: {
  [key: string]: string | undefined;
}): Promise<string | null> {
  // Like kubectl and kubernetesConnectionFromEnv, the first file of a list.
  const [path = ""] = (environment.KUBECONFIG?.trim() ?? "").split(":");
  if (!path)
    return "KUBECONFIG is not set; give the kubeconfig kwok-up.sh wrote";
  const config = Bun.YAML.parse(await readFile(path, "utf8")) as {
    "current-context"?: string;
    contexts?: Array<{ name: string; context?: { cluster?: string } }>;
  } | null;
  const contextName = config?.["current-context"] ?? "";
  const cluster =
    config?.contexts?.find((c) => c.name === contextName)?.context?.cluster ??
    "";
  if (cluster.replace(/^kind-/, "").startsWith("werft-scale-")) return null;
  return `the current context ${JSON.stringify(contextName)} names cluster ${JSON.stringify(cluster)}, not a werft-scale- cluster; refused`;
}
