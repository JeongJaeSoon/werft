/**
 * The control API as far as a tool that makes agents calls it, from signing in
 * to deleting them. It keeps the agents it was asked to make, so a test can see
 * which are left.
 */
export function createFakeControlApi(
  options: {
    /** Answers every settings save with this error status. */
    settingsStatus?: number;
    /** Answers every agent delete with this error status, deleting nothing. */
    deleteStatus?: number;
    /** The execution slots `GET /v1/limits` reports. */
    slots?: number;
  } = {},
) {
  const agents = new Map<
    string,
    { slug: string; active_settings_id?: string }
  >();
  const requests: string[] = [];
  const made = (id: string) => ({
    agent: { id, activation_revision: 0 },
    versions: [{ id: "version" }],
  });
  const refused = (status: number) =>
    Response.json({ error: { message: "refused" } }, { status });
  const created = (body: unknown) => Response.json(body, { status: 201 });

  const routes: Record<
    string,
    (id: string, request: Request) => Response | Promise<Response>
  > = {
    "POST /v1/auth/login": () =>
      new Response("{}", {
        headers: { "set-cookie": "__Host-werft_session=owner; Path=/" },
      }),
    "GET /v1/auth/me": () =>
      Response.json({ user: { id: "user" }, workspace: { id: "workspace" } }),
    "GET /v1/connections": () =>
      Response.json({ items: [{ id: "fake", models: ["model"] }] }),
    "GET /v1/limits": () =>
      Response.json({
        limits: { execution_slot_limit: options.slots },
        usage: { execution_slots_used: 0 },
      }),
    "POST /v1/teams": () => created({ team: { id: "team" } }),
    "POST /v1/teams/:id/members": () => Response.json({}),
    "GET /v1/agents": () =>
      Response.json({
        items: [...agents].map(([id, agent]) => ({ id, ...agent })),
      }),
    "POST /v1/agents": async (_, request) => {
      const { slug } = (await request.json()) as { slug: string };
      const id = crypto.randomUUID();
      agents.set(id, { slug });
      return created(made(id));
    },
    "GET /v1/agents/:id": (id) => Response.json(made(id)),
    "DELETE /v1/agents/:id": (id) =>
      options.deleteStatus
        ? refused(options.deleteStatus)
        : Response.json({}, { status: agents.delete(id) ? 200 : 404 }),
    "PUT /v1/agents/:id/budget-limit": () => Response.json({}),
    "POST /v1/agents/:id/settings": () =>
      options.settingsStatus
        ? refused(options.settingsStatus)
        : Response.json({ settings: { id: "settings" } }),
    "POST /v1/agents/:id/activate": () => Response.json({}),
    "POST /v1/api-keys": () => created({ secret: crypto.randomUUID() }),
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      const exact = `${request.method} ${pathname}`;
      requests.push(exact);
      const [, , collection, id = ""] = pathname.split("/");
      // `/v1/auth/login` is its own route; an id elsewhere reads as `:id`.
      const shaped = exact.replace(
        `/${collection}/${id}`,
        `/${collection}/:id`,
      );
      const route = routes[exact] ?? routes[shaped];
      return route?.(id, request) ?? refused(404);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    agents,
    requests,
    stop: () => server.stop(true),
  };
}
