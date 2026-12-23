/**
 * One request to the API server as this Pod's ServiceAccount, for the chart's
 * hook commands: only the scheduler reaches the Kubernetes backend.
 */
export async function kubeRequest(request: {
  method: string;
  path: string;
  contentType?: string;
  body?: string;
}): Promise<Response> {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = process.env.KUBERNETES_SERVICE_PORT;
  if (!host || !port) throw new Error("not running in a cluster");
  const account = "/var/run/secrets/kubernetes.io/serviceaccount";
  const [credential, ca] = await Promise.all([
    Bun.file(`${account}/token`).text(),
    Bun.file(`${account}/ca.crt`).text(),
  ]);
  return fetch(
    `https://${host.includes(":") ? `[${host}]` : host}:${port}${request.path}`,
    {
      method: request.method,
      headers: {
        authorization: `Bearer ${credential.trim()}`,
        ...(request.contentType && { "content-type": request.contentType }),
      },
      body: request.body ?? null,
      tls: { ca },
      signal: AbortSignal.timeout(10_000),
    },
  );
}
