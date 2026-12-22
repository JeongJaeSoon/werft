/** A worker-local repository route. Git uses the loopback URL while the
 * worker, whose memory is protected at startup, holds the attempt's token.
 * Every request still meets the egress proxy's repository authorization. */
export class RepositoryRelay {
  private server: ReturnType<typeof Bun.serve> | undefined;
  private token: string | undefined;
  private stopped = false;

  constructor(private readonly credentialUrl: string) {}

  originFor = (token: string): string => {
    if (this.stopped) throw new Error("The repository relay has stopped");
    this.token = token;
    this.server ??= Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: (request, server) => this.forward(request, server.url),
    });
    this.server.unref();
    return this.server.url.origin;
  };

  stop = (): void => {
    this.stopped = true;
    this.token = undefined;
    void this.server?.stop(true);
  };

  private async forward(request: Request, origin: URL): Promise<Response> {
    const token = this.token;
    if (token === undefined) return new Response(null, { status: 401 });
    const { pathname, search } = new URL(request.url);
    if (pathname !== "/repository" && !pathname.startsWith("/repository/")) {
      return new Response(null, { status: 404 });
    }
    const target = new URL(this.credentialUrl);
    target.pathname = pathname;
    target.search = search;
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      // The credential route uses Host in its LFS download URLs. Point those
      // back here with the bound address, independent of the caller's Host.
      host: origin.host,
    });
    for (const name of [
      "accept",
      "content-encoding",
      "content-length",
      "content-type",
      "git-protocol",
      "range",
    ]) {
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
      for (const name of [
        "accept-ranges",
        "cache-control",
        "content-range",
        "content-type",
        "retry-after",
      ]) {
        const value = response.headers.get(name);
        if (value !== null) answer.set(name, value);
      }
      return new Response(response.body, {
        status: response.status,
        headers: answer,
      });
    } catch {
      return new Response("Repository transport unavailable", { status: 502 });
    }
  }
}
