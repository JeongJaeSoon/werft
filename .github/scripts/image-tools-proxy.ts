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
import {
  type ListedVersion,
  packToolVersions,
  TOOL_ORIGINS,
} from "../../packages/system/src/tools.ts";

const HOLD_DAYS: Record<string, number> = { on: 3, held: 3650 };

const version = (
  tag: string,
  ...[x64, arm64]: [file: string, sha256: string][]
): ListedVersion => {
  const named = (one = ["", ""]) => ({
    file: one[0] ?? "",
    sha256: one[1] ?? "",
  });
  return {
    at: "2026-10-02T02:00:00Z",
    tag,
    files:
      x64 === undefined
        ? {}
        : { "linux-x64": named(x64), "linux-arm64": named(arm64) },
  };
};
/** One of each shape a tool comes in, one without a hash and one not its own. */
const TOOL_VERSIONS = packToolVersions({
  generated_at: "2026-12-01T00:00:00Z",
  tools: {
    node: {
      "22.20.0": version(
        "v22.20.0",
        [
          "node-v22.20.0-linux-x64.tar.gz",
          "eeaccb0378b79406f2208e8b37a62479c70595e20be6b659125eb77dd1ab2a29",
        ],
        [
          "node-v22.20.0-linux-arm64.tar.gz",
          "4181609e03dcb9880e7e5bf956061ecc0503c77a480c6631d868cb1f65a2c7dd",
        ],
      ),
    },
    python: {
      "3.12.12": version(
        "20251014",
        [
          "cpython-3.12.12+20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
          "c74addcd1b033a6e4d60ead3ab47fcc995569027e01d3061c4a934f363c4a0cf",
        ],
        [
          "cpython-3.12.12+20251014-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
          "d2a6c0d4ceea088f635b309a59d5d700a256656423225f96ddfb71d532adb1aa",
        ],
      ),
    },
    ruby: {
      "3.4.7": version(
        "3.4.7",
        [
          "ruby-3.4.7.x86_64_linux.tar.gz",
          "b1bde043ce3cef568f0bdede4d1f05c20443a24d8da3631bb9e96e4c5adeb702",
        ],
        [
          "ruby-3.4.7.arm64_linux.tar.gz",
          "1a1c18ac5fbed00763775d1fa2107b3d7602f9ac7ccb1b6aa166986c7e9fa0a3",
        ],
      ),
    },
    bun: {
      "1.3.1": version(
        "bun-v1.3.1",
        [
          "bun-linux-x64.zip",
          "400824c82bfcc0854365bcada11cf53d7384ecb1e2c3da0e2c0a2c6a527d5629",
        ],
        [
          "bun-linux-aarch64.zip",
          "65666a18439e891e5751b666103fe591a8519f11b66ec4bd8654c5515d4fff8a",
        ],
      ),
    },
    yq: {
      "4.48.1": version(
        "v4.48.1",
        [
          "yq_linux_amd64",
          "99df6047f5b577a9d25f969f7c3823ada3488de2e2115b30a0abb10d9324fd9f",
        ],
        [
          "yq_linux_arm64",
          "0e46b5b926a9e57c526fa2bd8f8e38b7e17fbf6e2403ff1741f3b268e3363a9e",
        ],
      ),
    },
    just: {
      "1.43.0": version(
        "1.43.0",
        [
          "just-1.43.0-x86_64-unknown-linux-musl.tar.gz",
          "a1bc93654f31669fd964ea3011a5e5e9676b9b6f8adcd762606e5140632ea72d",
        ],
        [
          "just-1.43.0-aarch64-unknown-linux-musl.tar.gz",
          "4fcd8310081c32742eb984b1fdd0eee2e5d4d0f1be9629318012d42606ec9b3e",
        ],
      ),
    },
    // The other platform's hash on each.
    actionlint: {
      "1.7.8": version(
        "v1.7.8",
        [
          "actionlint_1.7.8_linux_amd64.tar.gz",
          "4c65dbb2d59b409cdd75d47ffa8fa32af8f0eee573ac510468dc2275c48bf07c",
        ],
        [
          "actionlint_1.7.8_linux_arm64.tar.gz",
          "be92c2652ab7b6d08425428797ceabeb16e31a781c07bc388456b4e592f3e36a",
        ],
      ),
    },
    hugo: { "0.1.0": version("v0.1.0") },
  },
});

const authorizer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/tool-versions") return new Response(TOOL_VERSIONS);
    const asked = (await request.json().catch(() => ({}))) as Record<
      string,
      string
    >;
    if (pathname === "/forward") {
      return Response.json({ decision: "deny", reason: "not_listed" });
    }
    if (pathname !== "/authorize") return new Response(null, { status: 204 });
    const open = { ...PUBLIC_PACKAGE_REGISTRIES, ...TOOL_ORIGINS };
    const registry = open[asked.registry as keyof typeof open];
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
