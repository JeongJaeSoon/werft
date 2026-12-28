/**
 * A server whose request fails in a promise nobody waits for, asked once. For
 * a program of its own (tests/error-output.test.ts): the process may end here.
 */
const server = Bun.serve({
  port: 0,
  fetch() {
    void Promise.reject(new Error("in a request"));
    return new Response("ok");
  },
});
await fetch(server.url).catch(() => {});
await Bun.sleep(2_000);
await server.stop(true);
