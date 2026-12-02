// A test stack's cleanup service (scripts/stack-cleanup/compose.yml). It
// waits, and when compose stops it — `down`, or a stop of the whole stack —
// removes what the scheduler made for this stack outside compose: worker
// containers, worker networks and workspace volumes. A product install never
// runs it: no compose file, chart or quickstart path names this service.
//
// The image's bun runs this one file, mounted read-only; it imports
// nothing.

export type DockerResponse = { status: number; body: unknown };
export type DockerCall = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<DockerResponse>;

export type Target = {
  project: string;
  installationId: string;
  volumeNamespace: string;
};

const COMPOSE_PROJECT = "com.docker.compose.project";
const COMPOSE_SERVICE = "com.docker.compose.service";
const INSTALLATION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
// The long-lived demo stack and the werft-fresh machine; as
// scripts/verify/protected.sh.
const PROTECTED = ["20261031-094644-90075", "werft-fresh"];
export const ARMED_FILE = "/run/stack-cleanup/armed";

/**
 * Why this stack may not run the cleanup, or null. Networks and volumes carry
 * only the installation label, so the id must be this stack's alone: equal to
 * its compose project name, which the daemon holds once.
 */
export function refusal(
  environment: Record<string, string | undefined>,
): string | null {
  const project = environment.STACK_PROJECT ?? "";
  const id = environment.EXECUTION_INSTALLATION_ID ?? "";
  if (project === "") return "STACK_PROJECT is empty";
  if (id === "" || id === "local")
    return `EXECUTION_INSTALLATION_ID "${id}" is the product default, not a test stack's own id`;
  if (!INSTALLATION_ID.test(id))
    return `EXECUTION_INSTALLATION_ID "${id}" is not a label-safe id`;
  if (id !== project)
    return `EXECUTION_INSTALLATION_ID "${id}" is not this stack's project "${project}": another stack could share it`;
  if (PROTECTED.some((name) => id.includes(name)))
    return `"${id}" is a protected stack`;
  return null;
}

/** The scheduler's own rule (local-docker config.ts): trimmed, else werft. */
export function volumeNamespaceOf(value: string | undefined): string {
  return value?.trim() || "werft";
}

function filters(value: Record<string, string[]>): string {
  return encodeURIComponent(JSON.stringify(value));
}

type Container = {
  Id: string;
  Names?: string[];
  Labels?: Record<string, string>;
  /** Unix seconds. */
  Created?: number;
};
type Network = { Id: string; Name: string; Created?: string };
type Volume = { Name: string; CreatedAt?: string };

async function list<T>(docker: DockerCall, path: string): Promise<T[]> {
  const response = await docker("GET", path);
  if (response.status !== 200)
    throw new Error(`GET ${path} answered ${response.status}`);
  return response.body as T[];
}

const containersWith = (value: Record<string, string[]>) =>
  `/containers/json?all=true&filters=${filters(value)}`;

/**
 * Epoch ms when this stack began, as the earliest of two times that both come
 * after it: the networks compose made for the project, which a later `up`
 * that recreates services (this one included) keeps, and this service's own
 * container, which a `down` that left it out (no cleanup overlay) keeps.
 * Null when there is nothing to read or a time Docker gave is unreadable.
 */
export async function stackStart(
  docker: DockerCall,
  project: string,
): Promise<number | null> {
  const networks = await list<Network>(
    docker,
    `/networks?filters=${filters({ label: [`${COMPOSE_PROJECT}=${project}`] })}`,
  );
  const selves = await list<Container>(
    docker,
    containersWith({
      label: [
        `${COMPOSE_PROJECT}=${project}`,
        `${COMPOSE_SERVICE}=stack-cleanup`,
      ],
    }),
  );
  const times = [
    ...networks.map((n) => Date.parse(n.Created ?? "")),
    ...selves.map((c) =>
      c.Created === undefined ? Number.NaN : c.Created * 1000,
    ),
  ];
  if (times.length === 0 || times.some(Number.isNaN)) return null;
  return Math.min(...times);
}

/**
 * Removes this stack's scheduler-made resources. Returns the names it could
 * not remove; what it leaves on purpose is logged, not returned.
 */
