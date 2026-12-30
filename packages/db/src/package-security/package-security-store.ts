import type { PackageSecurityStore } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { readPackageAlerts, resolvePackageAlert } from "./alerts.ts";
import { allowPackage, endPackageAllowance } from "./allowances.ts";
import { listPackageBlocks, readPackageBlock } from "./block-list.ts";
import { askDependabotReads } from "./dependabot-reads.ts";
import { listPackageInstalls, readPackageInstall } from "./install-list.ts";
import type { PackageSecurityParts } from "./package-sessions.ts";
import {
  claimUpdate,
  readAutomaticUpdates,
  readRepositoryUpdates,
  recordUpdateSession,
  releaseUpdate,
  updateUnderWay,
} from "./repository-updates.ts";

/** What the package security screen reads and changes. */
export const createPackageSecurityStoreWith = (
  db: Database,
  parts: PackageSecurityParts,
): PackageSecurityStore => ({
  updates: (query) => readRepositoryUpdates(db, query, parts),
  askDependabotReads: (workspaceId) => askDependabotReads(db, workspaceId),
  automaticUpdates: (workspaceId, repositoryId) =>
    readAutomaticUpdates(db, workspaceId, repositoryId, parts),
  updateUnderWay: (workspaceId, repositoryId) =>
    updateUnderWay(db, workspaceId, repositoryId),
  claimUpdate: (workspaceId, repositoryId) =>
    claimUpdate(db, workspaceId, repositoryId),
  releaseUpdate: (workspaceId, repositoryId) =>
    releaseUpdate(db, workspaceId, repositoryId),
  startedUpdate: (sessionId, repositoryId) =>
    recordUpdateSession(db, sessionId, repositoryId),
  alerts: (reader) => readPackageAlerts(db, reader, parts),
  resolveAlert: (input) => resolvePackageAlert(db, input),
  blocks: (query) => listPackageBlocks(db, query),
  block: (query) => readPackageBlock(db, query, parts),
  installs: (query) => listPackageInstalls(db, query),
  install: (query) => readPackageInstall(db, query, parts),
  allow: (input) => allowPackage(db, input),
  endAllowance: (input) => endPackageAllowance(db, input),
});
