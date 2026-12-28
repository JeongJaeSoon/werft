import {
  auditRetentionRequestSchema,
  auditRetentionResponseSchema,
  auditSlackTextRequestSchema,
  auditSlackTextResponseSchema,
  channelReadingRequestSchema,
  channelReadingResponseSchema,
  githubSetupSkipRequestSchema,
  githubSetupSkipResponseSchema,
  newAgentPackagesRequestSchema,
  newAgentPackagesResponseSchema,
  personalMcpReviewRequestSchema,
  personalMcpReviewResponseSchema,
  publicWebReadRequestSchema,
  publicWebReadResponseSchema,
  renameWorkspaceRequestSchema,
  renameWorkspaceResponseSchema,
  sharedChannelsRequestSchema,
  sharedChannelsResponseSchema,
  slackGuestRequestSchema,
  slackGuestResponseSchema,
  webFetchPreflightRequestSchema,
  webFetchPreflightResponseSchema,
  webSearchRequestSchema,
  webSearchResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import {
  type AuditChatTextSettingStore,
  type AuditRetentionStore,
  type AuthorizationPolicy,
  type ChannelReadingSettingStore,
  type GitHubSetupSkipSettingStore,
  guestUse,
  type NewAgentPackagesSettingStore,
  NOT_FOUND,
  type PersonalMcpReviewSettingStore,
  type PublicWebReadSettingStore,
  SessionServiceError,
  type SharedChannelsSettingStore,
  type SlackGuestSettingStore,
  type WebFetchPreflightSettingStore,
  type WebSearchSettingStore,
  type WorkspaceNameStore,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export interface WorkspaceRouteDeps {
  authorization: AuthorizationPolicy;
  workspaceName: WorkspaceNameStore;
  retention: AuditRetentionStore;
  auditSlackText: AuditChatTextSettingStore;
  slackGuests: SlackGuestSettingStore;
  webFetchPreflight: WebFetchPreflightSettingStore;
  webSearch: WebSearchSettingStore;
  publicWebRead: PublicWebReadSettingStore;
  newAgentPackages: NewAgentPackagesSettingStore;
  githubSetupSkip: GitHubSetupSkipSettingStore;
  channelReading: ChannelReadingSettingStore;
  sharedChannels: SharedChannelsSettingStore;
  personalMcpReview: PersonalMcpReviewSettingStore;
}

export function registerWorkspaceRoutes(
  router: ApiRouter,
  deps: WorkspaceRouteDeps,
) {
  apiRoute(router, "renameWorkspace", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can rename the workspace",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, renameWorkspaceRequestSchema);
    const renamed = await deps.workspaceName.rename({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      name: body.name,
      expectedName: body.expected_name,
    });
    if (renamed.outcome === "not_found") {
      throw NOT_FOUND();
    }
    if (renamed.outcome === "stale") {
      throw new SessionServiceError(
        "VERSION_MISMATCH",
        "The workspace was renamed since its name was read; read it again",
      );
    }
    return jsonWithSchema(context, renameWorkspaceResponseSchema, {
      name: body.name,
      receipt_id: renamed.receiptId,
    });
  });
  apiRoute(router, "setAuditRetention", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    // Principals carry lowercase ids, and the policy compares strings.
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, so a refused caller learns nothing
    // about the request shape and every attempt leaves a decision row.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "audit_retention.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    // The policy holds this to the roles that manage it; the principal
    // check keeps the store's adminUserId a person's.
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only the primary owner can change audit retention",
      );
    }
    const body = await parseJsonBody(context, auditRetentionRequestSchema);
    if (
      !(await deps.retention.setAuditRetentionDays({
        workspaceId,
        adminUserId: principal.id,
        principal: caller,
        days: body.audit_retention_days,
      }))
    ) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, auditRetentionResponseSchema, body);
  });
  apiRoute(router, "setAuditSlackText", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "audit_slack_text.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only the primary owner can change what audit reads hide",
      );
    }
    const body = await parseJsonBody(context, auditSlackTextRequestSchema);
    const receiptId = await deps.auditSlackText.setAuditSlackTextHidden({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      hidden: body.audit_slack_text_hidden,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, auditSlackTextResponseSchema, {
      audit_slack_text_hidden: body.audit_slack_text_hidden,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setSlackGuest", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change the Slack guest setting",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, slackGuestRequestSchema);
    if (body.slack_guest_enabled && !guestUse.open) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "Slack guests cannot use agents in this version, so the setting cannot be turned on",
      );
    }
    if (
      !(await deps.slackGuests.setSlackGuestEnabled({
        workspaceId,
        actorUserId: principal.id,
        enabled: body.slack_guest_enabled,
      }))
    ) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, slackGuestResponseSchema, body);
  });
  apiRoute(router, "setWebFetchPreflight", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change the WebFetch host check",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, webFetchPreflightRequestSchema);
    const receiptId = await deps.webFetchPreflight.setWebFetchPreflight({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.web_fetch_preflight,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, webFetchPreflightResponseSchema, {
      web_fetch_preflight: body.web_fetch_preflight,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setWebSearch", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change web search",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, webSearchRequestSchema);
    const receiptId = await deps.webSearch.setWebSearch({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.web_search,
      domains: body.web_search_domains,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, webSearchResponseSchema, {
      ...body,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setPublicWebRead", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change public web read",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, publicWebReadRequestSchema);
    const receiptId = await deps.publicWebRead.setPublicWebRead({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.public_web_read,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, publicWebReadResponseSchema, {
      ...body,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setNewAgentPackages", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change what new agents start with",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, newAgentPackagesRequestSchema);
    const receiptId = await deps.newAgentPackages.setNewAgentPackages({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.new_agent_packages,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, newAgentPackagesResponseSchema, {
      ...body,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setGitHubSetupSkipped", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change the workspace's first steps",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, githubSetupSkipRequestSchema);
    const receiptId = await deps.githubSetupSkip.setGitHubSetupSkipped({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      skipped: body.github_setup_skipped,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, githubSetupSkipResponseSchema, {
      ...body,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setChannelReading", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change how agents read Slack channels",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const setting = await parseJsonBody(context, channelReadingRequestSchema);
    const receiptId = await deps.channelReading.setChannelReading({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      setting,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, channelReadingResponseSchema, {
      ...setting,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setSharedChannels", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change what agents do in shared Slack channels",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const setting = await parseJsonBody(context, sharedChannelsRequestSchema);
    const receiptId = await deps.sharedChannels.setSharedChannels({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      setting,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, sharedChannelsResponseSchema, {
      ...setting,
      receipt_id: receiptId,
    });
  });
  apiRoute(router, "setPersonalMcpReview", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw NOT_FOUND();
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can change the review of personal connection results",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, personalMcpReviewRequestSchema);
    const receiptId = await deps.personalMcpReview.setReviewAll({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.personal_mcp_review_all,
    });
    if (receiptId === null) {
      throw NOT_FOUND();
    }
    return jsonWithSchema(context, personalMcpReviewResponseSchema, {
      personal_mcp_review_all: body.personal_mcp_review_all,
      receipt_id: receiptId,
    });
  });
}
