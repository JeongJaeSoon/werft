/** The runtime a session is pinned to, or null when its spec names none. */
export function specRuntime(session: {
  runtimeSpec: Record<string, unknown> | null;
}): { kind: string; version: string } | null {
  const runtime = session.runtimeSpec?.runtime as
    | { kind?: unknown; version?: unknown }
    | undefined;
  return typeof runtime?.kind === "string" &&
    typeof runtime.version === "string"
    ? { kind: runtime.kind, version: runtime.version }
    : null;
}

export function describeSpecRuntime(session: {
  runtimeSpec: Record<string, unknown> | null;
}): string {
  const runtime = specRuntime(session);
  return runtime === null ? "(none)" : `${runtime.kind} ${runtime.version}`;
}
