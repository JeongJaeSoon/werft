// A Kubernetes API server that answers only what `helm template
// --dry-run=server` asks of one: discovery for the kinds the render holds,
// and GET of the objects it is handed. The chart's lookup calls then read a
// cluster of the test's making; nothing is written. render-check runs helm
// in a child process, since this server answers on the same event loop.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FakeObject = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
  };
  [field: string]: unknown;
};

type Kind = { apiVersion: string; kind: string };

const CLUSTER_SCOPED = new Set([
  "ClusterRole",
  "ClusterRoleBinding",
  "CustomResourceDefinition",
  "Namespace",
  "PriorityClass",
  "RuntimeClass",
  "StorageClass",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
]);

function pluralOf(kind: string): string {
  const lower = kind.toLowerCase();
  if (lower.endsWith("y")) return `${lower.slice(0, -1)}ies`;
  if (lower.endsWith("s")) return `${lower}es`;
  return `${lower}s`;
}

/** `/api/v1` or `/apis/<group>/<version>`. */
function basePath(apiVersion: string): string {
  return apiVersion.includes("/")
    ? `/apis/${apiVersion}`
    : `/api/${apiVersion}`;
}

function notFound(): Response {
  return Response.json(
    {
      apiVersion: "v1",
      code: 404,
      kind: "Status",
      reason: "NotFound",
      status: "Failure",
    },
    { status: 404 },
  );
}

/**
 * The server's request handler: `objects` answer every GET, and `kinds` are
 * what discovery lists besides the objects' own kinds.
 */
export function fakeKubeApi(options: {
  kinds: Kind[];
  objects: FakeObject[];
}): { fetch: (request: Request) => Response; requested: string[] } {
  const kinds = new Map<string, Map<string, string>>();
  for (const { apiVersion, kind } of [...options.kinds, ...options.objects]) {
    const known = kinds.get(apiVersion) ?? new Map<string, string>();
    known.set(kind, pluralOf(kind));
    kinds.set(apiVersion, known);
  }
  const objects = new Map<string, FakeObject>();
  const lists = new Map<string, FakeObject[]>();
  for (const object of options.objects) {
    const base = basePath(object.apiVersion);
    const plural = pluralOf(object.kind);
    const collection = CLUSTER_SCOPED.has(object.kind)
      ? `${base}/${plural}`
      : `${base}/namespaces/${object.metadata.namespace}/${plural}`;
    objects.set(`${collection}/${object.metadata.name}`, object);
    lists.set(collection, [...(lists.get(collection) ?? []), object]);
  }
  const resourceList = (apiVersion: string) => ({
    apiVersion: "v1",
    groupVersion: apiVersion,
    kind: "APIResourceList",
    resources: [...(kinds.get(apiVersion) ?? new Map())].map(
      ([kind, plural]) => ({
        kind,
        name: plural,
        namespaced: !CLUSTER_SCOPED.has(kind),
        singularName: "",
        verbs: ["get", "list"],
      }),
    ),
  });
  const groups = [...kinds.keys()].filter((v) => v.includes("/"));
  const requested: string[] = [];
  return {
    requested,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requested.push(`${request.method} ${pathname}`);
      if (request.method !== "GET") return notFound();
      if (pathname === "/version") {
        return Response.json({
          gitVersion: "v1.34.0",
          major: "1",
          minor: "34",
        });
      }
      if (pathname === "/api") {
        return Response.json({ kind: "APIVersions", versions: ["v1"] });
      }
      if (pathname === "/apis") {
        return Response.json({
          apiVersion: "v1",
          groups: [...new Set(groups.map((v) => v.split("/")[0]))].map(
            (name) => {
              const versions = groups
                .filter((v) => v.startsWith(`${name}/`))
                .map((groupVersion) => ({
                  groupVersion,
                  version: groupVersion.split("/")[1],
                }));
              return { name, preferredVersion: versions[0], versions };
            },
          ),
          kind: "APIGroupList",
        });
      }
      const version = [...kinds.keys()].find((v) => pathname === basePath(v));
      if (version !== undefined) return Response.json(resourceList(version));
      const object = objects.get(pathname);
      if (object !== undefined) return Response.json(object);
      const list = lists.get(pathname);
      if (list !== undefined || /\/namespaces\/[^/]+\/[^/]+$/.test(pathname)) {
        return Response.json({
          apiVersion: "v1",
          items: list ?? [],
          kind: "List",
          metadata: {},
        });
      }
      return notFound();
    },
  };
}

/**
 * `helm template ... --dry-run=server` against `objects`; every kind the
 * render produces must be among `kinds` or the objects' kinds. Returns helm's
 * exit and output, and the paths it asked for.
 */
export async function helmTemplateAgainst(options: {
  args: string[];
  chart: string;
  kinds: Kind[];
  namespace: string;
  objects: FakeObject[];
}): Promise<{ ok: boolean; out: string; requested: string[] }> {
  const { fetch, requested } = fakeKubeApi(options);
  const server = Bun.serve({ fetch, hostname: "127.0.0.1", port: 0 });
  try {
    const kubeconfig = join(
      mkdtempSync(join(tmpdir(), "fake-kube-")),
      "config",
    );
    writeFileSync(
      kubeconfig,
      [
        "apiVersion: v1",
        "kind: Config",
        "clusters:",
        "- name: fake",
        `  cluster: {server: "http://127.0.0.1:${server.port}"}`,
        "contexts:",
        "- name: fake",
        `  context: {cluster: fake, user: fake, namespace: ${options.namespace}}`,
        "current-context: fake",
        "users:",
        "- name: fake",
        "  user: {}",
        "",
      ].join("\n"),
    );
    const helm = Bun.spawn(
      [
        "helm",
        "template",
        "ap",
        options.chart,
        "--namespace",
        options.namespace,
        "--dry-run=server",
        "--disable-openapi-validation",
        "--kubeconfig",
        kubeconfig,
        ...options.args,
      ],
      { stderr: "pipe", stdout: "pipe" },
    );
    const timer = setTimeout(() => helm.kill(), 60_000);
    const [stdout, stderr, status] = await Promise.all([
      new Response(helm.stdout).text(),
      new Response(helm.stderr).text(),
      helm.exited,
    ]);
    clearTimeout(timer);
    return { ok: status === 0, out: stdout + stderr, requested };
  } finally {
    server.stop(true);
  }
}
