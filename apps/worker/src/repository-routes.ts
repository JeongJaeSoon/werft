import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import type { Remote } from "./git-environment.ts";
import { routed, splitSecret } from "./workspace.ts";

/**
 * The engine's user-level git configuration (`$HOME/.config/git/config`).
 * Git reads `~/.gitconfig` after it, and a `git config --global` the session
 * runs writes there only when that file exists, so it is made empty if
 * missing: otherwise the session's own settings would land here and go
 * with the next claim's routes.
 */
export const REPOSITORY_ROUTES_FILE = ".config/git/config";
const USER_GIT_CONFIG = ".gitconfig";
// The one segment the proxy's repository route takes as an id.
const ROUTE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type Routed = {
  id: string;
  url: URL;
  access: NonNullable<NonNullable<WorkspaceDescriptor["repository"]>["access"]>;
};

/**
 * The session's repositories the proxy's repository route serves: the
 * session's own and each one attached, by catalog id.
 */
function routedRepositories(workspace: WorkspaceDescriptor): Routed[] {
  const listed = [
    ...(workspace.repository === null ? [] : [workspace.repository]),
    ...(workspace.additional_repositories ?? []),
  ];
  const listing: Routed[] = [];
  for (const repository of listed) {
    if (
      repository.id === null ||
      repository.access === undefined ||
      !ROUTE_ID.test(repository.id)
    ) {
      continue;
    }
    const url = URL.parse(repository.url);
    if (
      url === null ||
      (url.protocol !== "https:" && url.protocol !== "http:")
    ) {
      continue;
    }
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    listing.push({ id: repository.id, url, access: repository.access });
  }
  return listing;
}

/** `https://host/owner/repo`, whichever way the catalog spelled the end. */
function bareUrl(url: URL): string {
  return url.href.replace(/\/+$/, "").replace(/\.git$/, "");
}

function quoted(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Sends every fetch of one of the session's repositories through the proxy's
 * repository route, so a submodule, a git URL dependency, a private Go module
 * and Git LFS reach it through the worker-local relay, like its own clone.
 * Each URL maps two ways, `.git` and bare, both onto `<id>/.git`: Git LFS
 * then puts its endpoint under that path whatever the id ends in. A URL that
 * only starts like a bare one (`…/repo-x`) comes out as a path no route has,
 * rather than as another id. Null when there is nothing to route.
 */
export function repositoryRoutesConfig(
  relayOrigin: string,
  workspace: WorkspaceDescriptor,
): string | null {
  const routed = routedRepositories(workspace);
  if (routed.length === 0) return null;
  const base = `${relayOrigin}/repository`;
  const lines: string[] = [];
  for (const { id, url } of routed) {
    const bare = bareUrl(url);
    lines.push(
      `[url ${quoted(`${base}/${id}/.git`)}]`,
      `\tinsteadOf = ${quoted(`${bare}.git`)}`,
      `[url ${quoted(`${base}/${id}/.git/`)}]`,
      `\tinsteadOf = ${quoted(bare)}`,
      `\tinsteadOf = ${quoted(`${bare}/`)}`,
    );
  }
  return [...lines, ""].join("\n");
}

/**
 * How the worker's own git reaches `address` when it is one of the session's
 * repositories: by the route the config above gives the session's git, taken
 * from the claim and not from that file, which the session can write.
 */
export function attachedRemote(
  address: string,
  workspace: WorkspaceDescriptor,
  transport: ((token: string) => string) | null,
): Remote | undefined {
  const url = URL.parse(address);
  if (url === null) return undefined;
  const found = routedRepositories(workspace).find(
    (one) => bareUrl(one.url) === bareUrl(url),
  );
  if (found === undefined) return undefined;
  const { route, ...remote } = routed(
    splitSecret(address),
    found.access,
    transport,
    found.id,
  );
  return { ...remote, ...(route && { route: `${route}/.git` }) };
}

/**
 * The Go module paths of the session's github.com repositories, for
 * `GOPRIVATE`: fetched with git through the route above rather than from the
 * module proxy and checked against no checksum database, neither of which
 * can see a private repository. Other hosts are left out: Go finds their
 * VCS with an HTTPS `?go-get=1` request that the route does not serve.
 */
export function goPrivateModules(workspace: WorkspaceDescriptor): string[] {
  return routedRepositories(workspace)
    .filter(({ url }) => url.protocol === "https:" && url.host === "github.com")
    .map(({ url }) => bareUrl(url).slice("https://".length));
}

/**
 * Writes this claim's repository routes, replacing config from older workers
 * that included an authorization header. True when routes were written.
 */
export async function writeRepositoryRoutes(
  home: string,
  relayOrigin: string | null,
  workspace: WorkspaceDescriptor,
): Promise<boolean> {
  const path = join(home, REPOSITORY_ROUTES_FILE);
  const content =
    relayOrigin === null
      ? null
      : repositoryRoutesConfig(relayOrigin, workspace);
  if (content === null) {
    await rm(path, { force: true });
    return false;
  }
  await mkdir(dirname(path), { recursive: true });
  // Appending nothing creates it when missing and leaves it alone otherwise.
  await writeFile(join(home, USER_GIT_CONFIG), "", { flag: "a" });
  const staged = `${path}.${process.pid}.tmp`;
  await writeFile(staged, content, { mode: 0o600 });
  await rename(staged, path);
  return true;
}
