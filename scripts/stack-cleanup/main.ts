// A test stack's cleanup service (scripts/stack-cleanup/compose.yml). It
// waits, and when compose stops it — `down`, or any stop of the whole stack —
// removes what the scheduler made for this stack outside compose: worker
// containers, worker networks and workspace volumes. A product install never
// runs it: no compose file, chart or quickstart path names this service.
//
// The image's bun runs this one file, mounted read-only; it imports nothing.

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
const INSTALLATION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
// The long-lived demo stack and the werft-fresh machine; as
// scripts/verify/protected.sh.
const PROTECTED = ["20261031-094644-90075", "werft-fresh"];
export const ARMED_FILE = "/tmp/stack-cleanup-armed";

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

function filter(key: "label" | "network", value: string): string {
  return encodeURIComponent(JSON.stringify({ [key]: [value] }));
}

type Container = {
  Id: string;
  Names?: string[];
  Labels?: Record<string, string>;
};
type Network = { Id: string; Name: string };
type Volume = { Name: string };

async function list<T>(docker: DockerCall, path: string): Promise<T[]> {
  const response = await docker("GET", path);
  if (response.status !== 200)
    throw new Error(`GET ${path} answered ${response.status}`);
  return response.body as T[];
}

/**
 * Removes this stack's scheduler-made resources. Returns the names it could
 * not remove; anything it skipped on purpose is logged, not returned.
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

  // A second stack under the same id would have its own proxy; then the
  // installation label no longer names this stack alone.
  const proxies = await list<Container>(
    docker,
    `/containers/json?all=true&filters=${filter("label", `werft.egress-proxy=${installationId}`)}`,
  );
  const foreign = proxies.filter(
    (c) => c.Labels?.[COMPOSE_PROJECT] !== project,
  );
  if (foreign.length > 0) {
    log(
      `removed nothing: installation ${installationId} also serves project(s) ${foreign
        .map((c) => c.Labels?.[COMPOSE_PROJECT] ?? "<none>")
        .join(", ")}`,
    );
    return failed;
  }

  const containers = await list<Container>(
    docker,
    `/containers/json?all=true&filters=${filter("label", `werft.installation=${installationId}`)}`,
  );
  for (const container of containers) {
    const name = container.Names?.[0]?.replace(/^\//, "") ?? container.Id;
    const owner = container.Labels?.[COMPOSE_PROJECT];
    if (owner !== undefined && owner !== project) {
      log(`skipped container ${name}: compose project ${owner}`);
      continue;
    }
    // v: the worker's anonymous volumes go with it.
    await done(
      `container ${name}`,
      docker("DELETE", `/containers/${container.Id}?force=true&v=true`),
    );
  }

  const networks = await list<Network>(
    docker,
    `/networks?filters=${filter("label", `werft.installation=${installationId}`)}`,
  );
  for (const network of networks) {
    // The egress proxy joins every worker network; Docker refuses to remove
    // a network with an endpoint on it.
    const attached = await list<Container>(
      docker,
      `/containers/json?all=true&filters=${filter("network", network.Id)}`,
    );
    for (const container of attached)
      await docker("POST", `/networks/${network.Id}/disconnect`, {
        Container: container.Id,
        Force: true,
      });
    await done(
      `network ${network.Name}`,
      docker("DELETE", `/networks/${network.Id}`),
    );
  }

  const volumes = await docker(
    "GET",
    `/volumes?filters=${filter("label", `${target.volumeNamespace}.installation=${installationId}`)}`,
  );
  if (volumes.status !== 200)
    throw new Error(`GET /volumes answered ${volumes.status}`);
  for (const volume of (volumes.body as { Volumes?: Volume[] }).Volumes ?? [])
    await done(
      `volume ${volume.Name}`,
      docker("DELETE", `/volumes/${encodeURIComponent(volume.Name)}`),
    );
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
    volumeNamespace: process.env.EXECUTION_VOLUME_LABEL_NAMESPACE || "werft",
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
