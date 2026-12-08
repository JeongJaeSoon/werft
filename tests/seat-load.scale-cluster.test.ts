import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaleClusterRefusal } from "../scripts/seat-load/scale-cluster.ts";

// fake-workers.ts --backend kubernetes against a made-up kubeconfig whose
// server is a local listener, so a request that gets out is counted here
// rather than reaching any real cluster.

const script = join(import.meta.dir, "..", "scripts/seat-load/fake-workers.ts");
let dir = "";

const kubeconfig = (cluster: string, server: string) => {
  const path = join(dir, "kubeconfig");
  writeFileSync(
    path,
    [
      "apiVersion: v1",
      "kind: Config",
      `current-context: ${cluster}`,
      `clusters: [{name: ${cluster}, cluster: {server: "${server}"}}]`,
      `contexts: [{name: ${cluster}, context: {cluster: ${cluster}, user: u}}]`,
      'users: [{name: u, user: {token: "fake"}}]',
    ].join("\n"),
  );
  return path;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "scale-cluster-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("fake-workers --backend kubernetes cluster guard", () => {
  test("another cluster's context stops the run with zero kube requests", async () => {
    let requests = 0;
    const server = Bun.serve({
      port: 0,
      fetch: () => {
        requests += 1;
        return Response.json({ items: [] });
      },
    });
    try {
      const run = Bun.spawn(
        [
          process.execPath,
          script,
          "--backend",
          "kubernetes",
          "--out",
          join(dir, "out.json"),
        ],
        {
          env: {
            PATH: Bun.env.PATH ?? "",
            HOME: dir,
            KUBECONFIG: kubeconfig(
              "prod-east",
              `http://127.0.0.1:${server.port}`,
            ),
            // Nothing listens here: a run that got past the guard fails.
            BENCH_ADMIN_URL: "postgres://127.0.0.1:9/none",
          },
          stderr: "pipe",
          stdout: "pipe",
        },
      );
      const code = await run.exited;
      const err = await new Response(run.stderr).text();
      expect(code).toBe(2);
      expect(err).toContain(
        'names cluster "prod-east", not a werft-scale- cluster',
      );
      expect(requests).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("a cluster kwok-up.sh made passes, under kind's name for it", async () => {
    const server = "https://127.0.0.1:6443";
    expect(
      await scaleClusterRefusal({
        KUBECONFIG: kubeconfig("kind-werft-scale-a", server),
      }),
    ).toBeNull();
    expect(
      await scaleClusterRefusal({
        KUBECONFIG: kubeconfig("werft-scale-a", server),
      }),
    ).toBeNull();
    expect(await scaleClusterRefusal({})).toContain("KUBECONFIG is not set");
  });
});
