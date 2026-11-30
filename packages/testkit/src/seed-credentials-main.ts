import { readFileSync } from "node:fs";

// Sets the stored values of a disposable stack's imported settings rows
// through the console's own credential routes. Runs beside the fake GitHub
// App so a repository gets that App's private key. Values come on stdin and
// the owner's session in SEED_COOKIE, so neither shows in a process listing.
// `githubApps` registers that App as the owner's workspace App of each role
// named, for a stack whose API reaches this fake (MOCK_GITHUB_API_URL).
const env = process.env;
const cookie = env.SEED_COOKIE ?? "";
if (cookie === "")
  throw new Error("SEED_COOKIE must hold the owner's session cookie");
const api = (env.SEED_API_URL ?? "http://api:3000").replace(/\/+$/, "");
const keyFile =
  env.FAKE_GITHUB_APP_KEY_FILE ?? "/var/lib/fake-github/app-key.pem";

type Seed = {
  connections?: Record<string, string>;
  repositories?: string[];
  githubApps?: string[];
};
const seed = JSON.parse(await Bun.stdin.text()) as Seed;

async function send(method: string, path: string, body?: unknown) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      cookie,
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
      "x-requested-with": "werft-web",
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  if (!response.ok) {
    console.error(
      `${method} ${path}: ${response.status} ${await response.text()}`,
    );
    process.exit(1);
  }
  return response;
}

async function set(section: string, id: string, value: string) {
  await send(
    "POST",
    `/v1/installation/settings/${section}/${encodeURIComponent(id)}/credential`,
    { value },
  );
  console.log(`set ${section}/${id}`);
}

for (const [id, value] of Object.entries(seed.connections ?? {}))
  await set("connections", id, value);
if (seed.repositories?.length) {
  const pem = readFileSync(keyFile, "utf8");
  for (const id of seed.repositories) await set("repositories", id, pem);
}
if (seed.githubApps?.length) {
  const pem = readFileSync(keyFile, "utf8");
  const me = (await (await send("GET", "/v1/auth/me")).json()) as {
    workspace: { id: string } | null;
  };
  if (me.workspace === null) throw new Error("the owner has no workspace");
  for (const role of seed.githubApps) {
    // App id 1: the one local-github-main.ts serves.
    await send("PUT", `/v1/workspaces/${me.workspace.id}/github-apps/${role}`, {
      app_id: 1,
      private_key: pem,
    });
    console.log(`registered github-apps/${role}`);
  }
}
