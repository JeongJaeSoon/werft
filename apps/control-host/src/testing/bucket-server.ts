// Test fixture only: an object store that takes every write.
import { randomBytes } from "node:crypto";

/**
 * The bucket behind `environment`, which names it as a role's own settings
 * do. `failing` is the status it answers every request with instead; `keys`
 * are the writes it took.
 */
export function bucketServer() {
  const keys: string[] = [];
  const state: { failing: number | null } = { failing: null };
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      if (state.failing !== null) {
        return new Response(null, { status: state.failing });
      }
      if (request.method === "PUT") {
        const { pathname } = new URL(request.url);
        keys.push(pathname.replace("/records-bucket/", ""));
      }
      return new Response(null, { status: 200, headers: { etag: '"1"' } });
    },
  });
  return {
    keys,
    state,
    environment: {
      AWS_ACCESS_KEY_ID: randomBytes(10).toString("hex"),
      AWS_SECRET_ACCESS_KEY: randomBytes(20).toString("hex"),
      AWS_ENDPOINT_URL: `http://127.0.0.1:${server.port}`,
      AWS_REGION: "ap-northeast-1",
      S3_BUCKET: "records-bucket",
    },
    stop: () => server.stop(true),
  };
}
