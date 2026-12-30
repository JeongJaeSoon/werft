import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubDependabotAlert,
} from "@werft-ai/platform";
import { graphqlBaseOf, unexpected } from "./skill-blobs.ts";

const ALERTS = `query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    hasVulnerabilityAlertsEnabled
    vulnerabilityAlerts(first: ${GITHUB_PAGE_ITEMS}, after: $after, states: [OPEN]) {
      pageInfo { hasNextPage endCursor }
      nodes {
        vulnerableRequirements
        securityVulnerability {
          severity package { ecosystem name } firstPatchedVersion { identifier } }
        securityAdvisory { ghsaId summary }
        dependabotUpdate { pullRequest { number state url } }
      } }
  } }`;

type RawAlert = {
  vulnerableRequirements: string | null;
  securityVulnerability: {
    severity: GitHubDependabotAlert["severity"];
    package: { ecosystem: string; name: string };
    firstPatchedVersion: { identifier: string } | null;
  } | null;
  securityAdvisory: { ghsaId: string; summary: string };
  dependabotUpdate: {
    pullRequest: { number: number; state: string; url: string } | null;
  } | null;
};
type RawRepository = {
  hasVulnerabilityAlertsEnabled: boolean;
  vulnerabilityAlerts: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: (RawAlert | null)[];
  } | null;
};

function alertOf(alert: RawAlert | null): GitHubDependabotAlert {
  const flaw = alert?.securityVulnerability;
  // Left out, it would read as fixed.
  if (!flaw) throw unexpected("GitHub did not say what a Dependabot alert is");
  const pullRequest = alert.dependabotUpdate?.pullRequest;
  return {
    ecosystem: flaw.package.ecosystem,
    name: flaw.package.name,
    requirement: alert.vulnerableRequirements,
    severity: flaw.severity,
    fixed: flaw.firstPatchedVersion?.identifier ?? null,
    advisory: {
      id: alert.securityAdvisory.ghsaId,
      summary: alert.securityAdvisory.summary,
    },
    pullRequest:
      pullRequest?.state === "OPEN"
        ? { number: pullRequest.number, url: pullRequest.url }
        : null,
  };
}

/** A repository's Dependabot alerts. It only ever queries: nothing is dismissed or changed. */
export function dependabotAlertsOf(deps: {
  /** One request each, never retried or held back. */
  once: Octokit;
  failed: (what: string, error: unknown) => Error;
  apiBase: string;
  target: { owner: string; repo: string };
  headers: { authorization: string };
}): Pick<GitHubApi, "getDependabotAlerts"> {
  const { once, failed, target, headers } = deps;

  async function pageOf(after: string | null): Promise<RawRepository> {
    const { data: answered } = (await once.request("POST /graphql", {
      baseUrl: graphqlBaseOf(deps.apiBase),
      query: ALERTS,
      variables: { ...target, after },
      headers,
    })) as {
      data: { data?: { repository: RawRepository | null }; errors?: unknown };
    };
    const repository = answered.data?.repository;
    // Part of a list would read as the rest being fixed.
    if (!repository || answered.errors !== undefined) {
      throw unexpected("GitHub did not answer all of the Dependabot alerts");
    }
    return repository;
  }

  return {
    async getDependabotAlerts() {
      try {
        const alerts: GitHubDependabotAlert[] = [];
        const read = new Set<string>();
        let after: string | null = null;
        do {
          const { hasVulnerabilityAlertsEnabled: on, vulnerabilityAlerts } =
            await pageOf(after);
          if (!on) return null;
          if (vulnerabilityAlerts === null) {
            throw unexpected("GitHub answered no Dependabot alerts");
          }
          const { nodes, pageInfo } = vulnerabilityAlerts;
          alerts.push(...nodes.map(alertOf));
          after = null;
          if (pageInfo.hasNextPage) {
            after = pageInfo.endCursor;
            if (!after || read.has(after)) {
              throw unexpected(
                "GitHub did not say where the next Dependabot alerts are",
              );
            }
            read.add(after);
          }
        } while (after !== null);
        return alerts;
      } catch (error) {
        throw failed("Dependabot alerts read", error);
      }
    },
  };
}
