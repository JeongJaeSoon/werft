import { describe, expect, test } from "bun:test";
import { isolationCheckVmMain, type Job } from "./isolation-check-vm.ts";

const ARGS = [
  "--namespace",
  "werft-workers",
  "--job",
  "ap-werft-isolation-check",
  "--runtime-class",
  "kata",
];
const JOBS = "/apis/batch/v1/namespaces/werft-workers/jobs";
const CORE = "/api/v1/namespaces/werft-workers";
const VM = "ap-werft-isolation-check-vm";

/** The standard check's Job as the API server gives it back, once it ended. */
const standard: Job = {
  metadata: { labels: { "app.kubernetes.io/component": "isolation-check" } },
  spec: {
    backoffLimit: 0,
    activeDeadlineSeconds: 240,
    selector: { matchLabels: { "batch.kubernetes.io/controller-uid": "u" } },
    template: {
      metadata: {
        labels: {
          "app.kubernetes.io/component": "worker",
          "batch.kubernetes.io/controller-uid": "u",
          "batch.kubernetes.io/job-name": "ap-werft-isolation-check",
          "controller-uid": "u",
          "job-name": "ap-werft-isolation-check",
        },
      },
      spec: { runtimeClassName: "gvisor", hostUsers: false, containers: [] },
    },
  },
  status: { conditions: [{ type: "Complete", status: "True" }] },
};

/** What the cluster shows at one look at the -vm Job. */
type Look = {
  ended?: "Complete" | "Failed";
  pod?: boolean;
  warning?: string | string[];
};

/** The command against an API server that shows `looks` in turn; the last one stays. */
async function run(looks: Look[], refuse?: string) {
  const out: string[] = [];
  let made: Job | undefined;
  // The -vm Job of an earlier upgrade, gone one look after its delete.
  let old = 2;
  let at = -1;
  const look = () => looks[Math.min(at, looks.length - 1)] ?? {};
  const exit = await isolationCheckVmMain(ARGS, {
    env: {},
    out: (line) => out.push(line),
    err: () => {},
    openDatabase: async () => {
      throw new Error("the hook opens no database");
    },
    sleep: async () => {},
    async kubeRequest({ method, path, body }) {
      const url = new URL(path, "https://kube");
      const items = (list: unknown[]) => Response.json({ items: list });
      if (`${method} ${url.pathname}` === refuse) {
        return new Response(null, { status: 403 });
      }
      switch (`${method} ${url.pathname}`) {
        case `GET ${JOBS}/ap-werft-isolation-check`:
          return Response.json(standard);
        case `DELETE ${JOBS}/${VM}`:
          return Response.json({});
        case `GET ${JOBS}/${VM}`: {
          if (!made) return new Response(null, { status: --old ? 200 : 404 });
          at++;
          const { ended } = look();
          return Response.json({
            ...made,
            status: {
              conditions: ended ? [{ type: ended, status: "True" }] : [],
            },
          });
        }
        case `POST ${JOBS}`:
          expect(old).toBe(0);
          made = JSON.parse(body ?? "");
          return Response.json(
            { ...made, metadata: { ...made?.metadata, uid: "new-job" } },
            { status: 201 },
          );
        // By uid: a deleted Job's Pod and events are still there under its name.
        case `GET ${CORE}/pods`:
          expect(url.searchParams.get("labelSelector")).toBe(
            "batch.kubernetes.io/controller-uid=new-job",
          );
          return items(
            look().pod
              ? [
                  {
                    metadata: { name: `${VM}-x`, uid: "new-pod" },
                    spec: { nodeName: "n1" },
                  },
                ]
              : [],
          );
        case `GET ${CORE}/events`: {
          const { pod, warning = [] } = look();
          expect(url.searchParams.get("fieldSelector")).toBe(
            `type=Warning,involvedObject.uid=${pod ? "new-pod" : "new-job"}`,
          );
          return items([warning].flat().map((message) => ({ message })));
        }
        case `GET ${CORE}/pods/${VM}-x/log`:
          return new Response('ok\n{"verdict":"isolated","reached":[]}\n');
        default:
          throw new Error(`unexpected ${method} ${path}`);
      }
    },
  });
  return { exit, out, made };
}

describe("the isolation-check-vm command", () => {
  test("runs the standard check's Job under the class once the old one is gone, and prints its log", async () => {
    const ran = await run([{ pod: true }, { pod: true, ended: "Complete" }]);
    expect(ran.made as unknown).toEqual({
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: { name: VM, labels: standard.metadata.labels },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 240,
        template: {
          metadata: { labels: { "app.kubernetes.io/component": "worker" } },
          spec: { runtimeClassName: "kata", hostUsers: false, containers: [] },
        },
      },
    });
    expect(ran.out).toEqual(['ok\n{"verdict":"isolated","reached":[]}']);
    expect(ran.exit).toBe(0);
  });

  test.each([
    [
      "containerd",
      'Failed to create pod sandbox: rpc error: code = Unknown desc = failed to get sandbox runtime: no runtime for "kata" is configured',
    ],
    [
      "CRI-O",
      "Failed to create pod sandbox: rpc error: code = Unknown desc = failed to find runtime handler kata from runtime list map[runc:0x1]",
    ],
  ])(
    "ends while the Job still runs, naming the class and the node, on %s's missing handler",
    async (_, warning) => {
      const ran = await run([{ pod: true }, { pod: true, warning }]);
      expect(ran.out).toEqual([
        "FAIL     the handler of RuntimeClass kata is not on node n1: install that runtime on the nodes worker Pods run on, or correct worker.vm.runtimeClassName",
      ]);
      expect(ran.exit).toBe(1);
    },
  );

  test("another sandbox failure is waited out", async () => {
    const ran = await run([
      { pod: true, warning: "Failed to create pod sandbox: no IP address" },
      { pod: true, ended: "Complete" },
    ]);
    expect(ran.exit).toBe(0);
  });

  const PULL = 'Failed to pull image "registry.example/werft:1": not found';
  test.each<[string, Look, string]>([
    [
      "the last event before its Pod was deleted",
      { pod: true, warning: ["an earlier one", "1 Insufficient memory."] },
      "1 Insufficient memory.",
    ],
    [
      "the event that names the image, not the bare reason after it",
      { pod: true, warning: [PULL, "Error: ImagePullBackOff"] },
      PULL,
    ],
    [
      "a bare reason when there is nothing else",
      { pod: true, warning: "Error: ImagePullBackOff" },
      "Error: ImagePullBackOff",
    ],
    [
      "the Job's own event when no Pod was made",
      { warning: "Error creating: exceeded quota" },
      "Error creating: exceeded quota",
    ],
  ])("a check that did not finish fails with %s", async (_, look, why) => {
    const ran = await run([look, { ended: "Failed" }]);
    expect(ran.out).toEqual([
      `FAIL     the check under RuntimeClass kata did not finish: ${why}`,
    ]);
    expect(ran.exit).toBe(1);
  });

  test("an API server that refuses is unproven and does not fail the release", async () => {
    const ran = await run([], `POST ${JOBS}`);
    expect(ran.out).toEqual([
      `UNPROVEN the check under RuntimeClass kata was not followed to its end: the API server answered 403 to POST ${JOBS}`,
      '{"verdict":"unproven","reached":[]}',
    ]);
    expect(ran.exit).toBe(0);
  });
});