export async function cleanUp(
  docker: DockerCall,
  target: Target,
  log: (line: string) => void,
): Promise<string[]> {
  const { project, installationId } = target;
  const failed: string[] = [];
  const done = async (name: string, response: Promise<DockerResponse>) => {
    const { status } = await response;
    // 404: already gone, which is what was asked for.
    if (status >= 300 && status !== 404) {
      failed.push(name);
      log(`kept ${name}: Docker answered ${status}`);
    } else log(`removed ${name}`);
  };
  const foreign = (c: Container) =>
    c.Labels?.[COMPOSE_PROJECT] !== undefined &&
    c.Labels[COMPOSE_PROJECT] !== project;

  // Stopped out of order (`up --force-recreate`, a daemon shutting down):
  // the scheduler may still launch. Leave everything.
  const schedulers = await list<Container>(
    docker,
    containersWith({
      label: [`${COMPOSE_PROJECT}=${project}`, `${COMPOSE_SERVICE}=scheduler`],
      status: ["running", "restarting"],
    }),
  );
  if (schedulers.length > 0) {
    log("removed nothing: this stack's scheduler is still running");
    return ["everything: the scheduler is still running"];
  }

  // Another project under the same id (its proxy, or any container of it)
  // means the installation label no longer names this stack alone.
  const proxies = await list<Container>(
    docker,
    containersWith({ label: [`werft.egress-proxy=${installationId}`] }),
  );
  const containers = await list<Container>(
    docker,
    containersWith({
      label: [`werft.installation=${installationId}`],
    }),
  );
  const others = [...proxies, ...containers].filter(foreign);
  if (others.length > 0) {
    log(
      `removed nothing: installation ${installationId} is also used by project(s) ${[
        ...new Set(others.map((c) => c.Labels?.[COMPOSE_PROJECT])),
      ].join(", ")}`,
    );
    return [`everything: installation ${installationId} is shared`];
  }

  // What carries this id but predates the stack came from an earlier stack
  // of the same name, not from this one's scheduler.
  const notBefore = await stackStart(docker, project);
  if (notBefore === null) {
    log(`removed nothing: nothing of project ${project} tells when it began`);
    return [`everything: project ${project} has no start time`];
  }
  // Docker reports container and volume times to the second, rounded down;
  // network times to the nanosecond.
  const young = (
    created: number | undefined,
    name: string,
    wholeSeconds: boolean,
  ) => {
    const since = wholeSeconds
      ? Math.floor(notBefore / 1000) * 1000
      : notBefore;
    if (created !== undefined && created >= since) return true;
    log(`left ${name}: older than this stack`);
    return false;
  };

  for (const container of containers) {
    const name = container.Names?.[0]?.replace(/^\//, "") ?? container.Id;
    // Only the scheduler's own workers; the rest still blocked the run above.
    if (container.Labels?.["werft.managed"] !== "true") continue;
    if (
      !young(
        container.Created && container.Created * 1000,
        `container ${name}`,
        true,
      )
    )
      continue;
    // v: the worker's anonymous volumes go with it.
    await done(
      `container ${name}`,
      docker("DELETE", `/containers/${container.Id}?force=true&v=true`),
    );
  }

  const networks = await list<Network>(
    docker,
    `/networks?filters=${filters({ label: [`werft.installation=${installationId}`, "werft.worker-network=true"] })}`,
  );
  for (const network of networks) {
    if (
      !young(
        Date.parse(network.Created ?? ""),
        `network ${network.Name}`,
        false,
      )
    )
      continue;
    // The egress proxy joins every worker network, and Docker refuses to
    // remove a network with an endpoint on it. Only this stack's own
    // containers are taken off; anyone else's keeps the network.
    const attached = await list<Container>(
      docker,
      containersWith({ network: [network.Id] }),
    );
    const strangers = attached.filter(
      (c) => c.Labels?.[COMPOSE_PROJECT] !== project,
    );
    if (strangers.length > 0) {
      failed.push(`network ${network.Name}`);
      log(`left network ${network.Name}: another project's container is on it`);
      continue;
    }
    for (const container of attached) {
      const { status } = await docker(
        "POST",
        `/networks/${network.Id}/disconnect`,
        { Container: container.Id, Force: true },
      );
      if (status >= 300 && status !== 404)
        log(
          `could not take ${container.Id} off network ${network.Name}: Docker answered ${status}`,
        );
    }
    await done(
      `network ${network.Name}`,
      docker("DELETE", `/networks/${network.Id}`),
    );
  }

  const volumes = await docker(
    "GET",
    `/volumes?filters=${filters({ label: [`${target.volumeNamespace}.installation=${installationId}`, `${target.volumeNamespace}.managed=true`] })}`,
  );
  if (volumes.status !== 200)
    throw new Error(`GET /volumes answered ${volumes.status}`);
  for (const volume of (volumes.body as { Volumes?: Volume[] }).Volumes ?? []) {
    if (
      !young(Date.parse(volume.CreatedAt ?? ""), `volume ${volume.Name}`, true)
    )
      continue;
    await done(
      `volume ${volume.Name}`,
      docker("DELETE", `/volumes/${encodeURIComponent(volume.Name)}`),
    );
  }
  return failed;
}

export function socketDocker(socket: string): DockerCall {
  return async (method, path, body) => {
    const response = await fetch(`http://docker${path}`, {
      method,
      unix: socket,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    } as RequestInit);
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? null : JSON.parse(text),
    };
  };
}

if (import.meta.main) {
  const why = refusal(process.env);
  if (why !== null) {
    console.error(`stack-cleanup: refused: ${why}`);
    process.exit(1);
  }
  const target: Target = {
    project: process.env.STACK_PROJECT as string,
    installationId: process.env.EXECUTION_INSTALLATION_ID as string,
    volumeNamespace: volumeNamespaceOf(
      process.env.EXECUTION_VOLUME_LABEL_NAMESPACE,
    ),
  };
  const docker = socketDocker("/var/run/docker.sock");
  const log = (line: string) => console.log(`stack-cleanup: ${line}`);
  let running = false;
  const stop = async () => {
    if (running) return;
    running = true;
    log(`cleaning up installation ${target.installationId}`);
    try {
      const failed = await cleanUp(docker, target, log);
      process.exit(failed.length === 0 ? 0 : 1);
    } catch (error) {
      log(
        `cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  await Bun.write(ARMED_FILE, "");
  log(`armed for project ${target.project}`);
  setInterval(() => {}, 1 << 30);
}
