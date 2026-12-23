import { messageOf } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import { type DatabaseCommandIo, runIoCommand } from "./database-command.ts";
import { kubeRequest } from "./kube-request.ts";

/**
 * The chart's hook that runs the isolation check once more under the highest
 * level's RuntimeClass. A Pod whose class names a handler its node lacks never
 * starts, so it cannot say why, and helm waits for one hook at a time, so no
 * other hook can watch it. This one starts the check itself, as a copy of the
 * standard check's Job under another class, and says what the Pod's events do.
 */

const NAME = "isolation-check-vm";

export const USAGE = `Usage: bun run apps/control-host/src/cli/isolation-check-vm.ts --namespace <namespace> --job <name> --runtime-class <name>
  Runs a copy of the isolation check's Job <name> under the RuntimeClass, as Job <name>-vm, waits
  for it and prints its log.
Environment: the Pod's ServiceAccount
Exit codes: 0 the check ran, whatever its verdict, or the API server refused or was not reached;
  1 the check did not finish, or its node has no handler for the RuntimeClass`;

const CHECK_INTERVAL_MS = 2_000;

// As containerd and CRI-O say it.
const NO_HANDLER =
  /no runtime for "[^"]*" is configured|failed to find runtime handler/;
// The kubelet follows `Failed to pull image "…"` with `Error: ImagePullBackOff`.
const BARE_REASON = /^Error: \w+$/;

export type Job = {
  metadata: { labels?: Record<string, string> };
  spec: Record<string, unknown> & {
    template: {
      metadata: { labels?: Record<string, string> };
      spec: Record<string, unknown>;
    };
  };
  status?: { conditions?: { type: string; status: string }[] };
};
type Pod = {
  metadata: { name: string; uid: string };
  spec: { nodeName?: string };
};

/** `job` as a new Job `name` under `runtimeClass`, without what the Job controller added. */
export function underRuntimeClass(
  job: Job,
  name: string,
  runtimeClass: string,
): unknown {
  const { template } = job.spec;
  const labels = Object.fromEntries(
    Object.entries(template.metadata.labels ?? {}).filter(
      ([key]) => !/(^|\/)(controller-uid|job-name)$/.test(key),
    ),
  );
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name, labels: job.metadata.labels },
    spec: {
      ...job.spec,
      // The controller's own, which a new Job may not name.
      selector: undefined,
      template: {
        metadata: { labels },
        spec: { ...template.spec, runtimeClassName: runtimeClass },
      },
    },
  };
}

type Io = DatabaseCommandIo & {
  kubeRequest: typeof kubeRequest;
  sleep: (ms: number) => Promise<void>;
};

export async function isolationCheckVmMain(
  argv: string[],
  io: Io,
): Promise<number> {
  const { values } = readArgs(
    argv,
    {
      namespace: { type: "string" },
      job: { type: "string" },
      "runtime-class": { type: "string" },
    },
    () => new Error(withUsage(USAGE, UNREADABLE_ARGS)),
    { positionals: false },
  );
  const { namespace, job: standard, "runtime-class": runtimeClass } = values;
  if (!namespace || !standard || !runtimeClass) {
    throw new Error(withUsage(USAGE, "every option is required"));
  }
  const jobs = `/apis/batch/v1/namespaces/${namespace}/jobs`;
  const core = `/api/v1/namespaces/${namespace}`;
  const name = `${standard}-vm`;

  const send = async (
    method: string,
    path: string,
    {
      body,
      mayBeAbsent = false,
    }: { body?: string; mayBeAbsent?: boolean } = {},
  ) => {
    const response = await io.kubeRequest({
      method,
      path,
      ...(body && { contentType: "application/json", body }),
    });
    if (!response.ok && !(mayBeAbsent && response.status === 404)) {
      throw new Error(
        `the API server answered ${response.status} to ${method} ${path}`,
      );
    }
    return response;
  };
  const list = async <T>(path: string, selector: Record<string, string>) => {
    const response = await send(
      "GET",
      `${path}?${new URLSearchParams(selector)}`,
    );
    return ((await response.json()) as { items: T[] }).items;
  };

  try {
    const copied = (await (
      await send("GET", `${jobs}/${standard}`)
    ).json()) as Job;
    const old = { mayBeAbsent: true };
    await send("DELETE", `${jobs}/${name}?propagationPolicy=Background`, old);
    while ((await send("GET", `${jobs}/${name}`, old)).status !== 404) {
      await io.sleep(CHECK_INTERVAL_MS);
    }
    const posted = await send("POST", jobs, {
      body: JSON.stringify(underRuntimeClass(copied, name, runtimeClass)),
    });
    // The old Job's Pod and events outlive it, under the same Job name.
    const { uid } = ((await posted.json()) as { metadata: { uid: string } })
      .metadata;

    let pod: Pod | undefined;
    let said = "no event says why";
    // The Job's own activeDeadlineSeconds ends this.
    for (;;) {
      const job = (await (await send("GET", `${jobs}/${name}`)).json()) as Job;
      const ended = (type: string) =>
        job.status?.conditions?.some(
          (c) => c.type === type && c.status === "True",
        );
      // A Job past its deadline deletes its Pod, whose events stay.
      if (ended("Failed")) {
        io.out(
          `FAIL     the check under RuntimeClass ${runtimeClass} did not finish: ${said}`,
        );
        return 1;
      }
      const [found] = await list<Pod>(`${core}/pods`, {
        labelSelector: `batch.kubernetes.io/controller-uid=${uid}`,
      });
      pod = found ?? pod;
      if (ended("Complete") && pod) {
        const log = await send("GET", `${core}/pods/${pod.metadata.name}/log`);
        io.out((await log.text()).trimEnd());
        return 0;
      }
      // With no Pod, the Job's own events say why none was made.
      const events = await list<{ message?: string }>(`${core}/events`, {
        fieldSelector: `type=Warning,involvedObject.uid=${pod?.metadata.uid ?? uid}`,
      });
      const last =
        events
          .filter((event) => !BARE_REASON.test(event.message ?? ""))
          .at(-1) ?? events.at(-1);
      said = last?.message ?? said;
      if (events.some((event) => NO_HANDLER.test(event.message ?? ""))) {
        io.out(
          `FAIL     the handler of RuntimeClass ${runtimeClass} is not on node ${pod?.spec.nodeName}: install that runtime on the nodes worker Pods run on, or correct worker.vm.runtimeClassName`,
        );
        return 1;
      }
      await io.sleep(CHECK_INTERVAL_MS);
    }
  } catch (error) {
    // As the hand-over hook: what keeps this from asking does not fail the release.
    io.out(
      `UNPROVEN the check under RuntimeClass ${runtimeClass} was not followed to its end: ${messageOf(error)}`,
    );
    io.out('{"verdict":"unproven","reached":[]}');
    return 0;
  }
}

if (import.meta.main) {
  await runIoCommand(NAME, isolationCheckVmMain, {
    kubeRequest,
    sleep: (ms: number) => Bun.sleep(ms),
  });
}
