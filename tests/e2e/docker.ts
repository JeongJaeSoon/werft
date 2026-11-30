/**
 * Test scaffolding for the steps no public HTTP call causes: a lost volume,
 * a stopped database. Never a way to read or change what a session did.
 */
export function docker(...args: string[]) {
  return dockerWith({}, ...args);
}

/**
 * `docker` with `stdin` piped in and `env` added to the CLI's own, which
 * `exec -e NAME` passes on by name, out of every argument.
 */
export async function dockerWith(
  { stdin, env }: { stdin?: string; env?: Record<string, string> },
  ...args: string[]
) {
  const child = Bun.spawn(["docker", ...args], {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, stdout, stderr };
}
