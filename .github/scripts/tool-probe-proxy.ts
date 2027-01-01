/** The real egress proxy for the measurement: nodejs.org and GitHub release files alone. */
import { main } from "../../apps/egress-proxy/src/main.ts";

const UPSTREAMS: Record<string, string> = {
  node: "https://nodejs.org/dist",
  github: "https://github.com",
};

const authorizer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const asked = (await request.json().catch(() => ({}))) as {
      registry?: string;
    };
    if (pathname === "/forward") {
      return Response.json({ decision: "deny", reason: "not_listed" });
    }
    if (pathname !== "/authorize") return new Response(null, { status: 204 });
    return Response.json({
      session_id: "tool-probe",
      attempt_id: "tool-probe",
      upstream: {
        url: UPSTREAMS[asked.registry ?? ""],
        headers: [],
        allow: "public_https",
      },
      redirect_hosts: ["release-assets.githubusercontent.com:443"],
    });
  },
});

await main({
  EGRESS_AUTHORIZER_TOKEN: crypto.randomUUID() + crypto.randomUUID(),
  EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
  LOG_LEVEL: "info",
  WORKER_GATEWAY_URL: "http://gateway.example.invalid:3200",
});
