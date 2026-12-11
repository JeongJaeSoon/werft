// This command ran from here before it moved to cli/. Docs and charts from
// earlier releases still run this path, until the next release.
import { runCommand } from "../cli/forget-lost-checkpoints.ts";

if (import.meta.main) {
  await runCommand();
}
