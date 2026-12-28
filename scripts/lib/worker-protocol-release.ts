/**
 * The worker protocol of a release: the oldest worker in the support window,
 * which the contract test holds the current tree to. Read from the release's
 * tag each time, so nothing has to be refreshed after one.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { must } from "./newest-release.ts";
import {
  type ContractsModule,
  describeProtocol,
  type Protocol,
} from "./worker-protocol-compat.ts";

/** The protocol of `tag`, by the tag's own schemas and its own zod. */
export async function releasedProtocol(
  repo: string,
  tag: string,
): Promise<Protocol> {
  const dir = mkdtempSync(join(tmpdir(), "worker-protocol-"));
  try {
    const tree = join(dir, "tree");
    const tar = join(dir, "tree.tar");
    mkdirSync(tree);
    must("git", ["archive", `--output=${tar}`, `refs/tags/${tag}`], repo);
    must("tar", ["-xf", tar, "-C", tree], dir);
    must(
      "sh",
      [
        join(repo, "scripts/bun-install.sh"),
        "--frozen-lockfile",
        "--ignore-scripts",
        "--filter",
        "@werft-ai/contracts",
      ],
      tree,
    );
    const contracts = join(tree, "packages/contracts");
    return describeProtocol(
      (await import(join(contracts, "src/index.ts"))) as ContractsModule,
      await import(Bun.resolveSync("zod", contracts)),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
