export type FakePackageFile = {
  body: string | Uint8Array<ArrayBuffer>;
  type?: string;
  headers?: Record<string, string>;
  status?: number;
};

/**
 * Package registries as files by path, and what each request carried. A HEAD
 * and a 304 are answered as a registry does; an unknown path is a 404. A file
 * given as a function answers for itself.
 */
export function startFakePackageRegistry(
  files: Record<string, FakePackageFile | ((request: Request) => Response)>,
): {
  port: number;
  requests: Array<{ method: string; path: string; headers: Headers }>;
  stop(): void;
} {
  const requests: Array<{ method: string; path: string; headers: Headers }> =
    [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      requests.push({ method: request.method, path, headers: request.headers });
      const file = files[path];
      if (file === undefined) return new Response("no file", { status: 404 });
      if (typeof file === "function") return file(request);
      const headers = {
        "content-type": file.type ?? "application/octet-stream",
        ...file.headers,
      };
      const etag = file.headers?.etag;
      return etag !== undefined && request.headers.get("if-none-match") === etag
        ? new Response(null, { status: 304, headers })
        : new Response(file.body, { status: file.status ?? 200, headers });
    },
  });
  return {
    port: server.port ?? 0,
    requests,
    stop: () => void server.stop(true),
  };
}
