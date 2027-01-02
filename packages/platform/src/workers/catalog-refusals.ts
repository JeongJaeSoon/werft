import { githubRefusalStatus } from "@werft-ai/contracts";
import {
  ForgeCredentialError,
  RepositoryReplacedError,
} from "../action/ports/forge.ts";
import { WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

// A catalog that moved since the claim (a setting edited in the console)
// is not followed: the attempt agreed to one endpoint and one repository.
// The proxy is refused rather than pointed somewhere new.
export function moved(what: string): never {
  throw new WorkerGatewayError(
    409,
    "CATALOG_MISMATCH",
    `The ${what} changed in the catalog since this attempt was claimed`,
  );
}

/**
 * A credential that was not issued. Where no App may read the repository the
 * proxy refuses git, so a restore stops and says so instead of asking again
 * for good; anything else may mend by itself.
 */
export function forgeFailed(error: unknown): never {
  if (!(error instanceof ForgeCredentialError && error.noAccess)) {
    forgeUnavailable();
  }
  throw new WorkerGatewayError(
    githubRefusalStatus(null),
    "GITHUB_REFUSED",
    error instanceof RepositoryReplacedError
      ? error.message
      : "No GitHub App may read the repository",
  );
}

export function forgeUnavailable(): never {
  throw new WorkerGatewayError(
    503,
    "BACKEND_UNAVAILABLE",
    "The repository's forge credential could not be issued",
  );
}
