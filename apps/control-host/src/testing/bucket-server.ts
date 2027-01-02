// Test fixture only: an object store that takes every write.
import { randomBytes } from "node:crypto";

/**
 * The bucket behind `environment`, which names it as a role's own settings
 * do. `failing` is the status it answers every request with instead; `keys`
 * are the writes it took. One that is `holding` reads them back, and has
 * nothing else.
 */
export function bucketServer(holding = false) {
  const keys: string[] = [];
  const state: { failing: number | null } = { failing: null };
  const objects = new Map<string, ArrayBuffer>();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (state.failing !== null) {
        return new Response(null, { status: state.failing });
      }
      const key = new URL(request.url).pathname.replace("/records-bucket/", "");
      const headers = { etag: '"1"' };
      if (request.method === "PUT") {
        keys.push(key);
        objects.set(key, await request.arrayBuffer());
      } else if (holding && key !== "" && request.method !== "DELETE") {
        const held = objects.get(key);
        return new Response(held, { status: held ? 200 : 404, headers });
      }
      return new Response(null, { status: 200, headers });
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
