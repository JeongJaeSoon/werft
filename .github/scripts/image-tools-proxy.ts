/**
 * The way out for image-tools.sh's session container: the real egress proxy,
 * with an authorizer that opens the public package registries and nothing
 * else. Runs in the worker image with the checkout's apps/egress-proxy
 * mounted; the packages it imports are the image's.
 *
 * The packages token says which agent asks: `on`, `held` (every release is
 * younger than the hold), or anything else, whose downloads are off.
 */
import { main } from "../../apps/egress-proxy/src/main.ts";
import { PUBLIC_PACKAGE_REGISTRIES } from "../../packages/platform/src/workers/package-registries.ts";

const HOLD_DAYS: Record<string, number> = { on: 3, held: 3650 };

const authorizer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const asked = (await request.json().catch(() => ({}))) as Record<
      string,
      string
    >;
    if (pathname === "/forward") {
      return Response.json({ decision: "deny", reason: "not_listed" });
    }
    if (pathname !== "/authorize") return new Response(null, { status: 204 });
    const registry =
      PUBLIC_PACKAGE_REGISTRIES[
        asked.registry as keyof typeof PUBLIC_PACKAGE_REGISTRIES
      ];
    const days = HOLD_DAYS[asked.token ?? ""];
    if (
      asked.purpose !== "packages" ||
      registry === undefined ||
      days === undefined
    ) {
      return Response.json(
        {
          code: "FORBIDDEN",
          message: "off",
          details: { reason_code: "packages_off" },
        },
        { status: 403 },
      );
    }
    return Response.json({
      session_id: "image-tools",
      attempt_id: "image-tools",
      upstream: { url: registry, headers: [], allow: "public_https" },
      min_release_age_days: days,
    });
  },
});

await main({
  EGRESS_AUTHORIZER_TOKEN: crypto.randomUUID() + crypto.randomUUID(),
  EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
  LOG_LEVEL: "info",
  WORKER_GATEWAY_URL: "http://gateway.example.invalid:3200",
});
