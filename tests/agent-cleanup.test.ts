import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deleteMadeAgents, e2eStack } from "./e2e/client.ts";

/** A tool that makes an agent deletes it, so no stack keeps it after the run. */
const agents = new Map<string, { slug: string; active_release_id?: string }>();

/** The control API as far as a stack setup and its cleanup call it. */
function answer(method: string, pathname: string, body: unknown): Response {
  const route = `${method} ${pathname}`;
  if (route === "POST /v1/auth/login") {
    return new Response("{}", {
      headers: { "set-cookie": "__Host-werft_session=owner; Path=/" },
    });
  }
  if (route === "GET /v1/connections") {
    return Response.json({ items: [{ id: "fake", models: ["model"] }] });
  }
  if (route === "GET /v1/agents") {
    return Response.json({
      items: [...agents].map(([id, agent]) => ({ id, ...agent })),
    });
  }
  if (route === "GET /v1/auth/me") {
    return Response.json({ user: { id: crypto.randomUUID() } });
  }
  if (route === "POST /v1/teams") {
    return Response.json(
      { team: { id: crypto.randomUUID() } },
      { status: 201 },
    );
  }
  if (route === "POST /v1/agents") {
    const { slug } = body as { slug: string };
    const id = crypto.randomUUID();
    agents.set(id, { slug });
    return Response.json(
      { agent: { id, activation_revision: 0 }, versions: [{ id: "v1" }] },
      { status: 201 },
    );
  }
  if (route === "POST /v1/api-keys") {
    return Response.json({ secret: crypto.randomUUID() }, { status: 201 });
  }
  if (method === "DELETE") {
    const known = agents.delete(pathname.split("/").at(-1) ?? "");
    return Response.json({}, { status: known ? 200 : 404 });
  }
  return Response.json({ release: { id: "release" } });
}

const realFetch = globalThis.fetch;

const ENV = {
  E2E_API_URL: "http://stack.test",
  E2E_API_KEY: crypto.randomUUID(),
  E2E_OWNER_SECRET: crypto.randomUUID(),
};
const before = Object.keys(ENV).map((name) => [name, process.env[name]]);

beforeAll(() => {
  Object.assign(process.env, ENV);
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    answer(
      init?.method ?? "GET",
      new URL(input).pathname,
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    )) as unknown as typeof fetch;
});

afterAll(() => {
  for (const [name = "", value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = realFetch;
});

test("the agents a stack setup makes are gone once the run deletes them, and one it found stays", async () => {
  const found = crypto.randomUUID();
  // The stack's agent is there from an earlier run; the one without a
  // repository is not, so this setup makes it.
  agents.set(found, { slug: "e2e-fake", active_release_id: "release" });

  await e2eStack({ needsMessages: false, connectionId: "fake" });
  expect(agents.size).toBe(2);

  await deleteMadeAgents();
  expect([...agents.keys()]).toEqual([found]);
});

describe("every tool that makes an agent cleans up", () => {
  const root = join(import.meta.dir, "..");
  const sources = [
    ...new Bun.Glob("{tests,scripts}/**/*.{ts,mjs}").scanSync(root),
  ]
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => [file, readFileSync(join(root, file), "utf8")] as const);

  test("a suite that makes one deletes it in an afterAll", () => {
    const suites = sources.filter(
      ([file, text]) =>
        /\.(e2e|conformance)\.ts$/.test(file) &&
        /\b(e2eStack|pushAgent|deleteAtEnd)\(/.test(text),
    );
    expect(suites.length).toBeGreaterThan(10);
    expect(
      suites
        .filter(([, text]) => !text.includes("afterAll(deleteMadeAgents)"))
        .map(([file]) => file),
    ).toEqual([]);
  });

  test("a file that posts an agent records it for deletion", () => {
    const makers = sources.filter(([, text]) =>
      /["']\/v1\/agents["'],/.test(text),
    );
    expect(makers.map(([file]) => file)).toContain("scripts/seat-load/main.ts");
    expect(
      makers
        .filter(
          ([, text]) =>
            !/deleteAtEnd\(|v1\/agents\/\$\{agentId\}`, \{ method: "DELETE"/.test(
              text,
            ),
        )
        .map(([file]) => file),
    ).toEqual([]);
    const seatLoad = makers.find(([file]) => file.includes("seat-load"));
    expect(seatLoad?.[1]).toContain("await deleteMadeAgents();");
  });
});
