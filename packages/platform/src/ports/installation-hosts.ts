/**
 * Why the installation's own hosts are not known, where the cause is one a
 * person can act on: the database would not run the function that reads
 * its server's addresses, or what it read could not be made out.
 */
export type InstallationHostsCause =
  | "database_function_refused"
  | "database_addresses_unreadable";

/**
 * The clause a refusal opens with when the installation's hosts are not
 * known; `pending` for a public endpoint that waits for them as well.
 */
export function installationHostsUnknown(
  cause: InstallationHostsCause | undefined,
  pending = false,
): string {
  const told = unknownClause(cause);
  return pending
    ? `${told}, and until they can a public address waits too, as it may be one of them`
    : told;
}

/**
 * When asking again is worth it while the installation's hosts are not
 * known: a second on where nothing names a cause, as a component that is
 * starting or restarting says its addresses within about that. With a
 * cause a person must act on, asking again changes nothing: undefined.
 */
export function installationHostsRetry(
  cause: InstallationHostsCause | undefined,
): { afterSeconds: number } | undefined {
  return cause === undefined ? { afterSeconds: 1 } : undefined;
}

function unknownClause(cause: InstallationHostsCause | undefined): string {
  if (cause === "database_function_refused") {
    return "this installation's own addresses cannot be told: the database function that reads the database server's addresses was refused, as its owner may not read server files or this role may not run it";
  }
  if (cause === "database_addresses_unreadable") {
    return "this installation's own addresses cannot be told: the database server's addresses could not be read";
  }
  return "this installation's own addresses could not be told just now";
}
