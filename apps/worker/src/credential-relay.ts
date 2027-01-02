import {
  type RelayFailed,
  type RelayWarn,
  relayedBody,
  relayFailed,
} from "./relay-answer.ts";

type Route = "repository" | "packages";

const REQUEST_HEADERS = [
  "accept",
  "content-encoding",
  "content-length",
  "content-type",
  "git-protocol",
  "if-modified-since",
  "if-none-match",
  "range",
  // The proxy fits npm's package document to Bun by it.
  "user-agent",
];
const RESPONSE_HEADERS = [
  "accept-ranges",
  "cache-control",
  "content-range",
  "content-type",
  // Bundler checks an index file against these.
  "digest",
  "etag",
  "last-modified",
  "repr-digest",
  "retry-after",
  "vary",
  "x-werft-refusal",
];

/**
 * The same one in every worker, where nothing holds it: cargo and uv keep what
 * they download by the address it came from, and a session finds what was
 * downloaded while its repository was prepared only under the same one.
 */
const RELAY_PORT = 41_729;

/** The worker-local end of the egress proxy's repository and packages routes.
 * Git and the package managers use the loopback URL while the worker, whose
 * memory is protected at startup, holds the attempt's tokens. Every request
 * still meets the egress proxy's own authorization. */
export class CredentialRelay {
  private server: ReturnType<typeof Bun.serve> | undefined;
  private tokens: Partial<Record<Route, string>> = {};
  private stopped = false;
  private readonly failed: RelayFailed;

  constructor(
    private readonly credentialUrl: string,
    warn?: RelayWarn,
    /** Told the name of each PyPI file before its bytes are passed on. */
    private readonly pypiFile: (name: string) => Promise<void> = async () => {},
  ) {
    this.failed = relayFailed("credential", warn);
  }

  originFor = (token: string): string => this.open("repository", token);

  packagesOriginFor = (token: string): string => this.open("packages", token);

  stop = (): void => {
    this.stopped = true;
    this.tokens = {};
    void this.server?.stop(true);
  };

  private open(route: Route, token: string): string {
    if (this.stopped) throw new Error("The credential relay has stopped");
    this.tokens[route] = token;
    this.server ??= this.listen();
    this.server.unref();
    return this.server.url.origin;
  }

  private listen() {
    const on = (port: number) =>
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        idleTimeout: 0,
        // A push may be of any size and is passed on as it is read.
        maxRequestBodySize: Number.MAX_SAFE_INTEGER,
        fetch: (request, server) => this.forward(request, server.url),
        error: (error) => {
          this.failed("before_answer", error);
          return unavailable();
        },
      });
    try {
      return on(RELAY_PORT);
    } catch {
      return on(0);
    }
  }

  private async forward(request: Request, origin: URL): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    const route = /^\/(repository|packages)(?:\/|$)/.exec(pathname)?.[1] as
      | Route
      | undefined;
    if (
      route === undefined ||
      (route === "packages" && !["GET", "HEAD"].includes(request.method))
    ) {
      return new Response(null, { status: 404 });
    }
    const token = this.tokens[route];
    if (token === undefined) return new Response(null, { status: 401 });
    const target = new URL(this.credentialUrl);
    target.pathname = pathname;
    target.search = search;
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      // The credential route uses Host in its LFS download URLs. Point those
      // back here with the bound address, independent of the caller's Host.
      host: origin.host,
    });
    for (const name of REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    try {
      const response = await fetch(target, {
        method: request.method,
        headers,
        body: request.body,
        redirect: "error",
        signal: request.signal,
      });
      const answer = new Headers();
      for (const name of RESPONSE_HEADERS) {
        const value = response.headers.get(name);
        if (value !== null) answer.set(name, value);
      }
      if (
        response.ok &&
        request.method === "GET" &&
        pathname.startsWith("/packages/pypi-files/")
      ) {
        await this.pypiFile(pathname.slice(pathname.lastIndexOf("/") + 1));
      }
      return new Response(
        relayedBody(response.body, request.signal, this.failed),
        { status: response.status, headers: answer },
      );
    } catch (error) {
      if (!request.signal.aborted) this.failed("before_answer", error);
      return unavailable();
    }
  }
}

/** No refusal: the same request may be sent again. */
const unavailable = () =>
  new Response("Egress transport unavailable", { status: 503 });
