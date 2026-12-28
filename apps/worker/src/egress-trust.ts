import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import { loggedMessageOf } from "./message-of.ts";

/**
 * The bundle the worker image's ca-certificates installs. Read, never
 * written: the image's root filesystem is read-only.
 */
export const SYSTEM_ROOTS_PATH = "/etc/ssl/certs/ca-certificates.crt";

/** Where the claim's authorities are written for the engine's tools. */
export type EgressTrustFiles = {
  /**
   * The authorities alone, for `NODE_EXTRA_CA_CERTS`, which adds to the
   * roots the runtime already has.
   */
  authorities: string;
  /**
   * The system roots, then the authorities: for the variables that replace
   * a tool's roots, so a site reached through a plain tunnel still verifies.
   */
  bundle: string;
};

type Warn = (message: string, fields: Record<string, unknown>) => void;

const withNewline = (text: string) =>
  text.endsWith("\n") ? text : `${text}\n`;

/**
 * The claim's `egress_trust` in two files under `home`, rewritten at every
 * claim. A claim that hands none, or files that cannot be written, leave the
 * engine without them: its tools then fail at an inspected address rather
 * than pass it unchecked.
 */
export async function writeEgressTrust(
  home: string,
  claim: Pick<BootstrapClaimResponse, "attempt_id" | "egress_trust">,
  warn: Warn,
  systemRoots: string = SYSTEM_ROOTS_PATH,
): Promise<EgressTrustFiles | undefined> {
  const trust = claim.egress_trust;
  if (trust === undefined) return undefined;
  const authorities = trust.certificates
    .map((certificate) => withNewline(certificate.pem))
    .join("");
  const directory = join(home, ".werft", "egress-trust");
  const files = {
    authorities: join(directory, "authorities.pem"),
    bundle: join(directory, "bundle.pem"),
  };
  try {
    // Outside the image (a development run) there is no Debian bundle; the
    // runtime's own roots stand in.
    const roots = await readFile(systemRoots, "utf8").catch(() =>
      rootCertificates.join("\n"),
    );
    await mkdir(directory, { recursive: true });
    await writeFile(files.authorities, authorities);
    await writeFile(files.bundle, withNewline(roots) + authorities);
  } catch (error) {
    warn("worker.egress_trust.unwritten", {
      attempt_id: claim.attempt_id,
      reason: loggedMessageOf(error),
    });
    return undefined;
  }
  return files;
}
