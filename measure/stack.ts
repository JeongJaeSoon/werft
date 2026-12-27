// Writes what the probes need to the file named in $1, which stays on the runner.
const { e2eStack } = await import(`${process.cwd()}/tests/e2e/client.ts`);
const stack = await e2eStack();
await Bun.write(
  Bun.argv[2]!,
  JSON.stringify({ ...stack, project: process.env.E2E_COMPOSE_PROJECT }),
);
export {};
