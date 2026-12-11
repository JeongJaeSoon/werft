// This command ran from here before it moved to cli/. Docs and charts from
// earlier releases still run this path, until the next release.
import { runCommand } from "../cli/private-channel-sessions.ts";

if (import.meta.main) {
  await runCommand();
}
