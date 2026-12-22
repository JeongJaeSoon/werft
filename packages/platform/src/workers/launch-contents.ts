import type { LaunchContents } from "./ports/worker-unit-of-work.ts";

/**
 * What a claim hands the worker, as the launch record keeps it. Names only: a
 * server's URL and token stay out of the record.
 */
export function launchContents(
  binding: {
    readonly restore: unknown;
    readonly workspaceRestore?: unknown;
    readonly repository: unknown;
  },
  extensions: readonly { name: string; digest: string }[] | undefined,
  mcp: readonly { name: string }[],
): LaunchContents {
  return {
    disk:
      (binding.restore ?? binding.workspaceRestore)
        ? "restored"
        : binding.repository
          ? "fresh"
          : "none",
    skills: (extensions ?? []).map(({ name, digest }) => ({ name, digest })),
    mcp_servers: mcp.map((server) => server.name),
  };
}
