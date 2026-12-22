const MCP = /^mcp__(.+?)__(.+)$/;

/** An MCP tool as "server · tool"; any other name as it is. */
export function toolLabel(name: string): string {
  const mcp = MCP.exec(name);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : name;
}

// The input field that says what a call worked on, in the order tried.
const TARGET_KEYS = [
  "file_path",
  "notebook_path",
  "command",
  "pattern",
  "url",
  "query",
  "path",
] as const;

/**
 * What a call worked on, from its input: a path, a command, a search. Grep
 * and Glob add the path searched. Undefined when no known field is a string.
 */
export function toolTarget(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const fields = input as Record<string, unknown>;
  const key = TARGET_KEYS.find(
    (name) => typeof fields[name] === "string" && fields[name] !== "",
  );
  if (key === undefined) return undefined;
  const value = (fields[key] as string).replace(/\s+/g, " ").trim();
  return key === "pattern" && typeof fields.path === "string" && fields.path
    ? `${value} ${fields.path}`
    : value;
}
