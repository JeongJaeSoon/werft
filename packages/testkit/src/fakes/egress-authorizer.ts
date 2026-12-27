/** One request the fake read, `n` which it is from 1. */
export type FakeAuthorizerRequest = {
  path: string;
  headers: Headers;
  body: string;
  n: number;
};

/**
 * The egress authorizer over HTTP, as the egress proxy's tests need it: each
 * request's body is kept, and answered by `answer`. A promise that never
 * settles is an authorizer that takes a request and says nothing.
 */
export function startFakeEgressAuthorizer(
  answer: (request: FakeAuthorizerRequest) => Response | Promise<Response>,
): { url: string; bodies: string[]; stop(): void } {
  const bodies: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.text();
      bodies.push(body);
      return answer({
        path: new URL(request.url).pathname,
        headers: request.headers,
        body,
        n: bodies.length,
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    bodies,
    stop: () => void server.stop(true),
  };
}
