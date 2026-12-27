import { createRoute, OpenAPIHono, type RouteConfig } from "@hono/zod-openapi";
import {
  API_KEY_APPLY_GRACE_DAYS,
  type ApiErrorCode,
  acceptInviteRequestSchema,
  acceptInviteResponseSchema,
  achievementCategoryChangeResponseSchema,
  achievementCategoryParamsSchema,
  achievementJudgeChangeResponseSchema,
  achievementJudgeRequestSchema,
  achievementJudgeResponseSchema,
  achievementParamsSchema,
  achievementRuleChangeResponseSchema,
  achievementRuleFamilyParamsSchema,
  achievementRuleRequestSchema,
  achievementTypeChangeResponseSchema,
  achievementTypeParamsSchema,
  activateAgentRequestSchema,
  activateAgentResponseSchema,
  addAgentAdminRequestSchema,
  addTeamMemberRequestSchema,
  adminClosePullRequestsRequestSchema,
  adminClosePullRequestsResponseSchema,
  adminRestoreSessionExecutionResponseSchema,
  adminRevokeSessionExecutionResponseSchema,
  adminSessionExecutionRequestSchema,
  adminTerminateSessionRequestSchema,
  agentAdminChangeResponseSchema,
  agentAdminParamsSchema,
  agentAdminsViewSchema,
  agentApiConnectionParamsSchema,
  agentBudgetLimitResponseSchema,
  agentCallerLimitsSchema,
  agentChannelSearchRequestSchema,
  agentChannelSearchSchema,
  agentDetailSchema,
  agentDmSettingsSchema,
  agentEmergencyStopPreviewSchema,
  agentEmergencyStopRequestSchema,
  agentEmergencyStopResponseSchema,
  agentGitHubActivityResponseSchema,
  agentGitHubResponseSchema,
  agentIdentityParamsSchema,
  agentIdParamsSchema,
  agentMcpConnectionResponseSchema,
  agentMemoryAccessResponseSchema,
  agentProactiveSchema,
  agentPublicWebReadSchema,
  agentPullRequestResponseSchema,
  agentSkillListSchema,
  agentSkillParamsSchema,
  agentUsageSchema,
  agentWebSearchRequestSchema,
  agentWebSearchSchema,
  agentWorkspaceMcpServerListSchema,
  agentWorkspaceMcpToolsParamsSchema,
  apiConnectionParamsSchema,
  apiErrorResponseSchema,
  apiKeyIdParamsSchema,
  apiRootResponseSchema,
  applyCredentialLifetimesResponseSchema,
  assignOwnerlessAgentAdminResponseSchema,
  auditExportLineSchema,
  auditedConversationParamsSchema,
  auditReadRequestSchema,
  auditReadResponseSchema,
  auditRetentionRequestSchema,
  auditRetentionResponseSchema,
  auditSlackTextRequestSchema,
  auditSlackTextResponseSchema,
  auditTargetsQuerySchema,
  auditToolCallsRequestSchema,
  auditToolCallsResponseSchema,
  authMeResponseSchema,
  BOT_SCOPES,
  bootstrapRequestSchema,
  bootstrapResponseSchema,
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  channelReadingRequestSchema,
  channelReadingResponseSchema,
  checkSkillRepositoryResponseSchema,
  closeLostCheckpointNoticesRequestSchema,
  closeSessionRequestSchema,
  commentPullRequestRequestSchema,
  commentPullRequestResponseSchema,
  completeGitHubAppManifestRequestSchema,
  completeGitHubAppManifestResponseSchema,
  completeGitHubInstallationRequestSchema,
  completeGitHubInstallationResponseSchema,
  completeSlackInstallRequestSchema,
  completeSlackInstallResponseSchema,
  completeSlackSystemAppInstallRequestSchema,
  completeSlackSystemAppInstallResponseSchema,
  completeWorkspaceMcpOAuthRequestSchema,
  connectMonitoringRequestSchema,
  connectMonitoringResponseSchema,
  connectWorkspaceMcpServerRequestSchema,
  consoleEventSchema,
  conversationAuditReadRequestSchema,
  conversationAuditReadResponseSchema,
  conversationHidingQuerySchema,
  conversationHidingResponseSchema,
  conversationRuntimeTokenParamsSchema,
  conversationRuntimeTokensSchema,
  conversationTurnParamsSchema,
  countAgentsResponseSchema,
  countAuditEventsQuerySchema,
  countAuditEventsResponseSchema,
  countSessionsQuerySchema,
  countSessionsResponseSchema,
  createAchievementCategoryRequestSchema,
  createAchievementTypeRequestSchema,
  createAgentReleaseRequestSchema,
  createAgentReleaseResponseSchema,
  createAgentRequestSchema,
  createApiConnectionRequestSchema,
  createApiConnectionResponseSchema,
  createApiKeyRequestSchema,
  createApiKeyResponseSchema,
  createEgressAllowRequestResponseSchema,
  createEgressAllowRequestSchema,
  createEgressDestinationRequestSchema,
  createInviteRequestSchema,
  createInviteResponseSchema,
  createLoginProviderRequestSchema,
  createRoutineRequestSchema,
  createSessionRequestSchema,
  createSessionResponseSchema,
  createSettingsConnectionRequestSchema,
  createSlackAppRequestSchema,
  createSlackAppResponseSchema,
  createTeamRequestSchema,
  createWorkspaceMcpServerRequestSchema,
  credentialLifetimeApplyPreviewSchema,
  credentialLifetimesResponseSchema,
  decideEgressAllowRequestSchema,
  deleteAgentResponseSchema,
  deleteApiConnectionResponseSchema,
  deleteConversationRuntimeTokenResponseSchema,
  deleteEgressDestinationResponseSchema,
  deleteGitHubAppResponseSchema,
  deleteMemoryUnplacedFilesRequestSchema,
  deleteMemoryUnplacedFilesResponseSchema,
  deleteRoutineResponseSchema,
  deleteSlackAppResponseSchema,
  deleteSlackSecretResponseSchema,
  deleteTeamResponseSchema,
  deleteWorkspaceMcpServerResponseSchema,
  disableLoginProviderResponseSchema,
  disconnectAgentMcpConnectionResponseSchema,
  disconnectPersonalMcpConnectionResponseSchema,
  disconnectSlackSystemAppResponseSchema,
  disconnectWorkspaceMcpServerResponseSchema,
  discoverConnectionModelsResponseSchema,
  discoverLoginProviderRequestSchema,
  discoverLoginProviderResponseSchema,
  discoverWorkspaceMcpServerRequestSchema,
  discoverWorkspaceMcpServerResponseSchema,
  dispatchWorkflowRequestSchema,
  dispatchWorkflowResponseSchema,
  dmMessageParamsSchema,
  dmTopicParamsSchema,
  editRoutineRequestSchema,
  effectivePermissionsSchema,
  egressAllowRequestParamsSchema,
  egressAllowRequestSchema,
  egressCaStatusSchema,
  egressDestinationListSchema,
  egressDestinationParamsSchema,
  egressDestinationSchema,
  egressRequestFileQuerySchema,
  emergencyStopSlackBindingRequestSchema,
  emergencyStopSlackBindingResponseSchema,
  endingNoticeParamsSchema,
  eraseMemoryRevisionParamsSchema,
  eraseMemoryRevisionResponseSchema,
  exportSettingsResponseSchema,
  GITHUB_APP_MANIFEST_STATE_TTL_SECONDS,
  GITHUB_INSTALLATION_STATE_TTL_SECONDS,
  getGitHubAppResponseSchema,
  getGitHubRepositoryAppPinsResponseSchema,
  getManagingTeamReviewResponseSchema,
  getReceiptResponseSchema,
  getRoutineQuerySchema,
  getSessionResponseSchema,
  getSlackAppBotsResponseSchema,
  getSlackAppManifestResponseSchema,
  getSlackAppResponseSchema,
  getSlackInstructionsHeadResponseSchema,
  getSlackJudgmentsQuerySchema,
  getSlackJudgmentsResponseSchema,
  getSlackNoticeResponseSchema,
  getTeamResponseSchema,
  getTurnResponseSchema,
  githubAppRoleParamsSchema,
  githubConnectionParamsSchema,
  githubLinkCallbackRequestSchema,
  githubLinkCallbackResponseSchema,
  githubPackagesSettingsResponseSchema,
  githubPackagesWriteResponseSchema,
  githubRepositoryAppPinParamsSchema,
  githubRepositoryPageQuerySchema,
  githubRepositoryParamsSchema,
  githubRepositoryWriteResponseSchema,
  githubSettingsResponseSchema,
  githubWebhookResponseSchema,
  githubWebhookSettingsSchema,
  githubWorkflowRunSchema,
  healthResponseSchema,
  hiddenConversationParamsSchema,
  hiddenConversationSchema,
  hideConversationRequestSchema,
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  imagePackageListSchema,
  importSettingsQuerySchema,
  importSettingsResponseSchema,
  installationConfigSchema,
  installationLimitsResponseSchema,
  installationStatusSchema,
  interruptSessionRequestSchema,
  inviteIdParamsSchema,
  issuePasswordResetRequestSchema,
  issuePasswordResetResponseSchema,
  limitsQuerySchema,
  limitsResponseSchema,
  linkAgentIdentityRequestSchema,
  linkAgentIdentityResponseSchema,
  linkedAccountParamsSchema,
  linkMyLoginMethodParamsSchema,
  listAchievementCategoriesResponseSchema,
  listAchievementRulesResponseSchema,
  listAchievementTypesResponseSchema,
  listAdministeredAgentsResponseSchema,
  listAdminSessionsResponseSchema,
  listAgentApiConnectionsResponseSchema,
  listAgentBudgetAlertsResponseSchema,
  listAgentBudgetsQuerySchema,
  listAgentBudgetsResponseSchema,
  listAgentEgressAllowRequestsQuerySchema,
  listAgentEgressAllowRequestsResponseSchema,
  listAgentGitHubRepositoriesResponseSchema,
  listAgentIdentitiesResponseSchema,
  listAgentsQuerySchema,
  listAgentsResponseSchema,
  listAnswerablePendingRequestsResponseSchema,
  listApiConnectionsResponseSchema,
  listApiKeysQuerySchema,
  listApiKeysResponseSchema,
  listAuditActorsResponseSchema,
  listAuditEventsQuerySchema,
  listAuditEventsResponseSchema,
  listAuditTargetsResponseSchema,
  listConnectionOptionsResponseSchema,
  listConversationHideRequestsResponseSchema,
  listConversationTurnsQuerySchema,
  listConversationTurnsResponseSchema,
  listDepartedRequesterSessionsResponseSchema,
  listDmMessagesQuerySchema,
  listDmMessagesResponseSchema,
  listDmTopicsQuerySchema,
  listDmTopicsResponseSchema,
  listEgressAccessesQuerySchema,
  listEgressAccessSummariesResponseSchema,
  listEgressAllowRequestsQuerySchema,
  listEgressAllowRequestsResponseSchema,
  listEgressDenialSummariesQuerySchema,
  listEgressDenialSummariesResponseSchema,
  listEgressRequestsQuerySchema,
  listEgressRequestsResponseSchema,
  listFrozenSessionsResponseSchema,
  listGitHubAppsResponseSchema,
  listGitHubRepositoriesResponseSchema,
  listHiddenConversationsQuerySchema,
  listHiddenConversationsResponseSchema,
  listInvitesResponseSchema,
  listLaunchRecordsQuerySchema,
  listLaunchRecordsResponseSchema,
  listLinkedAccountsResponseSchema,
  listLoginProvidersResponseSchema,
  listLoginSessionsResponseSchema,
  listMemberApiKeysResponseSchema,
  listMembersQuerySchema,
  listMembersResponseSchema,
  listMemoryHarvestRefusalsQuerySchema,
  listMemoryHarvestRefusalsResponseSchema,
  listMemoryHeldRevisionsQuerySchema,
  listMemoryHeldRevisionsResponseSchema,
  listMemoryUnplacedFilesResponseSchema,
  listMyLoginMethodsResponseSchema,
  listMyTeamsQuerySchema,
  listMyTeamsResponseSchema,
  listOwnerlessAgentsResponseSchema,
  listPendingRequestsResponseSchema,
  listPullRequestsResponseSchema,
  listRepositoryDockerNoticesResponseSchema,
  listRoutinesResponseSchema,
  listSessionAchievementsResponseSchema,
  listSessionCheckpointsQuerySchema,
  listSessionCheckpointsResponseSchema,
  listSessionCleanupsQuerySchema,
  listSessionCleanupsResponseSchema,
  listSessionEgressAccessesResponseSchema,
  listSessionEgressDenialsQuerySchema,
  listSessionEgressDenialsResponseSchema,
  listSessionGitHubRefusalsResponseSchema,
  listSessionHandoffsResponseSchema,
  listSessionOutcomesResponseSchema,
  listSessionOutputsResponseSchema,
  listSessionPushesResponseSchema,
  listSessionsQuerySchema,
  listSessionsResponseSchema,
  listSettingsConnectionsResponseSchema,
  listSettingsModelPricesResponseSchema,
  listSlackAppApprovalsQuerySchema,
  listSlackAppApprovalsResponseSchema,
  listSlackBindingsResponseSchema,
  listTeamsQuerySchema,
  listTeamsResponseSchema,
  listTurnsQuerySchema,
  listTurnsResponseSchema,
  listTurnToolCallsResponseSchema,
  listUsableAgentsQuerySchema,
  listUsableAgentsResponseSchema,
  listWorkspaceSlackAppsResponseSchema,
  loginMethodsResponseSchema,
  loginProviderParamsSchema,
  loginProviderResponseSchema,
  loginRequestSchema,
  loginResponseSchema,
  loginSessionParamsSchema,
  loginSettingsResponseSchema,
  lookupSlackChannelsQuerySchema,
  lookupSlackChannelsResponseSchema,
  lostCheckpointNoticesSchema,
  managingTeamChangePreviewSchema,
  markViewSeenRequestSchema,
  memberApiKeyParamsSchema,
  memberLimitsResponseSchema,
  memberParamsSchema,
  memberPhotoQuerySchema,
  memberUserParamsSchema,
  memberViewSchema,
  memoryCeilingSchema,
  memoryHeldRevisionParamsSchema,
  memoryHeldRevisionResponseSchema,
  memoryIndexResponseSchema,
  memoryUnplacedFileParamsSchema,
  memoryUnplacedFileResponseSchema,
  modelCallIdParamsSchema,
  monitoringResponseSchema,
  moveMemoryFilesBackRequestSchema,
  moveMemoryFilesBackResponseSchema,
  moveMemoryUnplacedFilesRequestSchema,
  moveMemoryUnplacedFilesResponseSchema,
  myLoginMethodParamsSchema,
  newAgentPackagesRequestSchema,
  newAgentPackagesResponseSchema,
  openPullRequestRequestSchema,
  openPullRequestResponseSchema,
  PHOTO_CONTENT_TYPE_VALUES,
  passwordResetRequestSchema,
  passwordResetResponseSchema,
  patchGitHubRepositoryRequestSchema,
  patchSlackBindingRequestSchema,
  pauseRoutineResponseSchema,
  pauseSessionRequestSchema,
  permissionExportQuerySchema,
  permissionExportSchema,
  permissionPolicySnapshotSchema,
  permissionPreviewRequestSchema,
  permissionPreviewSchema,
  personalMcpConnectionListSchema,
  personalMcpConnectionSchema,
  personalMcpReviewRequestSchema,
  personalMcpReviewResponseSchema,
  pickAgentGitHubRepositoryRequestSchema,
  pickAgentGitHubRepositoryResponseSchema,
  postDmMessageRequestSchema,
  postDmMessageResponseSchema,
  postGitHubAppRequestSchema,
  postSessionAnswerInputSchema,
  postSessionAnswerResponseSchema,
  postSessionMessageRequestSchema,
  postSessionMessageResponseSchema,
  previewConversationHidingQuerySchema,
  previewConversationHidingResponseSchema,
  previewManagingTeamChangeQuerySchema,
  previewMemoryUnplacedFilesRequestSchema,
  previewMemoryUnplacedFilesResponseSchema,
  previewRoutineRequestSchema,
  providerLoginCallbackRequestSchema,
  providerLoginCallbackResponseSchema,
  publicWebReadRequestSchema,
  publicWebReadResponseSchema,
  pullRequestParamsSchema,
  pullRequestReviewParamsSchema,
  putAgentBudgetLimitRequestSchema,
  putAgentBudgetLimitResponseSchema,
  putAgentCallerLimitsRequestSchema,
  putAgentCallerLimitsResponseSchema,
  putAgentGitHubEnabledRequestSchema,
  putAgentGitHubEnabledResponseSchema,
  putAgentGitHubRepositoryAccessRequestSchema,
  putAgentGitHubRepositoryAccessResponseSchema,
  putAgentGitHubSettingsRequestSchema,
  putAgentGitHubSettingsResponseSchema,
  putAgentMemoryAccessRequestSchema,
  putAgentUsageRequestSchema,
  putAgentUsageResponseSchema,
  putAgentWorkspaceMcpServersRequestSchema,
  putAgentWorkspaceMcpServersResponseSchema,
  putAgentWorkspaceMcpToolsRequestSchema,
  putAgentWorkspaceMcpToolsResponseSchema,
  putApiConnectionKeyRequestSchema,
  putApiConnectionKeyResponseSchema,
  putGitHubAppRequestSchema,
  putGitHubAppResponseSchema,
  putGitHubAppWebhookSecretRequestSchema,
  putGitHubAppWebhookSecretResponseSchema,
  putGitHubOAuthClientSecretRequestSchema,
  putGitHubOAuthClientSecretResponseSchema,
  putGitHubPackagesAllowlistRequestSchema,
  putGitHubPackagesTokenRequestSchema,
  putGitHubRepositoryAppPinRequestSchema,
  putGitHubRepositoryAppPinResponseSchema,
  putGitHubSettingsRequestSchema,
  putGitHubUserLinkAppRequestSchema,
  putGitHubUserLinkAppResponseSchema,
  putSkillAttachmentRequestSchema,
  putSkillDefaultInstallRequestSchema,
  putSkillRepositoryRefRequestSchema,
  putSkillRepositoryRefResponseSchema,
  putSkillRepositorySkillSwitchRequestSchema,
  putSkillRepositorySkillSwitchResponseSchema,
  putSlackAppBotsRequestSchema,
  putSlackBindingRequestSchema,
  putSlackBindingResponseSchema,
  putSlackConfigTokenResponseSchema,
  putSlackSecretRequestSchema,
  putSlackSecretResponseSchema,
  putWorkspaceMcpAcceptedAuthKindsRequestSchema,
  putWorkspaceMcpAcceptedAuthKindsResponseSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  putWorkspaceMcpConnectionLayersRequestSchema,
  putWorkspaceMcpDefaultInstallRequestSchema,
  putWorkspaceMcpDefaultInstallResponseSchema,
  putWorkspaceMcpOAuthClientRequestSchema,
  putWorkspaceMcpToolsRequestSchema,
  putWorkspaceMcpToolsResponseSchema,
  readConversationTurnResponseSchema,
  readDmTopicQuerySchema,
  readDmTopicResponseSchema,
  readyResponseSchema,
  receiptAcceptedResponseSchema,
  receiptIdParamsSchema,
  receiptListItemSchema,
  recheckSlackAppEventsResponseSchema,
  recoveryDecisionRequestSchema,
  recoveryDecisionResponseSchema,
  reenableAgentResponseSchema,
  reenableSlackBindingRequestSchema,
  reenableSlackBindingResponseSchema,
  reenableWorkspaceResponseSchema,
  registerSkillRepositoryRequestSchema,
  registerSkillRepositoryResponseSchema,
  registerSkillRequestSchema,
  registerSkillResponseSchema,
  rejudgeSessionResponseSchema,
  removeSkillRepositoryResponseSchema,
  removeSlackBindingResponseSchema,
  renameWorkspaceRequestSchema,
  renameWorkspaceResponseSchema,
  requestBodyInvalidDetailsSchema,
  requestConversationHidingRequestSchema,
  requestConversationHidingResponseSchema,
  rerunWorkflowRequestSchema,
  rerunWorkflowResponseSchema,
  resendDmMirrorResponseSchema,
  resolveSlackBindingRequestSchema,
  resolveSlackBindingResponseSchema,
  restartSessionResponseSchema,
  restoreSessionCleanupParamsSchema,
  restoreSessionCleanupResponseSchema,
  resumeSessionRequestSchema,
  resumeSessionResponseSchema,
  retryGitHubWebhookUpdatesRequestSchema,
  retryGitHubWebhookUpdatesResponseSchema,
  retrySlackEventsUpdatesRequestSchema,
  retrySlackEventsUpdatesResponseSchema,
  returnOpenEgressAllowRequestsResponseSchema,
  returnOpenEgressAllowRequestsSchema,
  revertSkillResponseSchema,
  reviewAchievementRequestSchema,
  reviewAchievementResponseSchema,
  reviewManagingTeamChangeRequestSchema,
  reviewSkillVersionRequestSchema,
  revokeAgentIdentityResponseSchema,
  revokeApiKeyResponseSchema,
  revokeConversationRuntimeTokenResponseSchema,
  revokeMemberApiKeyRequestSchema,
  revokeMemberApiKeyResponseSchema,
  revokeOtherLoginSessionsResponseSchema,
  rotateEgressCaRequestSchema,
  rotateEgressCaResponseSchema,
  routineCountsSchema,
  routineDetailSchema,
  routineIdParamsSchema,
  routineReceiptResponseSchema,
  runRoutineResponseSchema,
  type SessionScope,
  SLACK_APP_APPROVALS_PAGE_SIZE,
  SLACK_INSTALL_STATE_TTL_SECONDS,
  SLACK_SYSTEM_BOT_SCOPES,
  saveAgentResponseSchema,
  saveRoutineInstructionsRequestSchema,
  scheduleConversationDeletionRequestSchema,
  searchSlackChannelsQuerySchema,
  searchSlackChannelsResponseSchema,
  sessionDurabilitySchema,
  sessionGitHubAttributionSchema,
  sessionIdParamsSchema,
  sessionOutputParamsSchema,
  sessionRepositorySchema,
  sessionShareSchema,
  sessionSummarySchema,
  sessionUsageResponseSchema,
  setAccessRequestSchema,
  setAccessResponseSchema,
  setAgentManagingTeamRequestSchema,
  setAgentManagingTeamResponseSchema,
  setAgentProactiveRequestSchema,
  setConnectionModelBillingRequestSchema,
  setConnectionModelsRequestSchema,
  setConversationRolloutRequestSchema,
  setLoginJoinRequestSchema,
  setLoginProviderSecretRequestSchema,
  setRoutineChannelsRequestSchema,
  setRoutineChannelsResponseSchema,
  setSessionShareRequestSchema,
  setSessionShareResponseSchema,
  setSettingsCredentialRequestSchema,
  setSkillRepositoryAccessRequestSchema,
  setSkillRepositoryAccessResponseSchema,
  setTeamManagingChannelRequestSchema,
  setTeamMemberRoleRequestSchema,
  settingsChangeResponseSchema,
  settingsConnectionImpactResponseSchema,
  settingsDocumentSchema,
  settingsIdParamsSchema,
  settingsTodoSchema,
  setupLinkCheckRequestSchema,
  shadowDayResultsSchema,
  sharedChannelsRequestSchema,
  sharedChannelsResponseSchema,
  skillAttachmentResponseSchema,
  skillDefaultInstallResponseSchema,
  skillListSchema,
  skillNameParamsSchema,
  skillRepositoryDetailSchema,
  skillRepositoryListSchema,
  skillRepositoryParamsSchema,
  skillRepositorySkillParamsSchema,
  skillRepositoryUsageSchema,
  skillVersionChangeResponseSchema,
  skillVersionFilesSchema,
  skillVersionParamsSchema,
  slackAppParamsSchema,
  slackAppSecretParamsSchema,
  slackAppSettingsSchema,
  slackBindingParamsSchema,
  slackConfigTokenSummarySchema,
  slackEventEnvelopeSchema,
  slackEventsParamsSchema,
  slackEventsResponseSchema,
  slackGuestRequestSchema,
  slackGuestResponseSchema,
  slackInteractionFormSchema,
  slackInteractionResponseSchema,
  slackInteractionsParamsSchema,
  slackLinkCallbackRequestSchema,
  slackLinkCallbackResponseSchema,
  slackOverduePurgesSchema,
  slackSecretSummarySchema,
  slackSettingsSchema,
  slackSystemAppSchema,
  sseEventSchema,
  startGitHubAppManifestRequestSchema,
  startGitHubAppManifestResponseSchema,
  startGitHubInstallationResponseSchema,
  startGitHubLinkResponseSchema,
  startMyLoginMethodLinkRequestSchema,
  startProviderInviteRequestSchema,
  startProviderLoginResponseSchema,
  startReauthRequestSchema,
  startSlackAppApprovalRequestSchema,
  startSlackInstallResponseSchema,
  startSlackLinkResponseSchema,
  startTaskProposalResponseSchema,
  startWorkspaceMcpOAuthResponseSchema,
  submitPullRequestReviewRequestSchema,
  submitPullRequestReviewResponseSchema,
  taskProposalParamsSchema,
  teamChangeResponseSchema,
  teamDetailSchema,
  teamIdParamsSchema,
  teamMemberParamsSchema,
  teamPublicDetailSchema,
  terminateSessionRequestSchema,
  terminateSessionResponseSchema,
  testMonitoringResponseSchema,
  testSlackSystemAppResponseSchema,
  timelineQuerySchema,
  timelineResponseSchema,
  transferPrimaryOwnerRequestSchema,
  turnIdParamsSchema,
  turnSummarySchema,
  unlinkMyLoginMethodResponseSchema,
  updateAchievementCategoryRequestSchema,
  updateAchievementTypeRequestSchema,
  updateAgentRequestSchema,
  updateApiConnectionRequestSchema,
  updateApiConnectionResponseSchema,
  updateAuthMeRequestSchema,
  updateCredentialLifetimesRequestSchema,
  updateCredentialLifetimesResponseSchema,
  updateGitHubWebhookSettingsRequestSchema,
  updateGitHubWebhookSettingsResponseSchema,
  updateInstallationConfigRequestSchema,
  updateInstallationConfigResponseSchema,
  updateLoginProviderRequestSchema,
  updateLoginSettingsRequestSchema,
  updateLoginSettingsResponseSchema,
  updateMemberRequestSchema,
  updatePullRequestRequestSchema,
  updatePullRequestResponseSchema,
  updateSessionRequestSchema,
  updateSlackSettingsRequestSchema,
  updateSlackSettingsResponseSchema,
  updateTeamRequestSchema,
  usageAchievementsQuerySchema,
  usageAchievementsResponseSchema,
  usageAgentCostsQuerySchema,
  usageAgentCostsResponseSchema,
  usageBreakdownQuerySchema,
  usageBreakdownResponseSchema,
  usageOutcomesQuerySchema,
  usageOutcomesResponseSchema,
  usagePeopleQuerySchema,
  usagePeopleResponseSchema,
  usageSeatTimeQuerySchema,
  usageSeatTimeResponseSchema,
  usageSeriesQuerySchema,
  usageSeriesResponseSchema,
  usageSessionsQuerySchema,
  usageSessionsResponseSchema,
  usageSummaryQuerySchema,
  usageSummaryResponseSchema,
  usageToolCallsParamsSchema,
  usageToolCallsQuerySchema,
  usageToolCallsResponseSchema,
  usageToolsQuerySchema,
  usageToolsResponseSchema,
  viewMarkParamsSchema,
  viewMarkResponseSchema,
  WEB_SESSION_COOKIE_NAME,
  webFetchPreflightRequestSchema,
  webFetchPreflightResponseSchema,
  webSearchRequestSchema,
  webSearchResponseSchema,
  workflowRunParamsSchema,
  workspaceEmergencyStopRequestSchema,
  workspaceEmergencyStopResponseSchema,
  workspaceMcpServerListSchema,
  workspaceMcpServerParamsSchema,
  workspaceMcpServerSchema,
  workspaceParamsSchema,
  workspacePermissionsSchema,
} from "@werft-ai/contracts";
import {
  EXECUTION_QUEUE_WINDOW_SEC,
  executionQueueFlowSchema,
} from "@werft-ai/contracts/execution-queue";
import {
  cancelFollowUpResponseSchema,
  followUpParamsSchema,
  listFollowUpsQuerySchema,
  listFollowUpsResponseSchema,
} from "@werft-ai/contracts/follow-ups-api";
import {
  listTaskProposalsQuerySchema,
  listTaskProposalsResponseSchema,
  skipTaskProposalParamsSchema,
} from "@werft-ai/contracts/task-proposals-api";
import {
  cancelWaitResponseSchema,
  listSessionRestartsResponseSchema,
  listWatchesQuerySchema,
  listWatchesResponseSchema,
  rearmSessionWaitRequestSchema,
  rearmSessionWaitResponseSchema,
  waitParamsSchema,
} from "@werft-ai/contracts/watches-api";
import { z } from "zod";
import {
  API_INFO_DESCRIPTION,
  accessNote,
  type ErrorContext,
  errorResponseDescription,
  IDEMPOTENCY_KEY_DESCRIPTION,
  LAST_EVENT_ID_DESCRIPTION,
  RESPONSE_HEADERS,
  SECURITY_SCHEME_DESCRIPTIONS,
} from "./openapi-docs.ts";
import {
  MODEL_CALL_REQUEST_COMPONENTS,
  MODEL_CALL_RESPONSE_COMPONENTS,
  MODEL_CALL_ROUTE_DECLARATIONS,
} from "./openapi-model-calls.ts";

const OPENAPI_VERSION = "0.1.0-alpha";

const openApiDocumentResponseSchema = z.looseObject({
  openapi: z.literal("3.1.0"),
});

// Request schemas are rendered as input (defaults optional); responses as output.
const requestComponents = {
  PermissionExportQuery: permissionExportQuerySchema,
  PermissionPreviewRequest: permissionPreviewRequestSchema,
  ReplaceWorkspacePermissionsRequest: permissionPolicySnapshotSchema,
  CreateSessionRequest: createSessionRequestSchema,
  ListSessionsQuery: listSessionsQuerySchema,
  ListAgentsQuery: listAgentsQuerySchema,
  ListUsableAgentsQuery: listUsableAgentsQuerySchema,
  ListApiKeysQuery: listApiKeysQuerySchema,
  ListTeamsQuery: listTeamsQuerySchema,
  ListConversationTurnsQuery: listConversationTurnsQuerySchema,
  ListFollowUpsQuery: listFollowUpsQuerySchema,
  ListWatchesQuery: listWatchesQuerySchema,
  RearmSessionWaitRequest: rearmSessionWaitRequestSchema,
  ListTaskProposalsQuery: listTaskProposalsQuerySchema,
  ListEgressAccessesQuery: listEgressAccessesQuerySchema,
  EgressRequestFileQuery: egressRequestFileQuerySchema,
  ListEgressRequestsQuery: listEgressRequestsQuerySchema,
  ListLaunchRecordsQuery: listLaunchRecordsQuerySchema,
  ListLaunchRecordsResponse: listLaunchRecordsResponseSchema,
  ListSessionEgressDenialsQuery: listSessionEgressDenialsQuerySchema,
  ListEgressDenialSummariesQuery: listEgressDenialSummariesQuerySchema,
  ListEgressAllowRequestsQuery: listEgressAllowRequestsQuerySchema,
  ListAgentEgressAllowRequestsQuery: listAgentEgressAllowRequestsQuerySchema,
  ListDmMessagesQuery: listDmMessagesQuerySchema,
  ListDmTopicsQuery: listDmTopicsQuerySchema,
  ReadDmTopicQuery: readDmTopicQuerySchema,
  ListMemoryHarvestRefusalsQuery: listMemoryHarvestRefusalsQuerySchema,
  ListMemoryHeldRevisionsQuery: listMemoryHeldRevisionsQuerySchema,
  ListMyTeamsQuery: listMyTeamsQuerySchema,
  PreviewManagingTeamChangeQuery: previewManagingTeamChangeQuerySchema,
  ListMembersQuery: listMembersQuerySchema,
  MemberPhotoQuery: memberPhotoQuerySchema,
  ListSessionCleanupsQuery: listSessionCleanupsQuerySchema,
  PreviewConversationHidingQuery: previewConversationHidingQuerySchema,
  ListHiddenConversationsQuery: listHiddenConversationsQuerySchema,
  ConversationHidingQuery: conversationHidingQuerySchema,
  AuditTargetsQuery: auditTargetsQuerySchema,
  CountSessionsQuery: countSessionsQuerySchema,
  TimelineQuery: timelineQuerySchema,
  LimitsQuery: limitsQuerySchema,
  UsageSummaryQuery: usageSummaryQuerySchema,
  UsageOutcomesQuery: usageOutcomesQuerySchema,
  UsageAchievementsQuery: usageAchievementsQuerySchema,
  UsageSeriesQuery: usageSeriesQuerySchema,
  UsageBreakdownQuery: usageBreakdownQuerySchema,
  UsageAgentCostsQuery: usageAgentCostsQuerySchema,
  UsagePeopleQuery: usagePeopleQuerySchema,
  UsageSeatTimeQuery: usageSeatTimeQuerySchema,
  UsageSessionsQuery: usageSessionsQuerySchema,
  UsageToolsQuery: usageToolsQuerySchema,
  UsageToolCallsQuery: usageToolCallsQuerySchema,
  ...MODEL_CALL_REQUEST_COMPONENTS,
  PostSessionMessageRequest: postSessionMessageRequestSchema,
  ListTurnsQuery: listTurnsQuerySchema,
  ListSessionCheckpointsQuery: listSessionCheckpointsQuerySchema,
  SearchSlackChannelsQuery: searchSlackChannelsQuerySchema,
  LookupSlackChannelsQuery: lookupSlackChannelsQuerySchema,
  PostSessionAnswerRequest: postSessionAnswerInputSchema,
  PostSessionAnswerResponse: postSessionAnswerResponseSchema,
  InterruptSessionRequest: interruptSessionRequestSchema,
  PauseSessionRequest: pauseSessionRequestSchema,
  TerminateSessionRequest: terminateSessionRequestSchema,
  CloseSessionRequest: closeSessionRequestSchema,
  ResumeSessionRequest: resumeSessionRequestSchema,
  RestartSessionResponse: restartSessionResponseSchema,
  RecoveryDecisionRequest: recoveryDecisionRequestSchema,
  OpenPullRequestRequest: openPullRequestRequestSchema,
  UpdatePullRequestRequest: updatePullRequestRequestSchema,
  CommentPullRequestRequest: commentPullRequestRequestSchema,
  DispatchWorkflowRequest: dispatchWorkflowRequestSchema,
  RerunWorkflowRequest: rerunWorkflowRequestSchema,
  SubmitPullRequestReviewRequest: submitPullRequestReviewRequestSchema,
  PutGitHubSettingsRequest: putGitHubSettingsRequestSchema,
  PutGitHubOAuthClientSecretRequest: putGitHubOAuthClientSecretRequestSchema,
  PutGitHubPackagesTokenRequest: putGitHubPackagesTokenRequestSchema,
  PutGitHubPackagesAllowlistRequest: putGitHubPackagesAllowlistRequestSchema,
  GitHubLinkCallbackRequest: githubLinkCallbackRequestSchema,
  PutAgentGitHubEnabledRequest: putAgentGitHubEnabledRequestSchema,
  PutAgentGitHubSettingsRequest: putAgentGitHubSettingsRequestSchema,
  PutAgentGitHubRepositoryAccessRequest:
    putAgentGitHubRepositoryAccessRequestSchema,
  BootstrapRequest: bootstrapRequestSchema,
  SetupLinkCheckRequest: setupLinkCheckRequestSchema,
  LoginRequest: loginRequestSchema,
  PasswordResetRequest: passwordResetRequestSchema,
  SlackLinkCallbackRequest: slackLinkCallbackRequestSchema,
  CreateInviteRequest: createInviteRequestSchema,
  AcceptInviteRequest: acceptInviteRequestSchema,
  StartProviderInviteRequest: startProviderInviteRequestSchema,
  UpdateMemberRequest: updateMemberRequestSchema,
  UpdateSessionRequest: updateSessionRequestSchema,
  SetAccessRequest: setAccessRequestSchema,
  ProviderLoginCallbackRequest: providerLoginCallbackRequestSchema,
  DiscoverLoginProviderRequest: discoverLoginProviderRequestSchema,
  CreateLoginProviderRequest: createLoginProviderRequestSchema,
  SetLoginJoinRequest: setLoginJoinRequestSchema,
  UpdateLoginProviderRequest: updateLoginProviderRequestSchema,
  UpdateLoginSettingsRequest: updateLoginSettingsRequestSchema,
  UpdateCredentialLifetimesRequest: updateCredentialLifetimesRequestSchema,
  UpdateSlackSettingsRequest: updateSlackSettingsRequestSchema,
  RetrySlackEventsUpdatesRequest: retrySlackEventsUpdatesRequestSchema,
  UpdateGitHubWebhookSettingsRequest: updateGitHubWebhookSettingsRequestSchema,
  RetryGitHubWebhookUpdatesRequest: retryGitHubWebhookUpdatesRequestSchema,
  UpdateInstallationConfigRequest: updateInstallationConfigRequestSchema,
  ConnectMonitoringRequest: connectMonitoringRequestSchema,
  CloseLostCheckpointNoticesRequest: closeLostCheckpointNoticesRequestSchema,
  SetLoginProviderSecretRequest: setLoginProviderSecretRequestSchema,
  AuditRetentionRequest: auditRetentionRequestSchema,
  AuditSlackTextRequest: auditSlackTextRequestSchema,
  ListAuditEventsQuery: listAuditEventsQuerySchema,
  CountAuditEventsQuery: countAuditEventsQuerySchema,
  SlackGuestRequest: slackGuestRequestSchema,
  WebFetchPreflightRequest: webFetchPreflightRequestSchema,
  WebSearchRequest: webSearchRequestSchema,
  PublicWebReadRequest: publicWebReadRequestSchema,
  PublicWebReadResponse: publicWebReadResponseSchema,
  NewAgentPackagesRequest: newAgentPackagesRequestSchema,
  NewAgentPackagesResponse: newAgentPackagesResponseSchema,
  AgentPublicWebRead: agentPublicWebReadSchema,
  ChannelReadingRequest: channelReadingRequestSchema,
  ChannelReadingResponse: channelReadingResponseSchema,
  SharedChannelsRequest: sharedChannelsRequestSchema,
  SharedChannelsResponse: sharedChannelsResponseSchema,
  AgentWebSearchRequest: agentWebSearchRequestSchema,
  AgentChannelSearchRequest: agentChannelSearchRequestSchema,
  WorkspaceEmergencyStopRequest: workspaceEmergencyStopRequestSchema,
  PersonalMcpReviewRequest: personalMcpReviewRequestSchema,
  RenameWorkspaceRequest: renameWorkspaceRequestSchema,
  CreateAchievementCategoryRequest: createAchievementCategoryRequestSchema,
  UpdateAchievementCategoryRequest: updateAchievementCategoryRequestSchema,
  CreateAchievementTypeRequest: createAchievementTypeRequestSchema,
  UpdateAchievementTypeRequest: updateAchievementTypeRequestSchema,
  AchievementRuleRequest: achievementRuleRequestSchema,
  AchievementJudgeRequest: achievementJudgeRequestSchema,
  ReviewAchievementRequest: reviewAchievementRequestSchema,
  PutSlackSecretRequest: putSlackSecretRequestSchema,
  PutGitHubAppRequest: putGitHubAppRequestSchema,
  PutGitHubAppWebhookSecretRequest: putGitHubAppWebhookSecretRequestSchema,
  PutGitHubAppWebhookSecretResponse: putGitHubAppWebhookSecretResponseSchema,
  PostGitHubAppRequest: postGitHubAppRequestSchema,
  PutGitHubUserLinkAppRequest: putGitHubUserLinkAppRequestSchema,
  PutGitHubRepositoryAppPinRequest: putGitHubRepositoryAppPinRequestSchema,
  StartGitHubAppManifestRequest: startGitHubAppManifestRequestSchema,
  CompleteGitHubAppManifestRequest: completeGitHubAppManifestRequestSchema,
  CompleteGitHubInstallationRequest: completeGitHubInstallationRequestSchema,
  GitHubRepositoryPageQuery: githubRepositoryPageQuerySchema,
  GetSlackJudgmentsQuery: getSlackJudgmentsQuerySchema,
  PatchGitHubRepositoryRequest: patchGitHubRepositoryRequestSchema,
  PickAgentGitHubRepositoryRequest: pickAgentGitHubRepositoryRequestSchema,
  CreateSlackAppRequest: createSlackAppRequestSchema,
  CompleteSlackInstallRequest: completeSlackInstallRequestSchema,
  CompleteSlackSystemAppInstallRequest:
    completeSlackSystemAppInstallRequestSchema,
  SlackEventEnvelope: slackEventEnvelopeSchema,
  SlackInteractionForm: slackInteractionFormSchema,
  CreateAgentRequest: createAgentRequestSchema,
  UpdateAgentRequest: updateAgentRequestSchema,
  SaveAgentSettingsRequest: createAgentReleaseRequestSchema,
  ActivateAgentRequest: activateAgentRequestSchema,
  CreateApiKeyRequest: createApiKeyRequestSchema,
  CreateTeamRequest: createTeamRequestSchema,
  SetSessionShareRequest: setSessionShareRequestSchema,
  AuditReadRequest: auditReadRequestSchema,
  ConversationAuditReadRequest: conversationAuditReadRequestSchema,
  AuditToolCallsRequest: auditToolCallsRequestSchema,
  AuditToolCallsResponse: auditToolCallsResponseSchema,
  AdminTerminateSessionRequest: adminTerminateSessionRequestSchema,
  AdminClosePullRequestsRequest: adminClosePullRequestsRequestSchema,
  AdminClosePullRequestsResponse: adminClosePullRequestsResponseSchema,
  AdminSessionExecutionRequest: adminSessionExecutionRequestSchema,
  UpdateTeamRequest: updateTeamRequestSchema,
  SetTeamManagingChannelRequest: setTeamManagingChannelRequestSchema,
  AddTeamMemberRequest: addTeamMemberRequestSchema,
  SetTeamMemberRoleRequest: setTeamMemberRoleRequestSchema,
  AddAgentAdminRequest: addAgentAdminRequestSchema,
  SetAgentManagingTeamRequest: setAgentManagingTeamRequestSchema,
  ReviewManagingTeamChangeRequest: reviewManagingTeamChangeRequestSchema,
  PutAgentUsageRequest: putAgentUsageRequestSchema,
  PutAgentCallerLimitsRequest: putAgentCallerLimitsRequestSchema,
  LinkAgentIdentityRequest: linkAgentIdentityRequestSchema,
  PatchSlackBindingRequest: patchSlackBindingRequestSchema,
  PutSlackBindingRequest: putSlackBindingRequestSchema,
  ResolveSlackBindingRequest: resolveSlackBindingRequestSchema,
  EmergencyStopSlackBindingRequest: emergencyStopSlackBindingRequestSchema,
  ReenableSlackBindingRequest: reenableSlackBindingRequestSchema,
  AgentEmergencyStopRequest: agentEmergencyStopRequestSchema,
  PutAgentBudgetLimitRequest: putAgentBudgetLimitRequestSchema,
  ListAgentBudgetsQuery: listAgentBudgetsQuerySchema,
} satisfies Record<string, z.ZodType>;
const responseComponents = {
  WorkspacePermissions: workspacePermissionsSchema,
  PermissionExport: permissionExportSchema,
  PermissionPolicySnapshot: permissionPolicySnapshotSchema,
  PermissionPreview: permissionPreviewSchema,
  EffectivePermissions: effectivePermissionsSchema,
  ApiErrorResponse: apiErrorResponseSchema,
  ApiRootResponse: apiRootResponseSchema,
  HealthResponse: healthResponseSchema,
  ReadyResponse: readyResponseSchema,
  CreateSessionResponse: createSessionResponseSchema,
  ListSessionsResponse: listSessionsResponseSchema,
  CountSessionsResponse: countSessionsResponseSchema,
  SessionSummary: sessionSummarySchema,
  SessionRepository: sessionRepositorySchema,
  SessionDetail: getSessionResponseSchema,
  SessionDurability: sessionDurabilitySchema,
  PostSessionMessageResponse: postSessionMessageResponseSchema,
  ListTurnsResponse: listTurnsResponseSchema,
  TurnSummary: turnSummarySchema,
  TurnDetail: getTurnResponseSchema,
  SseEvent: sseEventSchema,
  ConsoleEvent: consoleEventSchema,
  ListPendingRequestsResponse: listPendingRequestsResponseSchema,
  ListAnswerablePendingRequestsResponse:
    listAnswerablePendingRequestsResponseSchema,
  ListDepartedRequesterSessionsResponse:
    listDepartedRequesterSessionsResponseSchema,
  ListFrozenSessionsResponse: listFrozenSessionsResponseSchema,
  SessionShare: sessionShareSchema,
  SetSessionShareResponse: setSessionShareResponseSchema,
  AuditReadResponse: auditReadResponseSchema,
  ListAdminSessionsResponse: listAdminSessionsResponseSchema,
  ListAuditTargetsResponse: listAuditTargetsResponseSchema,
  ListSessionCleanupsResponse: listSessionCleanupsResponseSchema,
  RestoreSessionCleanupResponse: restoreSessionCleanupResponseSchema,
  PreviewConversationHidingResponse: previewConversationHidingResponseSchema,
  HideConversationRequest: hideConversationRequestSchema,
  ScheduleConversationDeletionRequest:
    scheduleConversationDeletionRequestSchema,
  HiddenConversation: hiddenConversationSchema,
  ListHiddenConversationsResponse: listHiddenConversationsResponseSchema,
  ListConversationHideRequestsResponse:
    listConversationHideRequestsResponseSchema,
  ConversationHidingResponse: conversationHidingResponseSchema,
  RequestConversationHidingRequest: requestConversationHidingRequestSchema,
  RequestConversationHidingResponse: requestConversationHidingResponseSchema,
  AdminRevokeSessionExecutionResponse:
    adminRevokeSessionExecutionResponseSchema,
  AdminRestoreSessionExecutionResponse:
    adminRestoreSessionExecutionResponseSchema,
  StartSlackLinkResponse: startSlackLinkResponseSchema,
  SlackLinkCallbackResponse: slackLinkCallbackResponseSchema,
  ListLinkedAccountsResponse: listLinkedAccountsResponseSchema,
  CreateInviteResponse: createInviteResponseSchema,
  ListInvitesResponse: listInvitesResponseSchema,
  AcceptInviteResponse: acceptInviteResponseSchema,
  ListMembersResponse: listMembersResponseSchema,
  MemberView: memberViewSchema,
  SetAccessResponse: setAccessResponseSchema,
  ListSessionPushesResponse: listSessionPushesResponseSchema,
  ListPullRequestsResponse: listPullRequestsResponseSchema,
  OpenPullRequestResponse: openPullRequestResponseSchema,
  UpdatePullRequestResponse: updatePullRequestResponseSchema,
  CommentPullRequestResponse: commentPullRequestResponseSchema,
  DispatchWorkflowResponse: dispatchWorkflowResponseSchema,
  GitHubWorkflowRun: githubWorkflowRunSchema,
  RerunWorkflowResponse: rerunWorkflowResponseSchema,
  SubmitPullRequestReviewResponse: submitPullRequestReviewResponseSchema,
  GitHubSettingsResponse: githubSettingsResponseSchema,
  PutGitHubOAuthClientSecretResponse: putGitHubOAuthClientSecretResponseSchema,
  GitHubPackagesSettingsResponse: githubPackagesSettingsResponseSchema,
  GitHubPackagesWriteResponse: githubPackagesWriteResponseSchema,
  StartGitHubLinkResponse: startGitHubLinkResponseSchema,
  GitHubLinkCallbackResponse: githubLinkCallbackResponseSchema,
  SessionGitHubAttribution: sessionGitHubAttributionSchema,
  ListSessionGitHubRefusalsResponse: listSessionGitHubRefusalsResponseSchema,
  ListSessionEgressAccessesResponse: listSessionEgressAccessesResponseSchema,
  ListEgressAccessSummariesResponse: listEgressAccessSummariesResponseSchema,
  ListEgressRequestsResponse: listEgressRequestsResponseSchema,
  ListSessionEgressDenialsResponse: listSessionEgressDenialsResponseSchema,
  ListEgressDenialSummariesResponse: listEgressDenialSummariesResponseSchema,
  ListSessionOutcomesResponse: listSessionOutcomesResponseSchema,
  ListSessionAchievementsResponse: listSessionAchievementsResponseSchema,
  RejudgeSessionResponse: rejudgeSessionResponseSchema,
  ReviewAchievementResponse: reviewAchievementResponseSchema,
  AgentGitHubResponse: agentGitHubResponseSchema,
  PutAgentGitHubEnabledResponse: putAgentGitHubEnabledResponseSchema,
  PutAgentGitHubSettingsResponse: putAgentGitHubSettingsResponseSchema,
  PutAgentGitHubRepositoryAccessResponse:
    putAgentGitHubRepositoryAccessResponseSchema,
  AgentGitHubActivityResponse: agentGitHubActivityResponseSchema,
  ReceiptAcceptedResponse: receiptAcceptedResponseSchema,
  ResumeSessionResponse: resumeSessionResponseSchema,
  RecoveryDecisionResponse: recoveryDecisionResponseSchema,
  TerminateSessionResponse: terminateSessionResponseSchema,
  Receipt: receiptListItemSchema,
  ReceiptRead: getReceiptResponseSchema,
  BootstrapResponse: bootstrapResponseSchema,
  LoginResponse: loginResponseSchema,
  LoginMethodsResponse: loginMethodsResponseSchema,
  StartProviderLoginResponse: startProviderLoginResponseSchema,
  ProviderLoginCallbackResponse: providerLoginCallbackResponseSchema,
  ListLoginProvidersResponse: listLoginProvidersResponseSchema,
  LoginProviderResponse: loginProviderResponseSchema,
  DiscoverLoginProviderResponse: discoverLoginProviderResponseSchema,
  DisableLoginProviderResponse: disableLoginProviderResponseSchema,
  LoginSettingsResponse: loginSettingsResponseSchema,
  UpdateLoginSettingsResponse: updateLoginSettingsResponseSchema,
  CredentialLifetimesResponse: credentialLifetimesResponseSchema,
  UpdateCredentialLifetimesResponse: updateCredentialLifetimesResponseSchema,
  CredentialLifetimeApplyPreview: credentialLifetimeApplyPreviewSchema,
  ApplyCredentialLifetimesResponse: applyCredentialLifetimesResponseSchema,
  ListMyLoginMethodsResponse: listMyLoginMethodsResponseSchema,
  UnlinkMyLoginMethodResponse: unlinkMyLoginMethodResponseSchema,
  ListLoginSessionsResponse: listLoginSessionsResponseSchema,
  ViewMarkResponse: viewMarkResponseSchema,
  TimelineResponse: timelineResponseSchema,
  RevokeOtherLoginSessionsResponse: revokeOtherLoginSessionsResponseSchema,
  IssuePasswordResetRequest: issuePasswordResetRequestSchema,
  TransferPrimaryOwnerRequest: transferPrimaryOwnerRequestSchema,
  StartMyLoginMethodLinkRequest: startMyLoginMethodLinkRequestSchema,
  StartReauthRequest: startReauthRequestSchema,
  IssuePasswordResetResponse: issuePasswordResetResponseSchema,
  AuditRetentionResponse: auditRetentionResponseSchema,
  AuditSlackTextResponse: auditSlackTextResponseSchema,
  ListAuditActorsResponse: listAuditActorsResponseSchema,
  ListAuditEventsResponse: listAuditEventsResponseSchema,
  CountAuditEventsResponse: countAuditEventsResponseSchema,
  AuditExportLine: auditExportLineSchema,
  SlackGuestResponse: slackGuestResponseSchema,
  WebFetchPreflightResponse: webFetchPreflightResponseSchema,
  WebSearchResponse: webSearchResponseSchema,
  WorkspaceEmergencyStopResponse: workspaceEmergencyStopResponseSchema,
  ReenableWorkspaceResponse: reenableWorkspaceResponseSchema,
  PersonalMcpReviewResponse: personalMcpReviewResponseSchema,
  RenameWorkspaceResponse: renameWorkspaceResponseSchema,
  SlackSecretSummary: slackSecretSummarySchema,
  PutSlackSecretResponse: putSlackSecretResponseSchema,
  DeleteSlackSecretResponse: deleteSlackSecretResponseSchema,
  SlackConfigTokenSummary: slackConfigTokenSummarySchema,
  SlackOverduePurges: slackOverduePurgesSchema,
  PutSlackConfigTokenResponse: putSlackConfigTokenResponseSchema,
  SlackSettings: slackSettingsSchema,
  UpdateSlackSettingsResponse: updateSlackSettingsResponseSchema,
  RetrySlackEventsUpdatesResponse: retrySlackEventsUpdatesResponseSchema,
  GitHubWebhookSettings: githubWebhookSettingsSchema,
  UpdateGitHubWebhookSettingsResponse:
    updateGitHubWebhookSettingsResponseSchema,
  RetryGitHubWebhookUpdatesResponse: retryGitHubWebhookUpdatesResponseSchema,
  Monitoring: monitoringResponseSchema,
  ConnectMonitoringResponse: connectMonitoringResponseSchema,
  TestMonitoringResponse: testMonitoringResponseSchema,
  InstallationConfig: installationConfigSchema,
  UpdateInstallationConfigResponse: updateInstallationConfigResponseSchema,
  LostCheckpointNotices: lostCheckpointNoticesSchema,
  ConversationRuntimeTokens: conversationRuntimeTokensSchema,
  RevokeConversationRuntimeTokenResponse:
    revokeConversationRuntimeTokenResponseSchema,
  DeleteConversationRuntimeTokenResponse:
    deleteConversationRuntimeTokenResponseSchema,
  InstallationStatus: installationStatusSchema,
  GetGitHubAppResponse: getGitHubAppResponseSchema,
  StartGitHubAppManifestResponse: startGitHubAppManifestResponseSchema,
  CompleteGitHubAppManifestResponse: completeGitHubAppManifestResponseSchema,
  StartGitHubInstallationResponse: startGitHubInstallationResponseSchema,
  CompleteGitHubInstallationResponse: completeGitHubInstallationResponseSchema,
  PutGitHubAppResponse: putGitHubAppResponseSchema,
  DeleteGitHubAppResponse: deleteGitHubAppResponseSchema,
  ListGitHubAppsResponse: listGitHubAppsResponseSchema,
  PutGitHubUserLinkAppResponse: putGitHubUserLinkAppResponseSchema,
  AgentPullRequestResponse: agentPullRequestResponseSchema,
  GetGitHubRepositoryAppPinsResponse: getGitHubRepositoryAppPinsResponseSchema,
  PutGitHubRepositoryAppPinResponse: putGitHubRepositoryAppPinResponseSchema,
  ListGitHubRepositoriesResponse: listGitHubRepositoriesResponseSchema,
  GitHubRepositoryWriteResponse: githubRepositoryWriteResponseSchema,
  ListAgentGitHubRepositoriesResponse:
    listAgentGitHubRepositoriesResponseSchema,
  PickAgentGitHubRepositoryResponse: pickAgentGitHubRepositoryResponseSchema,
  GetSlackAppResponse: getSlackAppResponseSchema,
  RecheckSlackAppEventsResponse: recheckSlackAppEventsResponseSchema,
  GetSlackAppManifestResponse: getSlackAppManifestResponseSchema,
  SlackAppSettings: slackAppSettingsSchema,
  GetSlackNoticeResponse: getSlackNoticeResponseSchema,
  SetConversationRolloutRequest: setConversationRolloutRequestSchema,
  AgentProactive: agentProactiveSchema,
  SetAgentProactiveRequest: setAgentProactiveRequestSchema,
  ShadowDayResults: shadowDayResultsSchema,
  GetSlackAppBotsResponse: getSlackAppBotsResponseSchema,
  PutSlackAppBotsRequest: putSlackAppBotsRequestSchema,
  CreateSlackAppResponse: createSlackAppResponseSchema,
  DeleteSlackAppResponse: deleteSlackAppResponseSchema,
  ListWorkspaceSlackAppsResponse: listWorkspaceSlackAppsResponseSchema,
  ListSlackAppApprovalsQuery: listSlackAppApprovalsQuerySchema,
  ListSlackAppApprovalsResponse: listSlackAppApprovalsResponseSchema,
  StartSlackAppApprovalRequest: startSlackAppApprovalRequestSchema,
  StartSlackInstallResponse: startSlackInstallResponseSchema,
  CompleteSlackInstallResponse: completeSlackInstallResponseSchema,
  SlackSystemApp: slackSystemAppSchema,
  CompleteSlackSystemAppInstallResponse:
    completeSlackSystemAppInstallResponseSchema,
  DisconnectSlackSystemAppResponse: disconnectSlackSystemAppResponseSchema,
  TestSlackSystemAppResponse: testSlackSystemAppResponseSchema,
  SlackEventsResponse: slackEventsResponseSchema,
  SlackInteractionResponse: slackInteractionResponseSchema,
  PasswordResetResponse: passwordResetResponseSchema,
  AuthMeResponse: authMeResponseSchema,
  UpdateAuthMeRequest: updateAuthMeRequestSchema,
  MarkViewSeenRequest: markViewSeenRequestSchema,
  InstallationLimitsResponse: installationLimitsResponseSchema,
  MemberLimitsResponse: memberLimitsResponseSchema,
  LimitsResponse: limitsResponseSchema,
  ExecutionQueueFlow: executionQueueFlowSchema,
  UsageSummaryResponse: usageSummaryResponseSchema,
  UsageOutcomesResponse: usageOutcomesResponseSchema,
  UsageAchievementsResponse: usageAchievementsResponseSchema,
  UsageSeriesResponse: usageSeriesResponseSchema,
  UsageBreakdownResponse: usageBreakdownResponseSchema,
  UsageAgentCostsResponse: usageAgentCostsResponseSchema,
  UsagePeopleResponse: usagePeopleResponseSchema,
  UsageSeatTimeResponse: usageSeatTimeResponseSchema,
  UsageSessionsResponse: usageSessionsResponseSchema,
  UsageToolsResponse: usageToolsResponseSchema,
  UsageToolCallsResponse: usageToolCallsResponseSchema,
  ...MODEL_CALL_RESPONSE_COMPONENTS,
  SessionUsageResponse: sessionUsageResponseSchema,
  ListSessionOutputsResponse: listSessionOutputsResponseSchema,
  ListSessionCheckpointsResponse: listSessionCheckpointsResponseSchema,
  ListSessionHandoffsResponse: listSessionHandoffsResponseSchema,
  ListTurnToolCallsResponse: listTurnToolCallsResponseSchema,
  ListAgentsResponse: listAgentsResponseSchema,
  CountAgentsResponse: countAgentsResponseSchema,
  ListAchievementCategoriesResponse: listAchievementCategoriesResponseSchema,
  AchievementCategoryChangeResponse: achievementCategoryChangeResponseSchema,
  ListAchievementTypesResponse: listAchievementTypesResponseSchema,
  AchievementTypeChangeResponse: achievementTypeChangeResponseSchema,
  ListAchievementRulesResponse: listAchievementRulesResponseSchema,
  AchievementRuleChangeResponse: achievementRuleChangeResponseSchema,
  AchievementJudgeResponse: achievementJudgeResponseSchema,
  AchievementJudgeChangeResponse: achievementJudgeChangeResponseSchema,
  SettingsDocument: settingsDocumentSchema,
  SettingsTodo: settingsTodoSchema,
  ExportSettingsResponse: exportSettingsResponseSchema,
  ImportSettingsQuery: importSettingsQuerySchema,
  ImportSettingsResponse: importSettingsResponseSchema,
  ListSettingsConnectionsResponse: listSettingsConnectionsResponseSchema,
  ListSettingsModelPricesResponse: listSettingsModelPricesResponseSchema,
  CreateSettingsConnectionRequest: createSettingsConnectionRequestSchema,
  SetConnectionModelsRequest: setConnectionModelsRequestSchema,
  SetConnectionModelBillingRequest: setConnectionModelBillingRequestSchema,
  SetSettingsCredentialRequest: setSettingsCredentialRequestSchema,
  SettingsChangeResponse: settingsChangeResponseSchema,
  SettingsConnectionImpactResponse: settingsConnectionImpactResponseSchema,
  DiscoverConnectionModelsResponse: discoverConnectionModelsResponseSchema,
  AgentDetail: agentDetailSchema,
  SaveAgentResponse: saveAgentResponseSchema,
  DeleteAgentResponse: deleteAgentResponseSchema,
  SaveAgentSettingsResponse: createAgentReleaseResponseSchema,
  ActivateAgentResponse: activateAgentResponseSchema,
  RequestBodyInvalidDetails: requestBodyInvalidDetailsSchema,
  CreateApiKeyResponse: createApiKeyResponseSchema,
  ListApiKeysResponse: listApiKeysResponseSchema,
  RevokeApiKeyResponse: revokeApiKeyResponseSchema,
  ListMemberApiKeysResponse: listMemberApiKeysResponseSchema,
  RevokeMemberApiKeyRequest: revokeMemberApiKeyRequestSchema,
  RevokeMemberApiKeyResponse: revokeMemberApiKeyResponseSchema,
  ListTeamsResponse: listTeamsResponseSchema,
  TeamDetail: teamDetailSchema,
  TeamPublicDetail: teamPublicDetailSchema,
  GetTeamResponse: getTeamResponseSchema,
  TeamChangeResponse: teamChangeResponseSchema,
  DeleteTeamResponse: deleteTeamResponseSchema,
  AgentUsage: agentUsageSchema,
  PutAgentUsageResponse: putAgentUsageResponseSchema,
  AgentCallerLimits: agentCallerLimitsSchema,
  PutAgentCallerLimitsResponse: putAgentCallerLimitsResponseSchema,
  AgentAdmins: agentAdminsViewSchema,
  AgentAdminChangeResponse: agentAdminChangeResponseSchema,
  SetAgentManagingTeamResponse: setAgentManagingTeamResponseSchema,
  ManagingTeamChangePreview: managingTeamChangePreviewSchema,
  GetManagingTeamReviewResponse: getManagingTeamReviewResponseSchema,
  ListAdministeredAgentsResponse: listAdministeredAgentsResponseSchema,
  ListOwnerlessAgentsResponse: listOwnerlessAgentsResponseSchema,
  AssignOwnerlessAgentAdminResponse: assignOwnerlessAgentAdminResponseSchema,
  ListConnectionOptionsResponse: listConnectionOptionsResponseSchema,
  ListUsableAgentsResponse: listUsableAgentsResponseSchema,
  ListMyTeamsResponse: listMyTeamsResponseSchema,
  WorkspaceMcpServer: workspaceMcpServerSchema,
  WorkspaceMcpServerList: workspaceMcpServerListSchema,
  DiscoverWorkspaceMcpServerRequest: discoverWorkspaceMcpServerRequestSchema,
  DiscoverWorkspaceMcpServerResponse: discoverWorkspaceMcpServerResponseSchema,
  CreateWorkspaceMcpServerRequest: createWorkspaceMcpServerRequestSchema,
  CreateApiConnectionRequest: createApiConnectionRequestSchema,
  CreateApiConnectionResponse: createApiConnectionResponseSchema,
  UpdateApiConnectionRequest: updateApiConnectionRequestSchema,
  UpdateApiConnectionResponse: updateApiConnectionResponseSchema,
  PutApiConnectionKeyRequest: putApiConnectionKeyRequestSchema,
  PutApiConnectionKeyResponse: putApiConnectionKeyResponseSchema,
  DeleteApiConnectionResponse: deleteApiConnectionResponseSchema,
  ListApiConnectionsResponse: listApiConnectionsResponseSchema,
  ListAgentApiConnectionsResponse: listAgentApiConnectionsResponseSchema,
  PutWorkspaceMcpBearerTokenRequest: putWorkspaceMcpBearerTokenRequestSchema,
  PutWorkspaceMcpOAuthClientRequest: putWorkspaceMcpOAuthClientRequestSchema,
  StartWorkspaceMcpOAuthResponse: startWorkspaceMcpOAuthResponseSchema,
  CompleteWorkspaceMcpOAuthRequest: completeWorkspaceMcpOAuthRequestSchema,
  DisconnectWorkspaceMcpServerResponse:
    disconnectWorkspaceMcpServerResponseSchema,
  DeleteWorkspaceMcpServerResponse: deleteWorkspaceMcpServerResponseSchema,
  PersonalMcpConnection: personalMcpConnectionSchema,
  PersonalMcpConnectionList: personalMcpConnectionListSchema,
  DisconnectPersonalMcpConnectionResponse:
    disconnectPersonalMcpConnectionResponseSchema,
  AgentWorkspaceMcpServerList: agentWorkspaceMcpServerListSchema,
  AgentMcpConnectionResponse: agentMcpConnectionResponseSchema,
  DisconnectAgentMcpConnectionResponse:
    disconnectAgentMcpConnectionResponseSchema,
  EgressDestination: egressDestinationSchema,
  EgressDestinationList: egressDestinationListSchema,
  CreateEgressDestinationRequest: createEgressDestinationRequestSchema,
  DeleteEgressDestinationResponse: deleteEgressDestinationResponseSchema,
  EgressCaStatus: egressCaStatusSchema,
  RotateEgressCaRequest: rotateEgressCaRequestSchema,
  RotateEgressCaResponse: rotateEgressCaResponseSchema,
  ImagePackageList: imagePackageListSchema,
  EgressAllowRequest: egressAllowRequestSchema,
  CreateEgressAllowRequest: createEgressAllowRequestSchema,
  CreateEgressAllowRequestResponse: createEgressAllowRequestResponseSchema,
  DecideEgressAllowRequest: decideEgressAllowRequestSchema,
  ReturnOpenEgressAllowRequests: returnOpenEgressAllowRequestsSchema,
  ReturnOpenEgressAllowRequestsResponse:
    returnOpenEgressAllowRequestsResponseSchema,
  ListEgressAllowRequestsResponse: listEgressAllowRequestsResponseSchema,
  ListAgentEgressAllowRequestsResponse:
    listAgentEgressAllowRequestsResponseSchema,
  SkillList: skillListSchema,
  RegisterSkillRequest: registerSkillRequestSchema,
  RegisterSkillResponse: registerSkillResponseSchema,
  RegisterSkillRepositoryRequest: registerSkillRepositoryRequestSchema,
  RegisterSkillRepositoryResponse: registerSkillRepositoryResponseSchema,
  SkillRepositoryList: skillRepositoryListSchema,
  SkillRepositoryDetail: skillRepositoryDetailSchema,
  RemoveSkillRepositoryResponse: removeSkillRepositoryResponseSchema,
  CheckSkillRepositoryResponse: checkSkillRepositoryResponseSchema,
  PutSkillRepositoryRefRequest: putSkillRepositoryRefRequestSchema,
  PutSkillRepositoryRefResponse: putSkillRepositoryRefResponseSchema,
  SetSkillRepositoryAccessRequest: setSkillRepositoryAccessRequestSchema,
  SetSkillRepositoryAccessResponse: setSkillRepositoryAccessResponseSchema,
  PutSkillRepositorySkillSwitchRequest:
    putSkillRepositorySkillSwitchRequestSchema,
  PutSkillRepositorySkillSwitchResponse:
    putSkillRepositorySkillSwitchResponseSchema,
  SkillRepositoryUsage: skillRepositoryUsageSchema,
  RevertSkillResponse: revertSkillResponseSchema,
  GitHubWebhookResponse: githubWebhookResponseSchema,
  SkillVersionFiles: skillVersionFilesSchema,
  ReviewSkillVersionRequest: reviewSkillVersionRequestSchema,
  SkillVersionChangeResponse: skillVersionChangeResponseSchema,
  PutSkillAttachmentRequest: putSkillAttachmentRequestSchema,
  SkillAttachmentResponse: skillAttachmentResponseSchema,
  PutSkillDefaultInstallRequest: putSkillDefaultInstallRequestSchema,
  SkillDefaultInstallResponse: skillDefaultInstallResponseSchema,
  AgentSkillList: agentSkillListSchema,
  PutAgentWorkspaceMcpServersRequest: putAgentWorkspaceMcpServersRequestSchema,
  PutAgentWorkspaceMcpServersResponse:
    putAgentWorkspaceMcpServersResponseSchema,
  PutAgentWorkspaceMcpToolsRequest: putAgentWorkspaceMcpToolsRequestSchema,
  PutAgentWorkspaceMcpToolsResponse: putAgentWorkspaceMcpToolsResponseSchema,
  PutWorkspaceMcpToolsRequest: putWorkspaceMcpToolsRequestSchema,
  ConnectWorkspaceMcpServerRequest: connectWorkspaceMcpServerRequestSchema,
  PutWorkspaceMcpToolsResponse: putWorkspaceMcpToolsResponseSchema,
  PutWorkspaceMcpDefaultInstallRequest:
    putWorkspaceMcpDefaultInstallRequestSchema,
  PutWorkspaceMcpDefaultInstallResponse:
    putWorkspaceMcpDefaultInstallResponseSchema,
  PutWorkspaceMcpAcceptedAuthKindsRequest:
    putWorkspaceMcpAcceptedAuthKindsRequestSchema,
  PutWorkspaceMcpConnectionLayersRequest:
    putWorkspaceMcpConnectionLayersRequestSchema,
  PutWorkspaceMcpAcceptedAuthKindsResponse:
    putWorkspaceMcpAcceptedAuthKindsResponseSchema,
  LinkAgentIdentityResponse: linkAgentIdentityResponseSchema,
  ListAgentIdentitiesResponse: listAgentIdentitiesResponseSchema,
  RevokeAgentIdentityResponse: revokeAgentIdentityResponseSchema,
  ListSlackBindingsResponse: listSlackBindingsResponseSchema,
  GetSlackJudgmentsResponse: getSlackJudgmentsResponseSchema,
  ListConversationTurnsResponse: listConversationTurnsResponseSchema,
  ReadConversationTurnResponse: readConversationTurnResponseSchema,
  ConversationAuditReadResponse: conversationAuditReadResponseSchema,
  ListFollowUpsResponse: listFollowUpsResponseSchema,
  CancelFollowUpResponse: cancelFollowUpResponseSchema,
  ListWatchesResponse: listWatchesResponseSchema,
  CancelWaitResponse: cancelWaitResponseSchema,
  ListSessionRestartsResponse: listSessionRestartsResponseSchema,
  RearmSessionWaitResponse: rearmSessionWaitResponseSchema,
  StartTaskProposalResponse: startTaskProposalResponseSchema,
  ListTaskProposalsResponse: listTaskProposalsResponseSchema,
  ListDmMessagesResponse: listDmMessagesResponseSchema,
  ListDmTopicsResponse: listDmTopicsResponseSchema,
  ReadDmTopicResponse: readDmTopicResponseSchema,
  PostDmMessageRequest: postDmMessageRequestSchema,
  PostDmMessageResponse: postDmMessageResponseSchema,
  ResendDmMirrorResponse: resendDmMirrorResponseSchema,
  ListMemoryHarvestRefusalsResponse: listMemoryHarvestRefusalsResponseSchema,
  ListMemoryHeldRevisionsResponse: listMemoryHeldRevisionsResponseSchema,
  MemoryHeldRevisionResponse: memoryHeldRevisionResponseSchema,
  MemoryIndexResponse: memoryIndexResponseSchema,
  ListMemoryUnplacedFilesResponse: listMemoryUnplacedFilesResponseSchema,
  MemoryUnplacedFileResponse: memoryUnplacedFileResponseSchema,
  PreviewMemoryUnplacedFilesResponse: previewMemoryUnplacedFilesResponseSchema,
  MoveMemoryUnplacedFilesResponse: moveMemoryUnplacedFilesResponseSchema,
  MoveMemoryFilesBackResponse: moveMemoryFilesBackResponseSchema,
  DeleteMemoryUnplacedFilesResponse: deleteMemoryUnplacedFilesResponseSchema,
  AgentMemoryAccessResponse: agentMemoryAccessResponseSchema,
  AgentDmSettings: agentDmSettingsSchema,
  AgentWebSearch: agentWebSearchSchema,
  AgentChannelSearch: agentChannelSearchSchema,
  AgentEmergencyStopPreview: agentEmergencyStopPreviewSchema,
  AgentEmergencyStopResponse: agentEmergencyStopResponseSchema,
  ReenableAgentResponse: reenableAgentResponseSchema,
  AgentBudgetLimitResponse: agentBudgetLimitResponseSchema,
  PutAgentBudgetLimitResponse: putAgentBudgetLimitResponseSchema,
  ListAgentBudgetsResponse: listAgentBudgetsResponseSchema,
  ListAgentBudgetAlertsResponse: listAgentBudgetAlertsResponseSchema,
  ListRoutinesResponse: listRoutinesResponseSchema,
  ListRepositoryDockerNoticesResponse:
    listRepositoryDockerNoticesResponseSchema,
  PreviewRoutineRequest: previewRoutineRequestSchema,
  RoutineCounts: routineCountsSchema,
  CreateRoutineRequest: createRoutineRequestSchema,
  RoutineReceiptResponse: routineReceiptResponseSchema,
  PauseRoutineResponse: pauseRoutineResponseSchema,
  SetRoutineChannelsRequest: setRoutineChannelsRequestSchema,
  SetRoutineChannelsResponse: setRoutineChannelsResponseSchema,
  SaveRoutineInstructionsRequest: saveRoutineInstructionsRequestSchema,
  EditRoutineRequest: editRoutineRequestSchema,
  RunRoutineResponse: runRoutineResponseSchema,
  GetRoutineQuery: getRoutineQuerySchema,
  RoutineDetail: routineDetailSchema,
  DeleteRoutineResponse: deleteRoutineResponseSchema,
  PutAgentMemoryAccessRequest: putAgentMemoryAccessRequestSchema,
  PreviewMemoryUnplacedFilesRequest: previewMemoryUnplacedFilesRequestSchema,
  MoveMemoryUnplacedFilesRequest: moveMemoryUnplacedFilesRequestSchema,
  MoveMemoryFilesBackRequest: moveMemoryFilesBackRequestSchema,
  DeleteMemoryUnplacedFilesRequest: deleteMemoryUnplacedFilesRequestSchema,
  MemoryCeiling: memoryCeilingSchema,
  EraseMemoryRevisionResponse: eraseMemoryRevisionResponseSchema,
  GetSlackInstructionsHeadResponse: getSlackInstructionsHeadResponseSchema,
  PutSlackBindingResponse: putSlackBindingResponseSchema,
  ResolveSlackBindingResponse: resolveSlackBindingResponseSchema,
  EmergencyStopSlackBindingResponse: emergencyStopSlackBindingResponseSchema,
  ReenableSlackBindingResponse: reenableSlackBindingResponseSchema,
  RemoveSlackBindingResponse: removeSlackBindingResponseSchema,
  SearchSlackChannelsResponse: searchSlackChannelsResponseSchema,
  LookupSlackChannelsResponse: lookupSlackChannelsResponseSchema,
  OpenApiDocument: openApiDocumentResponseSchema,
} satisfies Record<string, z.ZodType>;

export const OPENAPI_TAGS = [
  {
    name: "Health",
    description: "Check process health, readiness and API metadata.",
  },
  {
    name: "Auth",
    description:
      "Discover the API, sign in (including by redeeming an invite) and manage authenticated browser sessions.",
  },
  {
    name: "Sessions",
    description: "Create sessions and inspect their state and usage.",
  },
  {
    name: "Messages & turns",
    description: "Send session input and inspect turn history and results.",
  },
  {
    name: "Events",
    description: "Stream durable session events.",
  },
  {
    name: "Pending requests",
    description: "List and answer pending permission and question requests.",
  },
  {
    name: "Pushes & pull requests",
    description:
      "Read what a session pushed to GitHub, and open, change and comment on the pull requests of its branches.",
  },
  {
    name: "GitHub work",
    description:
      "Start, read and rerun GitHub Actions runs in a session's repository, as the agent's settings and the workspace ceiling allow.",
  },
  {
    name: "Session control",
    description:
      "Stop, pause, resume, close or interrupt a session's execution.",
  },
  {
    name: "Recovery",
    description:
      "Resolve sessions that require a recovery decision. Whoever may control a session (`controllable` on its detail) also gives up its unknown turn (`abandon`) or its lost context (`start_fresh`); the other decisions are an operator's and take `sessions:recover`, from a cookie session or an API key.",
  },
  {
    name: "Admin",
    description:
      "See and stop every session of the workspace, read a session outside its share with an audited reason, decide recovery for any session, and end the frozen sessions of disabled members without reading them. Admins, signed in. Every operation here refuses an API key except the recovery decision, which also takes a key holding `sessions:recover`, but only for sessions the key can already see.",
  },
  {
    name: "Members",
    description:
      "Invite people, change member roles and issue password reset links. Admins, from a browser session.",
  },
  {
    name: "Teams",
    description:
      "Group people into teams; a team named an agent's admin makes every member of it one. Admins change teams, from a browser session. A person added joins at once, without accepting.",
  },
  {
    name: "Workspace settings",
    description:
      "Settings of one workspace: how long authorization decisions are kept, its Slack apps, app configuration token and guest access, its GitHub Apps, repositories and Packages, and its own remote MCP servers. Signed-in people only; who may read or change each one is in its description.",
  },
  {
    name: "Audit log",
    description:
      "The workspace's access decisions and command receipts, newest first, as pages or as one NDJSON export. Admins only, signed in; reading it is itself recorded.",
  },
  {
    name: "Achievements",
    description:
      "The workspace's achievement categories, types and rules, and the judge that decides the rules it asks. Every member reads them; admins change them, signed in.",
  },
  {
    name: "Installation settings",
    description:
      "Provider connections, repository credentials and the remote MCP server catalog of the whole installation, the settings document that exports and imports them, where Slack's events enter, and the execution settings every workspace runs under. A workspace admin, signed in. API keys are refused.",
  },
  {
    name: "Slack callbacks",
    description:
      "The request URLs Slack calls for each agent's app, for events and for interactivity. Slack signs every request; people and API keys do not call them.",
  },
  {
    name: "GitHub callbacks",
    description:
      "The webhook URL GitHub calls for the workspaces' GitHub Apps, so Git skills learn of a push. GitHub signs every delivery; people and API keys do not call it.",
  },
  {
    name: "Agents",
    description:
      "Write agent cards, save settings on a provider connection and activate them. Admins, and each agent's own admins.",
  },
  {
    name: "Linked accounts",
    description:
      "Link and unlink the caller's own Slack account through Sign in with Slack.",
  },
  {
    name: "API keys",
    description:
      "Issue and revoke keys, never above what the issuer holds. Signed-in people only.",
  },
  {
    name: "Limits & receipts",
    description:
      "Inspect installation limits and asynchronous command receipts.",
  },
] as const;

type ComponentName =
  | keyof typeof requestComponents
  | keyof typeof responseComponents;

type ApiTagName = (typeof OPENAPI_TAGS)[number]["name"];

// Scalar renders these as the sections of the reference sidebar.
const OPENAPI_TAG_GROUPS = [
  { name: "Getting started", tags: ["Auth", "API keys"] },
  { name: "Agents", tags: ["Agents", "Slack callbacks"] },
  {
    name: "Sessions",
    tags: [
      "Sessions",
      "Messages & turns",
      "Events",
      "Pending requests",
      "Session control",
      "Pushes & pull requests",
      "GitHub work",
    ],
  },
  {
    name: "Workspace management",
    tags: [
      "Members",
      "Teams",
      "Linked accounts",
      "Workspace settings",
      "GitHub callbacks",
      "Audit log",
      "Achievements",
    ],
  },
  { name: "Administration", tags: ["Admin", "Recovery"] },
  {
    name: "Operations",
    tags: ["Installation settings", "Health", "Limits & receipts"],
  },
] as const satisfies readonly { name: string; tags: readonly ApiTagName[] }[];

export type RouteDeclaration = {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  operationId: string;
  tag: ApiTagName;
  summary: string;
  description?: string;
  scope?: "read" | "write" | "approve" | "control" | "recover";
  // Who may call: `scope` routes take an API key or a cookie session,
  // `auth: "session"` routes only a cookie session (a `scope` beside it is the
  // signed-in role's check, never a key's), `auth: "public"` routes sit
  // outside the auth middleware. Default: scope present →
  // both credentials; absent → public probe.
  auth?: "public" | "session";
  // A cookie-only route that no console screen calls yet.
  screenPending?: true;
  // A public route that sets the session cookie needs the CSRF header from
  // every caller (login CSRF), not only from cookie principals.
  csrf?: "always";
  query?: ComponentName;
  body?: ComponentName;
  form?: true;
  // Parsed with the body schema by openapi.test.ts.
  requestExample?: unknown;
  success:
    | {
        status: 200 | 201 | 202;
        schema: ComponentName;
        sse?: boolean;
        // Also answered as `application/x-ndjson` (on `Accept`), one line of
        // this schema each.
        ndjson?: ComponentName;
        description?: string;
        // Parsed with `schema` by openapi.test.ts.
        example?: unknown;
      }
    // A file download: the body is the file's bytes, not JSON. `text/csv` is
    // written as it is read, so its size is not told first.
    | { status: 200; download: true | "text/csv"; description: string }
    // A picture a page draws: the body is its bytes, in one of these formats.
    | { status: 200; image: readonly string[]; description: string }
    | { status: 204; description?: string }
    // A retired route: it answers only its errors, so no success is listed.
    | { status: 204; never: true; description?: undefined };
  errors: number[];
  errorCodes?: Partial<Record<number, readonly ApiErrorCode[]>>;
  // Appended to ERROR_CODE_WHEN's sentence where a code is narrower here.
  errorNotes?: Partial<Record<ApiErrorCode, string>>;
  lastEventId?: boolean;
  // Optimistic concurrency: `If-Match` names the version the caller read, the
  // resource's `revision`.
  ifMatch?: "revision";
  // An `If-Match` checked only when it is sent, described in these words.
  ifMatchSent?: string;
  // The service checks `scope` itself, so it can record the refusal; the
  // /v1 scope table leaves the route alone. The document still shows it.
  scopeCheckedBy?: "service";
  // Most POSTs are commands and take Idempotency-Key; auth endpoints do not.
  idempotent?: false;
  // Kept only to answer old callers until it is removed.
  deprecated?: true;
};

const CONFLICTS = [400, 401, 404, 409];
const WRITTEN_TO_GITHUB_NOTES = {
  BAD_REQUEST:
    "Also when the text holds what looks like a secret (`refusal: secret_found`): `details.places` names the field and line of each, never the value, and nothing was sent.",
  BACKEND_UNAVAILABLE:
    "Here: the check of the text for secrets did not finish and nothing was sent (`refusal: secret_check_unfinished`), or GitHub refused or failed the call, after waiting out any rate limit it named (at most two retries).",
};
const GITHUB_WRITE_MEMBERS_ONLY =
  "With `reason_code: member_approval_only` when a guest, or someone who can't be confirmed as a member, asks for it in a session that counts as a member's work, signed in or with a personal key.";
// Every sign-in route that takes a token (setup, invite, reset, provider).
const TOKEN_REQUESTS_LIMITED =
  "More than 30 of these requests from one client network (an IPv4 address or an IPv6 /64) within a minute, whatever they answered (`Retry-After` is the time left).";

const COMMON_ERROR_CODES: Partial<Record<number, readonly ApiErrorCode[]>> = {
  400: ["BAD_REQUEST"],
  401: ["UNAUTHORIZED"],
  403: ["FORBIDDEN"],
  404: ["NOT_FOUND"],
  408: ["REQUEST_TIMEOUT"],
  410: ["CURSOR_EXPIRED"],
  413: ["PAYLOAD_TOO_LARGE"],
  422: ["UNSUPPORTED_CAPABILITY"],
  429: ["RATE_LIMITED"],
  500: ["INTERNAL_ERROR"],
  503: ["BACKEND_UNAVAILABLE"],
};

// Example values shared across declarations, so the examples read as one
// session's story.
const EXAMPLE_SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const EXAMPLE_RECEIPT_ID = "c4a1e9d2-7b3f-4e8a-a6c5-1d2e3f4a5b6c";
const EXAMPLE_MODEL_CALL_ID = "7d0c5a1e-2f4b-4c9a-8e6d-1b3f5a7c9e02";

const EXAMPLE_GITHUB_INSTALLATION_SUMMARY = {
  id: 4242,
  account: "acme",
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  role: "author",
  permissions: { contents: "write", pull_requests: "write", metadata: "read" },
  repository_count: 1,
};

const EXAMPLE_PULL_REQUEST_SETTINGS = {
  formatting: "on",
  default_template: null,
  template_mode: "repository_first",
  session_link: "url",
} as const;

const EXAMPLE_GITHUB_CONNECTION = {
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  role: "author",
  name: "werft-agent",
  app_id: 123456,
  html_url: "https://github.com/apps/werft-agent",
  owner: { login: "acme", type: "organization" },
  permissions: {
    contents: "write",
    pull_requests: "write",
    actions: "write",
    metadata: "read",
  },
  key_status: "ok",
  installations: [
    {
      id: 4242,
      account: "acme",
      account_type: "organization",
      status: "approval_pending",
      detail: {
        connection_id: "019a0000-0000-7000-8000-0000000000b1",
        role: "author",
        account_id: 9919,
        permissions: {
          contents: "write",
          pull_requests: "write",
          metadata: "read",
        },
        approval: "pending",
        repository_count: 37,
        repository_selection: "selected",
        html_url:
          "https://github.com/organizations/acme/settings/installations/4242",
        created_at: "2026-10-01T09:00:00.000Z",
        suspended_at: null,
      },
    },
  ],
  installations_read_at: "2026-11-02T09:00:00.000Z",
  check: { state: "ok", checked_at: "2026-11-02T09:00:00.000Z" },
};
const EXAMPLE_USER_ID = "3e7f1a90-5c2d-4b8e-8f61-2a9d0c4b7e35";
const EXAMPLE_AGENT_ID = "8d2c4f1a-6b3e-4a9d-b7c5-2e1f0a9b8c7d";
const EXAMPLE_HIDDEN_CONVERSATION = {
  id: "a2c4e6f8-0b1d-4f3a-9c5e-7d8b9a0c1e2f",
  state: "hidden",
  reason: "sensitive",
  hidden_at: "2026-12-24T10:00:00Z",
  hidden_by_user_id: EXAMPLE_USER_ID,
  delete_reason: null,
  delete_after: null,
  deleted_at: null,
  deletion_released_at: null,
  name_id: EXAMPLE_SESSION_ID,
  restorable: false,
  conversation: null,
};
const EXAMPLE_ROUTINE = {
  id: "2f6c8e1a-4b7d-4c9e-a1f3-6d8b0c2e4a57",
  agent_id: EXAMPLE_AGENT_ID,
  name: "Yesterday's failed deploys",
  instructions: "Sum up yesterday's failed deploys and who is looking at each.",
  schedule: { kind: "weekdays", time: "09:00" },
  time_zone: "Asia/Seoul",
  channel_id: "C0123456789",
  thread_ts: null,
  run_token_max: 200000,
  kind: "task",
  sources: null,
  state: "on",
  paused_reason: null,
  next_run_at: "2026-12-15T00:00:00.000Z",
  consecutive_misses: 0,
  created_by_user_id: EXAMPLE_USER_ID,
  created_at: "2026-12-14T02:10:00.000Z",
  revision: 0,
};
const ROUTINE_WHO_SEES =
  "Whoever may read the agent sees its routines, instructions and watched places included; a Slack guest's `sources` leave out the channels. Someone who made the routine but may not read the agent gets `instructions` and `sources` null in the answer to stopping or making one.";
const EXAMPLE_WORKSPACE_MCP_SERVER_ID = "6a1f0c2e-9b4d-4e7a-8c3f-1d5e7b9a2c40";
const EXAMPLE_PERSONAL_MCP_CONNECTION = {
  server_id: EXAMPLE_WORKSPACE_MCP_SERVER_ID,
  name: "tracker",
  accepted_auth_kinds: ["oauth", "bearer"],
  connection: {
    state: "active",
    auth_kind: "oauth",
    reauth_reason: null,
    connected_at: "2026-11-15T01:00:00.000Z",
    granted_scope: "read:issues",
    access_expires_at: "2026-11-15T02:00:00.000Z",
  },
  bearer_last4: null,
  tool_count: 12,
};
const EXAMPLE_WORKSPACE_MCP_SERVER = {
  id: EXAMPLE_WORKSPACE_MCP_SERVER_ID,
  name: "tracker",
  url: "https://mcp.example.com/v1/mcp",
  auth_kind: "oauth",
  accepted_auth_kinds: ["oauth"],
  redirect_uri: `https://console.example.ts.net/settings/workspace/mcp-servers/${EXAMPLE_WORKSPACE_MCP_SERVER_ID}/callback`,
  oauth: {
    issuer: "https://auth.example.com",
    scope: "read:issues write:issues offline_access",
    client_registration: "dcr",
    client_id: "werft-example-client",
    has_client_secret: false,
    dcr_supported: true,
  },
  bearer: null,
  connection: {
    state: "active",
    reauth_reason: null,
    connected_by: { user_id: EXAMPLE_USER_ID, display_name: "Ada" },
    connected_at: "2026-11-15T01:00:00.000Z",
    granted_scope: "read:issues write:issues offline_access",
    access_expires_at: "2026-11-15T02:00:00.000Z",
  },
  tool_default: "read_only",
  tools: [
    {
      name: "search_issues",
      description: "Search issues by text.",
      read_only: true,
      choice: null,
      allowed: true,
    },
    {
      name: "close_issue",
      description: "Close an issue.",
      read_only: false,
      choice: null,
      allowed: false,
    },
  ],
  tools_skipped: 0,
  tools_read_at: "2026-11-15T01:00:01.000Z",
  tools_unlistable: null,
  default_install: true,
  created_by: { user_id: EXAMPLE_USER_ID, display_name: "Ada" },
  created_at: "2026-11-15T00:59:00.000Z",
};
const EXAMPLE_AGENT_WORKSPACE_MCP_SERVER = {
  server_id: EXAMPLE_WORKSPACE_MCP_SERVER_ID,
  name: "tracker",
  on: true,
  state: "active",
  connected_by: { user_id: EXAMPLE_USER_ID, display_name: "Ada" },
  tool_count: 2,
  tool_default: "read_only",
  tools: [
    {
      name: "search_issues",
      read_only: true,
      workspace_allowed: true,
      agent_blocked: false,
    },
    {
      name: "close_issue",
      read_only: false,
      workspace_allowed: false,
      agent_blocked: false,
    },
  ],
  agent_connection: {
    allowed: true,
    workspace_allowed: true,
    accepted_auth_kinds: ["bearer", "oauth"],
    auth_kind: null,
    bearer_last4: null,
    state: "none",
    reauth_reason: null,
    connected_by: null,
    connected_at: null,
    tool_count: null,
  },
};
const AGENT_MCP_CONNECTION_MANAGERS =
  "Agent managers signed in to the console as a person; never an API key.";
const AGENT_MCP_CONNECTION_USE =
  "The agent's calls use it in Slack channels whose agent account is on with no guest or person of another organization in them, and, while everyone who had a say is on the agent's managing team, an admin of the agent or a workspace admin, in direct messages and in web sessions only its owner or the agent's managing team sees; elsewhere they use the workspace's.";
const WORKSPACE_MCP_MANAGERS =
  "Admins signed in to the console as a person; never an API key.";
/** What a save that names the values it began from answers, over newer ones. */
const savedSince = (...fields: string[]) =>
  `Send what you last read as ${fields.map((field) => `\`${field}\``).join(" and ")}: if someone else saved since, the call answers 412 \`VERSION_MISMATCH\` and changes nothing.`;
const PERSONAL_MCP_CALLERS =
  "Any member signed in to the console as a person, for their own connection only; never an API key.";
const PERSONAL_MCP_SERVER = `${PERSONAL_MCP_CALLERS} A server that no agent the caller may use has on answers 404, as a missing one does; when they connected it before, everything but its disconnect answers 400 \`no_agent\`.`;
const EGRESS_DESTINATION_MANAGERS =
  "Workspace owners and admins signed in to the console as a person; anyone else, and any API key, is 403.";
const EGRESS_DENIAL_LINES =
  "The latest refused first (ties by agent, host and port, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. The host and port are kept, never a path, with why: `reasons`, `methods` and `hints` each say once what is among the line's refusals, and `last_reason` is why the latest was refused. `not_listed` is an address no allowed address covers; the other reasons are of an allowed address the proxy read a request to and refused (`method`, `path`, `blocked`, `traversal`, `rule_error`, `websocket`), or whose certificate the tool did not finish TLS with (`tls_handshake_failed`), or a model call that carried the web search tool while web search is off for the agent (`web_search_off`, on the model connection's host). Of a request to an API connection's address: `not_connected` (no connection is on for it), `foreign_key` (a key slot held another value), `keyless` (it opens only to the given key), `key_rules` (the key is not set to go with this method or path, so allowing the address changes nothing), `look_around`, `two_connections`, `place` (guests or other organizations may take part), `no_key` and `key_unusable`; `method`, `path`, `traversal` and `blocked` are used there too. Of a session's own request to GitHub's API: `github_read_only` (a request that writes carried its token, which only reads), `github_api_only` (a GitHub Enterprise Server takes only API requests with that token), `github_unavailable` (no GitHub App token could be issued), `access_lost` (whoever asked can no longer use the session) and `budget_spent` (the agent's monthly budget is 0 or spent). A host longer than a DNS name may be is refused before any connection and kept cut to its first 253 characters. The hint `git_fetch` says a git clone or fetch was among them. A line stays after the workspace's audit retention (`audit_retention_days`) passes its last refusal.";
const SINCE_PRESENT_TEAM =
  "Of an agent that changed its managing team, anyone but the workspace's admins reads only what came since the present team has it.";
const EGRESS_ACCESS_ROUTES_NOTE =
  "`route` is how it went out: `forward` for an address an admin allowed, `repository` for a git clone or fetch (`route_ref` is the repository's catalog id), `packages` for a public package registry (`route_ref` is the registry's name). Pass `route` to read one route alone. `connections` counts the tunnels that stood, or the requests for plain HTTP, git and packages; it and the byte totals are added a few seconds after the access, so a line the proxy has not reported yet reads 0. The host and port are kept, never a path, a query, a header or a body. A host longer than a DNS name may be is kept cut to its first 253 characters. `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400.";
const EXAMPLE_EGRESS_ACCESS_LINE = {
  route: "packages",
  route_ref: "npm",
  host: "registry.npmjs.org",
  port: 443,
  network: "public",
  connections: 412,
  bytes_sent: 183_204,
  bytes_received: 25_839_117,
};
const EXAMPLE_EGRESS_ACCESS_SUMMARY = {
  ...EXAMPLE_EGRESS_ACCESS_LINE,
  agent_id: EXAMPLE_AGENT_ID,
  first_on: "2026-12-08",
  last_on: "2026-12-11",
  turns: 3,
};
const EGRESS_REQUEST_FILE =
  "It is UTF-8 CSV with a byte order mark and its headings in `language`. Times are UTC. A path is cut at its `?`. The requests of sessions the caller may not view are not in it, not even as a total. A text that begins as a spreadsheet's formula does (`=`, `+`, `-` or `@`, wide ones too and after any spaces, a tab or a line break) has `'` put before it. It is written as it is read, and what the caller may see is asked again all along: a file that breaks off, the caller having signed out or a read having failed, ends in an error and not as a whole one.";
const EXAMPLE_EGRESS_REQUEST = {
  id: "0b8a2f4e-6c1d-4f9a-9d3b-5e7a1c2b4d6f",
  agent_id: EXAMPLE_AGENT_ID,
  agent_name: "Release helper",
  session_id: "6f1d9c3a-2b7e-4a85-8c40-1e9d5f7a3b21",
  turn_id: "3",
  requester_kind: "user",
  requester_id: "9a4c7e21-5b3d-4f68-a1c9-2d8e6f0b7a53",
  requester_name: "Kim Minji",
  connection_id: "c2e5a8b1-7d4f-4c36-9a20-8f1b3d6e9c47",
  connection_name: "Metrics",
  identity: null,
  key_level: "workspace",
  key_version: 1,
  method: "GET",
  host: "metrics.example.com",
  port: 443,
  path: "/v1/query?range=***",
  path_truncated: false,
  allowed_at: "2026-12-11T02:40:05.000Z",
  ended_at: "2026-12-11T02:40:05.400Z",
  status: 200,
  bytes_sent: 420,
  bytes_received: 1830,
  end_reason: "done",
};
const EXAMPLE_EGRESS_DENIAL_SUMMARY = {
  agent_id: EXAMPLE_AGENT_ID,
  host: "api.example.com",
  port: 443,
  first_denied_at: "2026-12-08T09:12:44.000Z",
  last_denied_at: "2026-12-11T02:40:05.000Z",
  denied_turns: 3,
  reasons: ["method"],
  last_reason: "method",
  methods: ["POST"],
  hints: ["git_fetch"],
};
const EXAMPLE_EGRESS_DESTINATION_ID = "3e7b1c90-4d2a-4f6e-9a58-c0d1e2f3a4b5";
const EXAMPLE_EGRESS_DESTINATION = {
  id: EXAMPLE_EGRESS_DESTINATION_ID,
  agent_id: null,
  host: "api.example.com",
  port: 443,
  network: "public",
  source: "console",
  methods: null,
  path_patterns: [],
  created_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
  created_at: "2026-12-08T01:00:00.000Z",
};
const EGRESS_CA_KEY_NOTE =
  "Only public certificates are ever answered: no response, receipt or log line holds a private key.";
const EXAMPLE_EGRESS_CA_STATUS = {
  items: [
    {
      id: "5a0c9e17-2b6d-4c3f-8e41-7d9a0b1c2e3f",
      state: "current",
      fingerprint: "9f2c".repeat(16),
      certificate:
        "-----BEGIN CERTIFICATE-----\nMIIB6TCCAZCgAwIBAgIQ...\n-----END CERTIFICATE-----\n",
      created_at: "2026-12-14T01:00:00.000Z",
      expires_at: "2028-12-13T01:00:00.000Z",
      trusted_until: null,
    },
  ],
  waiting: false,
};
const EXAMPLE_EGRESS_ALLOW_REQUEST_ID = "8c2f4a1e-6b3d-4e9f-a017-2d5c7e9b1f30";
const EXAMPLE_EGRESS_ALLOW_REQUEST = {
  id: EXAMPLE_EGRESS_ALLOW_REQUEST_ID,
  host: "api.example.com",
  port: 443,
  state: "open",
  agents: [
    {
      agent_id: EXAMPLE_AGENT_ID,
      requested_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
      note: "The release notes fetch needs it",
      first_denied_at: "2026-12-08T09:12:44.000Z",
      last_denied_at: "2026-12-11T02:40:05.000Z",
      recorded_denied_turns: 3,
      denied_methods: ["POST"],
      requested_at: "2026-12-11T03:00:00.000Z",
    },
  ],
  created_at: "2026-12-11T03:00:00.000Z",
  decided_by: null,
  decided_at: null,
  scope: null,
  reason: null,
  last_returned: null,
};
const EGRESS_ALLOW_REQUEST_PAGE =
  "The latest asked first (ties by id), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400.";
const EGRESS_RECORDED_DENIED_TURNS =
  "Each ask carries the agent's refusals of the address as recorded when it asked: `first_denied_at`, `last_denied_at` and `recorded_denied_turns`, the recorded turns it was refused in, not connection attempts. The same attempt refused the same destination again within 5 seconds of the proxy's earlier answer is recorded once, so `recorded_denied_turns` can be below the turns that were refused. `denied_methods` names the methods those refusals were refused for, where the proxy read the request; it is left out when none was read and on an ask from before it was kept.";
const EXAMPLE_SKILL_REPOSITORY_ID = "5b8d2f60-9c1e-4a37-b2d4-6e0f1a3c5d79";
const EXAMPLE_SKILL_REPOSITORY = {
  id: EXAMPLE_SKILL_REPOSITORY_ID,
  repository_id: 123456789,
  repository: "acme/skills",
  source_name: "skills",
  ref: "main",
  generation: 1,
  access: "public",
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  installation_id: 4242,
  owner_id: 9919,
  license: "Apache-2.0",
  state: "active",
  last_commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
  last_sync: {
    at: "2026-11-28T09:00:00.000Z",
    trigger: { kind: "register", user_id: EXAMPLE_USER_ID },
    commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
    result: "listed",
    issues: [],
  },
  checking: false,
  discovery: "marketplace",
  plugins: [
    {
      name: "release-skills",
      external: false,
      paths: ["skills/release-notes"],
    },
  ],
  skill_count: 1,
  attention_count: 0,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-11-28T09:00:00.000Z",
  removed_by: null,
  removed_at: null,
};
const EXAMPLE_SKILL_REPOSITORY_DETAIL = {
  repository: EXAMPLE_SKILL_REPOSITORY,
  skills: [
    {
      id: "0e4a7c19-3b5d-4f82-9a6c-1d2e3f4a5b6c",
      path: "skills/release-notes",
      name: "release-notes",
      skill_name: "skills:release-notes",
      description: "Drafts release notes from merged pull requests.",
      license: "Apache-2.0",
      status: "off",
      issues: [],
      name_owner: null,
      name_shared: false,
      present: true,
      enabled: false,
      current_version_id: null,
      pending_version: null,
      notice: null,
      last_check: null,
      tree_sha: "9d1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
      file_count: 3,
      size_bytes: 4096,
      has_scripts: false,
    },
  ],
};
const SKILL_REPOSITORY_LISTING =
  "The listing reads the tree of the ref's commit once. A repository with `.claude-plugin/marketplace.json` at its root lists only the skill directories its plugins name (`discovery` `marketplace`): each plugin's `source` is a path in the repository and its `skills` are paths under it, or, without `skills`, every directory `skills/*` under the source holding a `SKILL.md` file; a path two plugins name is one entry. A plugin whose source is not a path (a GitHub repository, a URL, a package) names no skill and is kept by its name with `plugins[].external` true. A named path with no `SKILL.md`, or that is no directory, is listed with `missing_skill_file`, and one through a symlink or a submodule with `unsupported_entry_kind`. A marketplace file over 64 KiB by the tree's size (`marketplace_too_large`, not fetched); one that is no regular file or sits under a `.claude-plugin` that is a symlink or a submodule, not JSON in UTF-8, without a `plugins` array, or with a plugin lacking a `name` or a `source` (`marketplace_invalid`); or a path that is absolute or holds a `..` step, a backslash or a NUL (`path_outside_repository`) refuses the whole listing, which never falls back to the folders. Without the file (no `.claude-plugin` directory, or a plain file of that name) every directory holding a `SKILL.md` is one entry (`discovery` `folders`). Of the contents only that file and the `SKILL.md` files are read, with the parser an upload meets: each entry has its `name`, `description` and `license`. What the tree alone refuses is judged before any `SKILL.md` is fetched and listed in the entry's `issues` (`status` `unavailable` while it is switched off): a symlink or a submodule (by the entry's mode), a path the checker never accepts, another `SKILL.md` below it, more than 255 files, a file over 1 MiB, more than 8 MiB together, or a `SKILL.md` over 64 KiB, which is not fetched. A name another skill of the workspace holds is `conflict`. A tree GitHub cut short, a skill directory whose path is over 1024 bytes (`path_too_long`), or more than 4 MiB of `SKILL.md` files to fetch (by the tree's sizes; one over 64 KiB is not fetched and not counted) refuse the whole listing. Skill directories, plugins and the paths plugins name are not counted.";
const SKILL_REPOSITORY_CHECK =
  "After a listing that reads (`listed`), every skill switched on is checked at that commit: its files are read, the checker an upload meets and then the automatic gate judge them, away from the API's event loop, and only content that passes is stored, as the skill's next version, waiting for an admin's approval (`pending_version`); the version the skill had stays current until then. The gate refuses a file that is neither UTF-8 text nor one of nine media types (`file_type`), tag characters and bidi overrides or isolates (`hidden_override`), and what the rules of the secret check match (`secret`, by rule and path, never the value); the rest it reports (`warnings`, `notices`). Refused content is not stored, the version the skill had stays current, and the skill's `last_check` says why: `blocked`, `rejected` (the checker's `issues`), `source_missing`, `github_unavailable`, `gate_unavailable` (the gate or the scan gave no answer, which is never a pass), `withheld` (the content is a version a manager rejected or archived), `baseline_changed` (another version was approved or rejected while the gate ran) or `name_conflict`. Content that is an earlier version a person approved over a check's pass becomes its current version again; other earlier content waits for approval again once the check passes it, unless a manager rejected or archived it. A repository whose owning account is no longer the one that registered it is not read at all (`last_sync.result` `owner_changed`): its skills keep the versions they have and take no update until it is removed and registered again. Each check asks GitHub, before any of the repository's data, whether it still reads as its `access` says. Read through `installation`, an installation of its App must still cover it, unsuspended and granted contents; else nothing is read (`access_lost`), the versions its skills have stay in use, and a version waiting cannot be approved (`repository_unreadable`). The App installed again on it moves the repository and its skills' source rows to the new installation under a new `generation`, and the check goes on with it. Read as `public`, an installation of its App that covers it now stops the check before anything is read (`access_changed`), as that installation's token would read the repository even once it turned private: an admin reads it with the installation (`POST /v1/workspace/skill-repositories/{id}/access`). A repository that follows a branch or a tag is also checked about once a day. GitHub's rate limit, at any step, fails nothing: the check stops there, the listing and the skills' checks read before stay, and `last_sync.result` is `github_waiting` with `retry_at`, when the limit resets; the daily pass, which runs every 10 minutes, reads the repository again after that, and a limit met again waits for its next reset. A reset more than a day off is not waited for: the repository is read again at the usual daily time, and `retry_at` is that time.";
const SKILL_GITHUB_WAIT =
  "Here GitHub's rate limit adds `details.retry_at`, when it resets: send the request again after it. Nothing is scheduled.";
const SKILL_MANAGERS = "Admins signed in to the console as a person.";
const SKILL_REPOSITORY_IF_MATCH =
  "The repository's `generation` as last read, as a number (an entity tag's quotes are allowed). One the repository has left since (it was removed, registered again or pointed at another ref) answers `412 VERSION_MISMATCH` and nothing is written or started. A repository removed and not registered again answers `400` `repository_removed` first, whatever this says. Optional for now: a call without it is not checked against a generation. A later release requires it.";
const SKILL_REPOSITORY_MISMATCH =
  "Here `If-Match` named another `generation` than the repository's now: it was removed, registered again or pointed at another ref since it was read (`reason_code` `repository_changed`, `details.current_generation`). Read it again and send the change again.";
const EXAMPLE_SKILL_VERSION_ID = "7c3e9a1f-2d4b-4e6a-8f0c-5b1d3e7a9c20";
const EXAMPLE_SKILL_VERSION = {
  id: EXAMPLE_SKILL_VERSION_ID,
  name: "release-notes",
  version: 2,
  digest: "9f2c4e6a8b0d1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e1a3c5b7d9f2e",
  source: "upload",
  git: null,
  size_bytes: 4608,
  has_scripts: true,
  description: "Writes release notes from the merged pull requests",
  review: "approved",
  registered_by: EXAMPLE_USER_ID,
  registered_at: "2026-11-20T09:00:00.000Z",
  reviewed_by: "5b9e2d7c-1a4f-4c3b-9e8d-7f6a5b4c3d21",
  reviewed_at: "2026-11-20T10:00:00.000Z",
  archived_at: null,
  current: true,
};
const EXAMPLE_SKILL_ATTACHMENT = {
  name: "release-notes",
  scope: "workspace",
  agent_id: null,
  attachment: {
    version_id: EXAMPLE_SKILL_VERSION_ID,
    follows: false,
    mode: "required",
  },
  receipt_id: EXAMPLE_RECEIPT_ID,
};
const EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY = {
  configured: true,
  last4: "a9f3",
  updated_at: "2026-10-23T09:00:00Z",
  updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  urls: {
    redirect_url: "https://werft.example.com/settings/linked-accounts/slack",
    events_url_template: "https://werft.example.com/v1/slack/events/{agent_id}",
  },
  state: "active",
  expires_at: "2026-10-23T21:00:00Z",
  issuer: { user_id: "U0ISSUER", team_id: "T0TEAM" },
};
const EXAMPLE_AUTHOR_GITHUB_APP = {
  app_id: 123456,
  slug: "acme-agents",
  name: "Acme agents",
  html_url: "https://github.com/apps/acme-agents",
  private_key: {
    updated_at: "2026-10-30T09:00:00Z",
    updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  },
  created_at: "2026-10-30T09:00:00Z",
  updated_at: "2026-10-30T09:00:00Z",
};
const EXAMPLE_REVIEWER_GITHUB_APP = {
  role: "reviewer",
  app_id: 234567,
  slug: "acme-reviewer",
  name: "Acme reviewer",
  html_url: "https://github.com/apps/acme-reviewer",
  private_key: {
    updated_at: "2026-10-30T09:00:00Z",
    updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  },
  created_at: "2026-10-30T09:00:00Z",
  updated_at: "2026-10-30T09:00:00Z",
  permissions: {
    contents: "read",
    metadata: "read",
    pull_requests: "write",
  },
  permissions_checked_at: "2026-10-30T09:00:00Z",
  warnings: [],
};
const EXAMPLE_SLACK_APP_REDIRECT = `https://console.example.ts.net/agents/${EXAMPLE_AGENT_ID}/slack/callback`;
const EXAMPLE_SLACK_APP = {
  id: "6a1d3e5f-2b4c-4d8e-9f0a-1b2c3d4e5f60",
  kind: "agent",
  agent_id: EXAMPLE_AGENT_ID,
  state: "created",
  app_id: "A0B1C2D3E4F",
  client_id: "1234567890.9876543210",
  redirect_url: EXAMPLE_SLACK_APP_REDIRECT,
  created_by_token_user: "U0ISSUER",
  created_at: "2026-10-23T09:00:00Z",
  updated_at: "2026-10-23T09:00:00Z",
  secrets: {
    slack_signing_secret: {
      configured: true,
      last4: "c3d4",
      updated_at: "2026-10-23T09:00:00Z",
      updated_by: null,
    },
    slack_client_secret: {
      configured: true,
      last4: "e5f6",
      updated_at: "2026-10-23T09:00:00Z",
      updated_by: null,
    },
    slack_bot_token: {
      configured: false,
      last4: null,
      updated_at: null,
      updated_by: null,
    },
  },
};
const EXAMPLE_SLACK_APP_APPROVAL = {
  slack_app_id: EXAMPLE_SLACK_APP.id,
  agent: { id: EXAMPLE_SLACK_APP.agent_id, name: "Release notes" },
  team_name: "Platform",
  state: "needs_approval",
  missing_features: [{ feature: "reactions", scopes: ["reactions:write"] }],
  last_started: null,
  last_approved: {
    at: "2026-10-24T09:05:00Z",
    by: {
      user_id: "7a9c1e3b-5d6f-4c8d-9e0f-6a8b0c2d4e5f",
      display_name: "Mina Park",
    },
  },
};
const EXAMPLE_SLACK_AUTHORIZE_URL = `https://slack.com/oauth/v2/authorize?${new URLSearchParams(
  {
    client_id: EXAMPLE_SLACK_APP.client_id,
    scope: BOT_SCOPES.join(","),
    redirect_uri: EXAMPLE_SLACK_APP_REDIRECT,
  },
)}`;
const EXAMPLE_WORKSPACE = {
  id: "9d2c4e61-8a3b-4f70-b1e5-6c0a7d3f2b98",
  slug: "acme",
  name: "Acme",
  settings: {
    dispatch_model: null,
    kill_switch: false,
    daily_cost_limit_usd: null,
    idle_pause_minutes: 30,
    audit_retention_days: 90,
    slack_guest_enabled: false,
    web_fetch_preflight: false,
    audit_slack_text_hidden: false,
    personal_mcp_review_all: false,
    channel_history_days: 7,
    channel_history_posts: 50,
    channel_search: true,
    shared_channel_calls: true,
    shared_channel_tools: false,
    shared_channel_files: false,
    achievement_judge: {
      connection_id: null,
      threshold: 0.9,
      on_evidence: true,
      every_n_turns: null,
      on_idle: false,
      transcript: "recent",
      daily_budget_usd: 1,
      max_per_session: 20,
    },
  },
  created_at: "2026-10-01T09:00:00Z",
};
const ALL_SCOPES = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
  "sessions:recover",
];
const EXAMPLE_POLICY = {
  version: 1,
  workspace_id: EXAMPLE_WORKSPACE.id,
  groups: [],
  roles: [],
  assignments: [
    {
      target: { kind: "user", id: EXAMPLE_USER_ID },
      roles: [],
      groups: [],
      permissions: [{ action: "agent.create", effect: "deny" }],
    },
  ],
};
const EXAMPLE_TEAM_ID = "019a0000-0000-7000-8000-00000000b0a1";
const EXAMPLE_TEAM_MEMBER_ID = "5b9e2d7c-1a4f-4c3b-9e8d-7f6a5b4c3d21";
const EXAMPLE_TEAM = {
  id: EXAMPLE_TEAM_ID,
  workspace_id: EXAMPLE_WORKSPACE.id,
  name: "research admins",
  member_count: 2,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-10-23T09:00:00Z",
  revision: 3,
  managing_slack_channel_id: null,
};
const EXAMPLE_AGENT_ADMINS = {
  users: [
    {
      user_id: EXAMPLE_USER_ID,
      email: "ada@example.com",
      display_name: "Ada Owner",
      created_by: EXAMPLE_USER_ID,
      created_at: "2026-10-23T09:00:00Z",
    },
  ],
  teams: [
    {
      team_id: EXAMPLE_TEAM_ID,
      name: EXAMPLE_TEAM.name,
      member_names: ["Ada Owner", "Grace Member"],
      created_by: EXAMPLE_USER_ID,
      created_at: "2026-10-24T09:00:00Z",
    },
  ],
  managing_team: {
    team_id: "4d7b1c9e-2f3a-4b8d-9c6e-1a5f7d3b8e20",
    name: "Platform",
    member_names: ["Ada Owner"],
  },
};
const EXAMPLE_FORMER_TEAM = {
  team_id: EXAMPLE_AGENT_ADMINS.managing_team.team_id,
  name: EXAMPLE_AGENT_ADMINS.managing_team.name,
};
const EXAMPLE_OWN_SECRET = {
  id: "7f2c4e6a-8b1d-4c3e-9a5f-6d7e8f9a0b1c",
  name: "release-bot",
  hosts: [{ host: "api.example.com", port: 443 }],
  fields: [
    {
      field_no: 1,
      env_name: "RELEASE_BOT_TOKEN",
      placement: "bearer",
      param_name: null,
      fake_prefix: "",
      fake_length: null,
    },
  ],
  methods: null,
  path_patterns: [],
  updated_at: "2026-12-01T09:00:00.000Z",
  updated_by: EXAMPLE_USER_ID,
};
const EXAMPLE_OWN_CONNECTIONS = {
  secrets: [EXAMPLE_OWN_SECRET],
  addresses: [],
  mcp_servers: [],
  repositories: [{ id: "web", name: "acme/web" }],
};
const EXAMPLE_TEAM_REVIEW = {
  from: EXAMPLE_FORMER_TEAM,
  to: { team_id: EXAMPLE_TEAM_ID, name: EXAMPLE_TEAM.name },
  changed_at: "2026-12-24T05:16:00.000Z",
  cut: EXAMPLE_OWN_CONNECTIONS,
  paused_routine_count: 2,
  removed_admins: ["Grace Member"],
  revoked_api_key_count: 1,
  cancelled_request_count: 1,
  earlier_api_key_count: 0,
  to_review: ["connections", "repositories", "routines"],
};
const TEAM_PAGES =
  "By `name`, then `id`, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. A team renamed while the pages are read can show twice or not at all; every other team shows once.";

const ACHIEVEMENT_CATEGORY_EXAMPLE = {
  id: "5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  name: "Delivery",
  position: 0,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-11-02T01:00:00.000Z",
  archived_at: null,
  archived_by: null,
};
const ACHIEVEMENT_TYPE_EXAMPLE = {
  id: "6c2f3d4e-5a6b-4c7d-9e8f-0a1b2c3d4e5f",
  key: "design_doc",
  name: "Design doc",
  evidence_kind: "out_file",
  builtin: false,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-11-02T01:00:00.000Z",
  archived_at: null,
  archived_by: null,
};
const ACHIEVEMENT_RULE_REQUEST_EXAMPLE = {
  category_id: ACHIEVEMENT_CATEGORY_EXAMPLE.id,
  title: "Design doc written",
  type_id: ACHIEVEMENT_TYPE_EXAMPLE.id,
  definition:
    "A design document for a change the session made: it says what changes and why.",
  judge: "luna",
};
const ACHIEVEMENT_RULE_EXAMPLE = {
  id: "7d3a4e5f-6b7c-4d8e-8f9a-1b2c3d4e5f60",
  family_id: "8e4b5f6a-7c8d-4e9f-9a0b-2c3d4e5f6a71",
  version: 1,
  ...ACHIEVEMENT_RULE_REQUEST_EXAMPLE,
  agent_ids: null,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-11-02T01:00:00.000Z",
  superseded_by: null,
  disabled_at: null,
  disabled_by: null,
};
const ACHIEVEMENT_JUDGE_EXAMPLE = EXAMPLE_WORKSPACE.settings.achievement_judge;
const ACHIEVEMENT_MANAGERS =
  "Admins (`achievement_rule.manage`), signed in; API keys are refused. Until the installation has a decision model (an enabled `openai_decisions` connection) this is 409 DECISION_MODEL_REQUIRED.";

const SETTINGS_DOCUMENT_EXAMPLE = {
  version: 2,
  connections: {
    "anthropic-main": {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", stored: true },
    },
    "anthropic-console": {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", stored: true, last4: "x9Qa" },
    },
  },
  repositories: {
    "docs-site": {
      url: "https://github.com/acme/docs-site.git",
      branch: "main",
      auth: { kind: "github_app" },
    },
  },
  mcp_servers: {
    linear: {
      url: "https://mcp.linear.app/mcp",
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth"],
      connection_layers: ["workspace", "agent", "user"],
      tool_default: "read_only",
      tools: {},
      default_install: true,
    },
  },
  api_connections: {},
  egress: [
    {
      kind: "allow",
      host: "status.example.com",
      port: 443,
      methods: ["GET", "HEAD"],
      path_patterns: [],
    },
  ],
  settings: { web_search: true },
};

const NOTICE_MANAGER =
  "Admins (`workspace.manage`), signed in; an API key is 403 whatever its scopes.";

const EXAMPLE_LOST_CHECKPOINT_NOTICE_ID =
  "5b2e8c1d-4f7a-4a3b-9e6d-0c1f2a3b4d5e";
const LOST_CHECKPOINT_NOTICES_EXAMPLE = {
  notices: [
    {
      id: EXAMPLE_LOST_CHECKPOINT_NOTICE_ID,
      forgotten_at: "2026-11-24T09:12:44.000Z",
      sessions: 3,
    },
  ],
};

const SETTINGS_MANAGERS =
  "A workspace admin (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes.";

const EXAMPLE_MONITORING_CONNECTION = {
  target: { destination: "datadog", site: "us5.datadoghq.com" },
  has_credential: true,
  state: "partly_failing",
  last_sent_at: "2026-01-01T00:01:00.000Z",
  signals: [
    {
      signal: "logs",
      last_sent_at: "2026-01-01T00:01:00.000Z",
      failure: null,
    },
    {
      signal: "traces",
      last_sent_at: "2026-01-01T00:00:00.000Z",
      failure: {
        reason: "too_many_requests",
        status: 429,
        at: "2026-01-01T00:01:00.000Z",
      },
    },
  ],
  from_environment: false,
  updated_at: "2026-01-01T00:00:00.000Z",
};

const EXAMPLE_CONVERSATION_RUNTIME_TOKEN = {
  id: "0d3f6b1a-52c7-4e0a-9b8e-7a1f4c2d9e60",
  seat: "werft-conversation-runtime-7c9d8b6f5-x2k4q",
  origin: "enrolled",
  enrolled_via: "kubernetes",
  pod_uid: "3a7e1c94-6b2d-4f08-8e5a-1d9c0b7f2a36",
  runtime_id: "c41b7e02-9f5a-4d3c-b6e8-0a2f1d7c5e94",
  created_at: "2026-12-16T09:00:00.000Z",
  first_used_at: "2026-12-16T09:00:01.000Z",
  turns_at_once: 8,
  reported_at: "2026-12-16T09:04:40.000Z",
  revoked_at: null,
  revoke_reason: null,
  held_turns: 1,
  responding: true,
} as const;

/** Every key at its default, nothing saved, on an installation that archives. */
const INSTALLATION_CONFIG_EXAMPLE = {
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => [
      key,
      {
        value: INSTALLATION_CONFIG[key].default,
        default: INSTALLATION_CONFIG[key].default,
        saved: false,
        blocked: false,
      },
    ]),
  ),
  session_archive: { available: true, reason: null },
  audit_export: {
    state: "off",
    reason: null,
    stopped_since: null,
    checked_at: null,
    waiting_rows: null,
    oldest_waiting_at: null,
    reading_earlier_rows: false,
    last_uploaded_at: null,
    object_lock: null,
  },
  budget_time_zone_change: null,
};
const LOGIN_PROVIDER_MANAGERS = `${SETTINGS_MANAGERS} Changing sign-in methods takes the workspace's primary owner (\`login_method.manage\`).`;
const KEPT_ADMIN_NOTE =
  "The person is the emergency admin (`details.reason_code: emergency_admin`: name another admin with PATCH /v1/login-settings first) or the primary owner (`primary_owner`: transfer primary owner first).";
const LOGIN_SETTINGS_EXAMPLE = {
  password_login: "on",
  emergency_admin: {
    user_id: "019a0000-0000-7000-8000-0000000000c1",
    email: "owner@example.com",
    display_name: "Owner",
    eligible: true,
  },
  enabled_providers: 1,
};
const LOGIN_PROVIDER_EXAMPLE = {
  id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
  display_name: "Keycloak",
  issuer: "https://idp.example.com/realms/acme",
  redirect_uri:
    "https://console.example.com/auth/callback/5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
  authorization_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/auth",
  token_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/token",
  jwks_uri: "https://idp.example.com/realms/acme/protocol/openid-connect/certs",
  userinfo_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/userinfo",
  endpoint_hosts: ["idp.example.com"],
  signing_algs: ["RS256"],
  pkce_advertised: true,
  discovery_checked_at: "2026-10-18T09:00:00Z",
  client_id: "werft-console",
  token_auth_method: "client_secret_basic",
  client_secret: { last4: "9f3a", updated_at: "2026-10-18T09:05:00Z" },
  pending_client_secret: null,
  allowed_domains: ["example.com"],
  jit_role: null,
  require_verified_email: true,
  state: "enabled",
  tested_at: "2026-10-18T09:10:00Z",
  revision: 4,
  created_at: "2026-10-18T09:00:00Z",
  updated_at: "2026-10-18T09:12:00Z",
} as const;
const SETTINGS_LIST =
  "The database's rows, disabled ones included, by id. A credential is shown as `stored` with its `last4`; never a value. `state`: `needs_value` (stored, no value yet), `unresolved` (the credential did not resolve on the replica that answered), `disabled`, else `active`. Changes nothing.";
const SETTINGS_CREATE =
  "The credential is the value in the request, required and at least 8 characters, sealed under this row alone in the same transaction as the row; a row is never made without it. The destination never changes after: another one is a new id. An id ever used (disabled rows count) is 409 `already_exists`; an entry the catalog's rules refuse is 400 `invalid_entry`.";
const SETTINGS_CREDENTIAL =
  "Seals a new value for a row that stores its own: rotating it or giving a `needs_value` row its first. Running sessions are not stopped. A repository with no credential of its own is 409 `not_stored`, a disabled row 409 `disabled`, except a disabled connection with no value yet, which takes its first so it can be enabled again. Writes a `set_settings_credential` receipt naming the last four characters.";
const SETTINGS_DISABLE_CONNECTION =
  "Nothing is deleted: the id stays taken and the stored value stays sealed. Agent settings on it stop running anything until it is enabled again. Disabling one already disabled is 409 `disabled`.";
const SETTINGS_ENABLE_CONNECTION =
  "Brings a disabled connection back: agent settings on it run again once the installation settings are read again. It is refused with 409 `not_disabled` when the row is in use, 409 `definition_active` when another connection in use is exactly what this one is (disable that one first), and 409 `needs_value` when its stored value is gone (disabling keeps it, so this is rare). The destination never changes. Writes an `enable_connection` receipt.";
const SETTINGS_CHANGE_EXAMPLE = (id: string) => ({
  id,
  receipt_id: "019a0000-0000-7000-8000-0000000000f3",
});
const SETTINGS_CONNECTION_EXAMPLE = {
  id: "anthropic-console",
  origin: "console",
  state: "active",
  kind: "anthropic",
  endpoint: "https://api.anthropic.com",
  billing: "per_token",
  auth_kind: "api_key",
  models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
  model_families: null,
  credential: { source: "stored", last4: "x9Qa" },
  created_at: "2026-11-04T03:00:00.000Z",
  disabled_at: null,
  model_billing: [
    {
      model: "claude-sonnet-5-6",
      billing: "per_token",
      basis: "table",
      changed_by: null,
      changed_at: null,
    },
    {
      model: "claude-haiku-5-5",
      billing: "per_token",
      basis: "table",
      changed_by: null,
      changed_at: null,
    },
  ],
};

const EXAMPLE_AGENT = {
  id: EXAMPLE_AGENT_ID,
  workspace_id: EXAMPLE_WORKSPACE.id,
  slug: "finance",
  name: "Finance analyst",
  description: "Reads the quarterly reports and flags outliers.",
  managing_team_id: EXAMPLE_TEAM_ID,
  managing_team_name: "Finance",
  status: "active",
  active_settings_id: null,
  activation_revision: -1,
  auto_model_migration: false,
  packages_enabled: false,
  security_level: "standard",
  docker_policy: "repository",
  dm_enabled: true,
  model_migration_failure: null,
  ownerless: false,
  ownerless_since: null,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-10-11T08:00:00Z",
  updated_at: "2026-10-11T08:00:00Z",
};
const EXAMPLE_SESSION_SUMMARY = {
  id: EXAMPLE_SESSION_ID,
  title: "Fix the flaky checkout test",
  routine_source: null,
  agent: {
    id: "8f6c1d2e-4b3a-4c5d-9e8f-7a6b5c4d3e2f",
    name: "Checkout fixer",
    settings_version_no: 3,
    settings_label: "2026-10-11_17:00:00",
    settings_is_active: true,
    settings_unapplied_reason: null,
    archived: false,
  },
  preview: false,
  agent_hidden: false,
  created_by: {
    user_id: "1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b",
    display_name: "Mina Park",
  },
  channel: "web",
  slack_permalink: null,
  slack_channel: null,
  revision: 7,
  admission_state: "active",
  status: "running",
  runtime: {
    kind: "claude_agent_sdk",
    version: "0.2.1",
    connection_id: "anthropic-main",
    model: "claude-sonnet-5-6",
    permission_mode: "auto",
  },
  model: "claude-sonnet-5-6",
  repository_id: "sample-app",
  repository: {
    id: "sample-app",
    full_name: "acme/sample-app",
    branch: "main",
  },
  current_turn_id: "3",
  queued_turn_count: 1,
  last_event_at: "2026-10-11T08:15:42Z",
  created_at: "2026-10-11T08:00:00Z",
  updated_at: "2026-10-11T08:15:40Z",
};
const EXAMPLE_SESSION_DETAIL = {
  ...EXAMPLE_SESSION_SUMMARY,
  execution: {
    backend: "local_docker",
    state: "running",
    observed_at: "2026-10-11T08:15:38Z",
  },
  checkpoint_revision: 2,
  pending_request_count: 0,
  attention: null,
  durability: {
    last_transcript_persisted_at: "2026-10-11T08:15:41Z",
    checkpoint_committed_at: "2026-10-11T08:10:02Z",
    checkpoint_revision: 2,
    last_completed_turn_id: "2",
    last_checkpointed_turn_id: "2",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
};
const EXAMPLE_TURN_SUMMARY = {
  turn_id: "1",
  session_id: EXAMPLE_SESSION_ID,
  status: "completed",
  message: "Add a health check endpoint and a test for it.",
  channel: "web",
  created_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
  slack_permalink: null,
  slack_channel: null,
  terminal_reason: null,
  error_code: null,
  checkpoint_revision: 2,
  created_at: "2026-10-11T08:00:00Z",
  started_at: "2026-10-11T08:00:05Z",
  ended_at: "2026-10-11T08:03:12Z",
};
const EXAMPLE_GIT_COMMIT = "4f2a9c1e7b3d5a8f0c6e2b9d1a4f7c3e5b8d0a2c";
const EXAMPLE_SESSION_PUSH = {
  id: "5b9e2c17-4f3a-4d6e-8a1b-7c0d9e2f3a41",
  session_id: EXAMPLE_SESSION_ID,
  turn_id: "1",
  repository_id: "sample-app",
  ref: "refs/heads/add-retry-to-sync",
  previous_commit: null,
  commit: EXAMPLE_GIT_COMMIT,
  state: "pushed",
  reason: null,
  sent_at: "2026-10-11T08:30:00Z",
};
const EXAMPLE_PULL_REQUEST = {
  session_id: EXAMPLE_SESSION_ID,
  repository_id: "sample-app",
  number: 42,
  url: "https://github.com/acme/sample-app/pull/42",
  head: "add-retry-to-sync",
  base: "main",
  created_at: "2026-10-11T08:40:00Z",
  receipt_id: "a7b8c9d0-e1f2-4a3b-8c4d-5e6f7a8b9c0d",
};
const ACCEPTED_RECEIPT = {
  receipt_id: EXAMPLE_RECEIPT_ID,
  receipt_status: "accepted",
};
const RESERVED_HERE =
  "Reserved: this operation does not currently return it, because it accepts a session in that state.";

const SLACK_NOTICE_EXAMPLE = {
  rollout: "off",
  can_approve: true,
};

const AGENT_PROACTIVE_EXAMPLE = {
  state: "listening",
  listening_until: "2026-12-22T05:10:00Z",
  can_manage: true,
  switches_mention_path: false,
  unavailable: null,
};

const SHADOW_DAY_RESULTS_EXAMPLE = {
  items: [
    {
      agent_id: "8d2c4f1a-6b3e-4a9d-b7c5-2e1f0a9b8c7d",
      name: "Deploy keeper",
      started_at: "2026-12-21T05:10:00Z",
      ended_at: "2026-12-22T05:10:00Z",
      judged: 212,
      would_speak: 4,
      quiet: 208,
      examples: [
        {
          channel_id: "C0PAYMENTS",
          url: "https://slack.com/archives/C0PAYMENTS/p1766380320000100",
          judged_at: "2026-12-21T06:12:00Z",
        },
      ],
    },
  ],
};

export const API_ROUTE_DECLARATIONS = [
  {
    method: "get",
    path: "/healthz",
    operationId: "getHealth",
    tag: "Health",
    summary: "Process liveness",
    description:
      "Answers 200 while the process serves HTTP; it checks nothing else, not even the database. Use it as a liveness probe, and `/readyz` to decide whether to send traffic.",
    success: {
      status: 200,
      schema: "HealthResponse",
      description: "The process is up.",
      example: { status: "ok" },
    },
    errors: [],
  },
  {
    method: "get",
    path: "/readyz",
    operationId: "getReady",
    tag: "Health",
    summary: "DB, schema and config readiness",
    description:
      "Runs the readiness checks in order and stops at the first failure: `database` (the database answers), `schema` (the applied migrations include every migration of this build) and `config` (required settings and limits are valid). Use it as a readiness probe: a 503 means do not route traffic here. The execution backend is not checked. From the moment the process starts shutting down it answers 503 too. A ready answer may carry `detail`, facts an operator should know that do not make the instance unready; a key appears only while it applies. `checkpoints_forgotten_on_boot` is the number of sessions whose checkpoints a start gave up on an emptied object store (`CHECKPOINT_OBJECTS_LOST=forget`, test installations only), until an administrator closes the notice.",
    success: {
      status: 200,
      schema: "ReadyResponse",
      description: "Every check passed.",
      example: {
        status: "ready",
        checks: { database: "ok", schema: "ok", config: "ok" },
      },
    },
    errors: [503],
    errorCodes: { 503: ["NOT_READY"] },
  },
  {
    method: "get",
    path: "/v1/openapi.json",
    operationId: "getOpenApiDocument",
    tag: "Health",
    summary: "Generated OpenAPI document",
    description:
      "This document as JSON, the same content as `docs/openapi.json` in the repository.",
    auth: "public",
    success: {
      status: 200,
      schema: "OpenApiDocument",
      description: "The OpenAPI 3.1 document.",
      example: {
        openapi: "3.1.0",
        info: { title: "Werft API", version: OPENAPI_VERSION },
      },
    },
    errors: [],
  },
  {
    method: "get",
    path: "/v1",
    operationId: "getApiRoot",
    tag: "Auth",
    summary: "Check a credential and return its owner",
    description:
      "Checks a credential: answers 200 with the owner it authenticates as, or 401. It changes nothing; use it to test an API key before other calls.",
    scope: "read",
    success: {
      status: 200,
      schema: "ApiRootResponse",
      description: "The credential is valid.",
      example: {
        status: "ok",
        owner_id: "7b0e5c1e-2f4a-4d7e-9a51-3c6f0b8d2e14",
      },
    },
    errors: [401, 503],
  },
  {
    method: "post",
    path: "/v1/auth/setup-link/check",
    operationId: "checkSetupLink",
    tag: "Auth",
    summary: "Whether a setup link can still make the first admin",
    description:
      "The console asks this before it shows the first-admin form. A setup link is issued by the `setup-link` command only while no live admin exists, and stays valid for 24 hours, until it is used, or until the command issues a newer one. Does not spend the link.",
    auth: "public",
    body: "SetupLinkCheckRequest",
    requestExample: {
      setup_token: "setup-link-token-from-the-setup-link-command",
    },
    success: { status: 204, description: "The link is live." },
    errors: [400, 401, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED: "The link is unknown, expired, replaced or already used.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/bootstrap",
    operationId: "bootstrap",
    tag: "Auth",
    summary:
      "Create the first admin and default workspace, or recover an admin",
    description:
      "Allowed only with a live setup link, which the `admin bootstrap-owner` command issues for one email address only while no live admin exists (an admin whose account or membership is disabled is not live). `email` must be the address the link was issued for. The link is spent in the same transaction that makes the admin. On an empty installation it creates the workspace and writes a `bootstrap_admin` receipt naming the link. On an installation that already has users it adds or restores the admin in the existing workspace, ignores workspace_name and workspace_slug, revokes every web session in the workspace and writes a `recover_admin` receipt.",
    auth: "public",
    body: "BootstrapRequest",
    requestExample: {
      setup_token: "setup-link-token-from-the-setup-link-command",
      email: "owner@example.com",
      password: "correct horse battery staple",
      display_name: "Ada Owner",
      workspace_name: "Acme",
      workspace_slug: "acme",
    },
    success: {
      status: 201,
      schema: "BootstrapResponse",
      description:
        "The admin, the workspace and the membership are created, or the admin is restored in the existing workspace.",
      example: {
        user_id: EXAMPLE_USER_ID,
        workspace: EXAMPLE_WORKSPACE,
        role: "admin",
      },
    },
    errors: [400, 401, 403, 409, 413, 429, 503],
    errorCodes: { 409: ["BOOTSTRAP_DONE"] },
    errorNotes: {
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Password hashing also shares login's concurrency limit (\`Retry-After: 1\`).`,
      UNAUTHORIZED:
        "`setup_token` is missing, unknown, expired, replaced or already used; checked first, before the rest of the body.",
      FORBIDDEN:
        "`email` is not the address the setup link was issued for. The link stays live.",
      BOOTSTRAP_DONE:
        "The loser of two concurrent bootstraps with the same link: the other one made the admin.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/auth/login-methods",
    operationId: "listLoginMethods",
    tag: "Auth",
    summary: "How a person can sign in on this installation",
    description:
      "Whether password sign-in is open to everyone (`on`) or to the emergency admin alone (`emergency_only`), and the sign-in providers that are turned on (id and button label only). The login page offers these.",
    auth: "public",
    success: { status: 200, schema: "LoginMethodsResponse" },
    errors: [503],
  },
  {
    method: "post",
    path: "/v1/auth/login",
    operationId: "login",
    tag: "Auth",
    summary: "Email/password login; sets the session cookie",
    description:
      "Checks an email and password and starts a browser session: the response sets the `__Host-werft_session` cookie (HttpOnly, Secure, SameSite=Lax) for 14 days, and the expiry slides forward while the session is used, never past the installation's maximum for a sign-in counted from this login (GET /v1/credential-lifetimes, 90 days unless an admin changed it). A user keeps at most 10 live sessions; a new login drops the oldest. This is for the web app; scripts and servers use an API key.",
    auth: "public",
    csrf: "always",
    body: "LoginRequest",
    requestExample: {
      email: "owner@example.com",
      password: "correct horse battery staple",
    },
    success: {
      status: 200,
      schema: "LoginResponse",
      description:
        "Signed in; the response sets the session cookie. `scopes` are the ones the workspace role holds.",
      example: {
        user_id: EXAMPLE_USER_ID,
        workspace_id: EXAMPLE_WORKSPACE.id,
        role: "admin",
        scopes: ALL_SCOPES,
        expires_at: "2026-10-25T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED:
        "Unknown email, wrong password, or a user with no live workspace membership. While password sign-in is closed, also anyone but the emergency admin, right password or not: the answer does not tell which.",
      RATE_LIMITED:
        "Five failed logins for this email, or 20 failed password checks from one client network (an IPv4 address or an IPv6 /64), within 15 minutes lock that email or network until the window ends (`Retry-After` is the time left); a locked network gets the same answer whatever email it sends. Or too many logins are being checked at once (`Retry-After: 1`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/providers/{id}/start",
    operationId: "startProviderLogin",
    tag: "Auth",
    summary:
      "Begin sign-in with a provider; answers the provider's URL to open",
    description:
      "Sets a short-lived sealed cookie that binds the flow (state, nonce, PKCE verifier, the provider and its settings) to this browser. 404 when there is no such provider or it is turned off.",
    auth: "public",
    csrf: "always",
    success: {
      status: 200,
      schema: "StartProviderLoginResponse",
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft&redirect_uri=https%3A%2F%2Fconsole.example.ts.net%2Fauth%2Fcallback%2F5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b&scope=openid+email+profile&state=k3F0&nonce=p9Qz&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256",
      },
    },
    errors: [403, 404, 503],
    errorNotes: {
      NOT_FOUND: "No provider has this id, or it is turned off.",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/providers/{id}/invite/start",
    operationId: "startProviderInvite",
    tag: "Auth",
    summary:
      "Begin an invite's sign-up with a provider; answers the provider's URL to open",
    description:
      "For the person an invite was sent to, in place of choosing a password. The token goes in the body and is not spent here: the flow cookie binds the flow to the invite, and POST /v1/auth/oidc/callback spends it when the provider vouches for an account no user has yet. The account gets the invite's address and role, whatever address the provider reports. A revoked, replaced or expired token answers 410, an accepted one 409; an unknown token answers like a revoked one.",
    auth: "public",
    csrf: "always",
    body: "StartProviderInviteRequest",
    requestExample: {
      invite_token:
        "apv_0000000000000000000000000000000000000000000000000000000000000000",
    },
    success: {
      status: 200,
      schema: "StartProviderLoginResponse",
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 403, 404, 409, 410, 413, 429, 503],
    errorNotes: {
      NOT_FOUND: "No provider has this id, or it is turned off.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    errorCodes: { 409: ["INVITE_USED"], 410: ["INVITE_EXPIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/oidc/callback",
    operationId: "providerLoginCallback",
    tag: "Auth",
    summary: "Finish sign-in with a provider; sets the session cookie",
    description:
      'Posts what the provider returned to the redirect URI: `code`, `state`, `iss` when it sent one, and the `provider_id` from the redirect path. The flow cookie must open, match `state` and `provider_id`, be no older than ten minutes, and the provider must still be on with the settings the flow started under. The first matching rule then decides: an account already linked to the provider\'s (issuer, subject) signs in as its user; an address the provider vouches for (`email_verified` true) that already has an account is linked to that account, which signs in and gets a `link_login_method` receipt, the emergency admin included, unless the account is turned off or in no workspace (401), or already has another account of this issuer (409 LOGIN_LINK_REQUIRED, nothing joined), and what is linked this way is not confirmed (`confirmed` is false in GET /v1/auth/me/login-methods); otherwise a live invite for that address, or the provider\'s JIT setting, creates the account. Anything else answers 401 without saying why or whether an account exists; only a flow the browser did not bring back is told apart (see 401). In a sign-in, invite or link flow a provider that reports `email_verified` false answers 401, and so does one that reports no address or no `email_verified` true while the provider requires a verified email (`require_verified_email`); a provider test answers `outcome: "tested"` with `test.passed: false` and `test.reason` instead. An account outside the provider\'s allowed domains answers 403. Calls to providers share a concurrency limit, past which this answers 429. A flow started for an invite ends differently: the invite it was started with, if still live, makes the account with the invite\'s address and role whatever address the provider reports; an (issuer, subject) some user already has answers 409 ALREADY_EXISTS, an account that already has the invite\'s address is linked and signs in by the same rule as above only when the provider vouches for that same address, and otherwise answers 409 LOGIN_LINK_REQUIRED; none of these spends the invite, and only the link makes a session. A flow started from POST /v1/auth/me/login-methods/{provider_id}/link/start ends only in the session it was started from: it adds the (issuer, subject) to that session\'s user, makes no new session, and answers `outcome: "linked"`; an (issuer, subject) a user already has, or a second account of the same issuer for this user, answers 409 ALREADY_EXISTS. A flow started from POST /v1/auth/me/reauth/start also ends only in its own session. The `auth_time` of the id_token must fall within the time the flow took, and the account must be the one the session was signed in with. The action the flow was started for is then done in this request, and the answer is `outcome: "reauthenticated"` with that action. For `link_login_method` nothing is done yet: the response sets a new flow cookie and answers `outcome: "link_started"` with the `authorization_url` of the provider being connected, to send the browser to next. That flow then ends as one from link/start. A provider that sends no `auth_time` does not stop a link, but what is linked is then not confirmed: `confirmed` is false in GET /v1/auth/me/login-methods, it signs the person in, and it cannot be used to sign in again for any other action. No new session is made.',
    auth: "public",
    csrf: "always",
    body: "ProviderLoginCallbackRequest",
    requestExample: {
      provider_id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
      code: "4/0AeaYSHB",
      state: "k3F0",
      iss: "https://idp.example.com",
    },
    success: {
      status: 200,
      schema: "ProviderLoginCallbackResponse",
      description:
        "Signed in; the response sets the session cookie and clears the flow cookie. `scopes` are the ones the workspace role holds.",
      example: {
        outcome: "signed_in",
        user_id: EXAMPLE_USER_ID,
        workspace_id: EXAMPLE_WORKSPACE.id,
        role: "admin",
        scopes: ALL_SCOPES,
        expires_at: "2026-10-25T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED:
        "The flow cookie is missing, does not open, is older than ten minutes or was started for another provider or other settings; or the provider's answer does not prove who is signing in; or no rule admits the account; or a reauthentication was already used. The response does not say which, but for a flow this browser did not bring back (no flow cookie that opens, or for a test not the session it was started from): that one carries `details.reason_code: \"flow_elsewhere\"`, usually a flow started on another origin than the redirect URI's.",
      NOT_FOUND:
        "The provider is gone or was turned off after the flow started.",
      FORBIDDEN:
        "The request is not from the console's origin, or the account is outside the provider's allowed domains (`details.reason_code` is `domain_not_allowed`, in any flow). In a reauthentication flow, `details.reason_code` is `login_time_missing` when the provider sent no `auth_time` (a link goes on without it), `login_time_stale` when the sign-in it reports was not made for this flow, `other_account` when another account signed in than the session's, and `method_unconfirmed` when the session's way to sign in was itself linked without being confirmed (a link goes on). A caller who may no longer do the action also gets 403. Nothing is changed in any of these cases.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Or too many sign-ins are calling providers at once (\`Retry-After: 1\`).`,
      ALREADY_EXISTS:
        "An invite or a link flow only. `details.reason_code` is `login_method_linked` when a user already has this (issuer, subject), `issuer_linked` when the user linking already has another account of this issuer.",
      REVISION_CONFLICT:
        "A reauthentication flow only: the action no longer applies. For `transfer_primary_owner`, the other person is not an active admin of the workspace (`details.reason_code: not_eligible`).",
      REQUEST_STALE:
        "A reauthentication flow only, for `delete_conversation`: a deletion is already booked or under way (`details.reason_code: wrong_state`), or another number of sessions is hidden with it than the action's `session_count` (`sessions_changed`). `404` when the conversation is no longer hidden.",
    },
    errorCodes: {
      409: [
        "LOGIN_LINK_REQUIRED",
        "ALREADY_EXISTS",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
      ],
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/password-reset",
    operationId: "resetPassword",
    tag: "Auth",
    summary: "Set a new password with a one-time reset link",
    description:
      "Spends the token, sets the password, revokes every live web session of the user and writes a `reset_password` receipt. There is no failure window: the token cannot be guessed, and a shared one would let anyone lock recovery out; only the per-network request limit applies (429). While password sign-in is closed, a link an admin issued for anyone but the emergency admin answers 401 like a spent one; one issued for the emergency admin, who still signs in with a password, is taken. A link from the operator's recovery command is taken either way, for an admin with or without a password, and in the same transaction makes that admin the emergency admin. A link an admin issued that would otherwise be taken is checked again as it is used: when its issuer is no longer a live admin of the link's workspace, or the user has since become someone that issuer could not issue a link for (an admin of another workspace), it answers 403 and is revoked then, so it stays refused even if the issuer becomes an admin again. Losing the power revokes nothing ahead of use: the link is judged as things are when it is used. A spent, expired or revoked link, and one closed password sign-in refuses, answers 401 before this check and is left as it is.",
    auth: "public",
    body: "PasswordResetRequest",
    success: { status: 200, schema: "PasswordResetResponse" },
    errors: [400, 401, 403, 413, 429, 503],
    errorNotes: {
      FORBIDDEN:
        "`details.reason_code` is `reset_link_withdrawn`: the link was withdrawn as it was used. A new link comes only from an admin who may issue one, and no admin may issue one for someone who administers a workspace other than the link's. With no such admin, the operator's `reset-password` recovery command issues one for a user whose oldest live membership is an admin.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Or too many passwords are being hashed at once (\`Retry-After: 1\`).`,
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/members/{userId}/password-reset",
    operationId: "issuePasswordReset",
    tag: "Members",
    summary: "Issue a one-time password reset link for a member (admin only)",
    description:
      "Requires the issuer's current password, counted against the issuer's login failure window. An admin cannot issue a link for themselves, nor for a member who administers another workspace. A link for the primary owner of any workspace answers 409 REVISION_CONFLICT with `details.reason_code: primary_owner`, and a link issued before they became the primary owner no longer works. The token is returned once and expires in one hour; issuing another revokes the member's open link. Writes an `issue_password_reset` receipt whose result names the target's role. While password sign-in is closed a link is issued only for the emergency admin, who still signs in with a password; for anyone else only the operator's recovery command issues one then, for an admin.",
    auth: "session",
    body: "IssuePasswordResetRequest",
    success: { status: 201, schema: "IssuePasswordResetResponse" },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      NOT_FOUND:
        "The workspace is not the session's, or the user is not an active member of it, is turned off, or has no password (an account that signs in only with a provider).",
      REVISION_CONFLICT:
        "The member is the primary owner (`details.reason_code: primary_owner`), or password sign-in is closed and they are not the emergency admin (`password_login_closed`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/primary-owner",
    operationId: "transferPrimaryOwner",
    tag: "Members",
    summary:
      "Hand the primary owner role to another admin (primary owner only)",
    description:
      "Moves the role at once. The other person does not have to accept it, and you stay an admin. Send your current password, which counts against your login failure window. An account that signs in only with a provider has no password to send: it starts at POST /v1/auth/me/reauth/start with `action.kind: transfer_primary_owner` instead, and the role moves when the person has signed in again. If the provider does not report the sign-in time, the operator moves the role with `admin set-primary-owner`. The change is in the audit log as a `transfer_primary_owner` receipt that names both people. Naming yourself changes nothing.",
    auth: "session",
    body: "TransferPrimaryOwnerRequest",
    requestExample: {
      user_id: "7b0c3f1a-2d4e-4f8a-9c1b-5e6d7a8b9c0d",
      current_password: "the password you sign in with",
    },
    success: { status: 204, description: "The role has moved." },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      FORBIDDEN:
        "You are not the workspace's primary owner, or the current password is wrong.",
      REVISION_CONFLICT:
        "The other person is not an active admin of this workspace (`details.reason_code: not_eligible`).",
    },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/workspaces/{id}",
    operationId: "renameWorkspace",
    tag: "Workspace settings",
    summary: "Rename the workspace (admin)",
    description:
      "Changes the name people see in the console. The workspace's id and slug stay as they are, and so do the names of Slack apps already created. Send the name you last read as `expected_name`: if someone else renamed the workspace since, the call answers 412 `VERSION_MISMATCH` and changes nothing. A change writes a `rename_workspace` receipt with `name_before` and `name_after` in its result. The name it already has answers 200 with `receipt_id: null` and writes nothing. The current name is `workspace.name` in GET /v1/auth/me. Admins, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: "RenameWorkspaceRequest",
    requestExample: { name: "Acme Robotics", expected_name: "Acme" },
    success: {
      status: 200,
      schema: "RenameWorkspaceResponse",
      description: "The name as it is now and the change's receipt.",
      example: { name: "Acme Robotics", receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/audit-retention",
    operationId: "setAuditRetention",
    tag: "Workspace settings",
    summary:
      "Set the audit log's retention window in days (primary owner only)",
    description:
      "At least 30 days; the default is 90. It sets the window the audit log lists; no audit row is deleted when it passes. A change writes a `set_audit_retention` receipt in the same transaction, with `audit_retention_days_before` (null when no value had been stored, not the default it stood for) and `audit_retention_days_after` in its result; setting the value already stored writes one too, and a refused change writes none. The current value is `workspace.settings.audit_retention_days` in GET /v1/auth/me.",
    auth: "session",
    body: "AuditRetentionRequest",
    success: { status: 200, schema: "AuditRetentionResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/audit-slack-text",
    operationId: "setAuditSlackText",
    tag: "Workspace settings",
    summary:
      "Hide or show what people wrote in Slack in Audit view (primary owner only)",
    description:
      "Off by default. While on, an audit read of a conversation or a session leaves out the text a person wrote in Slack and keeps the link to it in Slack. Text written on the web, the agent's answers and the rest of the session record still show, and so does any of the Slack text that an answer or a summary repeats. Everyone's own reads of their conversations and sessions do not change. A change writes a `set_audit_slack_text` receipt in the same transaction. The current value is `workspace.settings.audit_slack_text_hidden` in GET /v1/auth/me.",
    auth: "session",
    body: "AuditSlackTextRequest",
    requestExample: { audit_slack_text_hidden: true },
    success: {
      status: 200,
      schema: "AuditSlackTextResponse",
      description: "The setting as saved, with the receipt of the change.",
      example: {
        audit_slack_text_hidden: true,
        receipt_id: "0199a0a0-1111-7000-8000-000000000001",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/audit/events",
    operationId: "listAuditEvents",
    tag: "Audit log",
    summary: "List or export the workspace's audit log",
    description:
      'Lists the caller\'s workspace\'s access decisions (`kind: decision`: who tried what, and whether it was allowed or why it was refused) and command receipts (`kind: receipt`: what was changed), newest first by `at`, `kind` and `id`. An attempt to open or change an agent the caller may not see is kept as a refused `agent.read`. Rows of one request share `request_id`, the `X-Request-Id` of that request. Only rows inside the workspace\'s retention window (`audit_retention_days`) are listed, from both sources; `retention_start` is its start, and an earlier `from` reads as it. A receipt\'s `result` and `error` are not listed, except the server and tool of an MCP call (`mcp`), the names before and after a workspace\'s rename (`renamed`) and, for an admin\'s revoke of a member\'s personal key, the key\'s name and the reason (`key_revocation`): read the rest with GET /v1/receipts/{id}. A name is given only to a reader who may see what it names: a routine\'s to those who see its agent, a key\'s, and the reason of its revoke, to its owner and to those who manage members; to anyone else it is null. Pass `next_cursor` back as `cursor` for the next page; it is null on the last one.\n\nWith `Accept: application/x-ndjson` the same filters stream every matching row, one JSON object per line and `limit` ignored, starting after `cursor` when one is sent. Each row also carries `cursor`, its own position. The export reads page by page to the last matching row, however many there are. The last line is `{"kind":"end","rows":N}`; a stream without it was cut short (the reader signed out or lost access, storage failed, or the client stopped reading) and resumes with the `cursor` of the last row received. One export per workspace runs at a time in each API process; another waits its turn instead of being refused, and until then its stream carries only `{"kind":"waiting","ahead":N}` lines, N being how many exports go first, again each time that changes and every 15 seconds.\n\nRequires a signed-in member with `audit_log.read`. Admins have this permission by default. A team or individual assignment can grant it to other members. An explicit denial takes precedence, including for admins. Members without access receive 403. Each allowed or refused read records an access decision.',
    scope: "read",
    auth: "session",
    query: "ListAuditEventsQuery",
    success: {
      status: 200,
      schema: "ListAuditEventsResponse",
      ndjson: "AuditExportLine",
      description:
        "One page of audit rows, or with `Accept: application/x-ndjson` the export: any waiting lines first, then one row per line and the end line last.",
      example: {
        items: [
          {
            kind: "decision",
            id: "019a0000-0000-7000-8000-0000000000d1",
            at: "2026-11-20T06:51:25.123456Z",
            request_id: "req_01",
            actor: {
              principal_kind: "user",
              principal_id: "019a0000-0000-7000-8000-0000000000e1",
              user_id: "019a0000-0000-7000-8000-0000000000e1",
              agent_id: null,
            },
            action: "member.manage",
            target: {
              kind: "workspace",
              id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Acme",
            },
            outcome: "deny",
            reason_code: "last_admin",
            surface: "web",
            mcp: null,
          },
        ],
        next_cursor: null,
        retention_start: "2026-08-22T06:51:25.000000Z",
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/audit/events/counts",
    operationId: "countAuditEvents",
    tag: "Audit log",
    summary: "Count matching audit events by kind",
    description:
      "Counts, for each `kind`, the rows GET /v1/audit/events would list with the same filters when read to its last page, inside the same retention window; `total` is their sum. Each count stops at 1,000: past it `count` is 1,000 and `more` is true. Requires a signed-in member with `audit_log.read`. Admins have this permission by default. A team or individual assignment can grant it to other members. An explicit denial takes precedence, including for admins. Members without access receive 403. Each allowed or refused read records an access decision.",
    scope: "read",
    auth: "session",
    query: "CountAuditEventsQuery",
    success: {
      status: 200,
      schema: "CountAuditEventsResponse",
      description: "The number of audit rows per kind, up to 1,000 each.",
      example: {
        counts: {
          decision: { count: 1000, more: true },
          receipt: { count: 42, more: false },
        },
        total: { count: 1000, more: true },
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/audit/actors",
    operationId: "listAuditActors",
    tag: "Audit log",
    summary: "List the names of the people the audit log can name",
    description:
      "Lists every member of the workspace, disabled ones too, oldest membership first, by `user_id` and `display_name` alone: match them to a row's `actor.user_id` or send one as `actor_user_id`. It needs `audit_log.read` as GET /v1/audit/events does, not the right to manage members that GET /v1/members needs, so it carries no email, role or team. Requires a signed-in member. Members without access receive 403. Each allowed or refused read records an access decision.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAuditActorsResponse",
      description: "The workspace's members by name.",
      example: {
        items: [
          {
            user_id: "019a0000-0000-7000-8000-0000000000e1",
            display_name: "Mina",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/slack-guest",
    operationId: "setSlackGuest",
    tag: "Workspace settings",
    summary: "Stop Slack guests from calling agents (admin)",
    description:
      "Slack guests cannot use agents in this version, so the setting reads as off and `true` is refused with 422. A Slack guest (`is_restricted`) who calls an agent is refused with `guest_disabled`. The same holds on the console and for a personal key, by the Slack account the person linked: a guest uses no agent and sees no conversation or session that came from Slack. A linked account Slack cannot tell of is held to this until it can, save an admin's; `slack_account` in GET /v1/auth/me says so. Slack Connect users from other organizations are refused as well. The current value is `workspace.settings.slack_guest_enabled` in GET /v1/auth/me.",
    auth: "session",
    body: "SlackGuestRequest",
    success: { status: 200, schema: "SlackGuestResponse" },
    errors: [400, 401, 403, 404, 413, 422, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/web-fetch-preflight",
    operationId: "setWebFetchPreflight",
    tag: "Workspace settings",
    summary:
      "Turn the engine's WebFetch host check with Anthropic on or off (admin)",
    description:
      "Off by default. While on, the engine sends the host name to api.anthropic.com and asks whether it may fetch it before WebFetch dials it, so the worker must reach that host; when the check cannot be made, the call fails without fetching. While off, sessions the workspace starts or resumes from then on skip the check. Either way the egress allowlist decides which hosts a session may reach. Writes a `set_web_fetch_preflight` receipt. The current value is `workspace.settings.web_fetch_preflight` in GET /v1/auth/me.",
    auth: "session",
    body: "WebFetchPreflightRequest",
    success: { status: 200, schema: "WebFetchPreflightResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/web-search",
    operationId: "setWebSearch",
    tag: "Workspace settings",
    summary:
      "Turn the engine's WebSearch on or off and set its domain list (admin)",
    description:
      "Off for a workspace made from this release on; a workspace made before stays on. While off, sessions the workspace claims from then on run without the WebSearch tool, and the egress proxy refuses any model call of its sessions that carries the web search tool (403), recording a `web_search_off` refusal on the session. An agent can be turned off on its own (PUT /v1/agents/{id}/web-search). The query goes to the model provider's search; allowed addresses and public web reads neither open nor close it. `web_search_domains` narrows the results only: `allow` keeps the ones of the domains the model chose that are on the list, or the whole list when none is; `block` adds the list to the ones the model kept out. Either way the other key the model sent is dropped. Null leaves the choice to the model. A domain has no scheme and covers its subdomains; it may end in a path. Writes a `set_web_search` receipt with the values before and after. The current values are `workspace.settings.web_search` and `workspace.settings.web_search_domains` in GET /v1/auth/me.",
    auth: "session",
    body: "WebSearchRequest",
    requestExample: {
      web_search: true,
      web_search_domains: { kind: "allow", domains: ["docs.example.com"] },
    },
    success: {
      status: 200,
      schema: "WebSearchResponse",
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        web_search: true,
        web_search_domains: { kind: "allow", domains: ["docs.example.com"] },
        receipt_id: "019a0000-0000-7000-8000-0000000000c1",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/public-web-read",
    operationId: "setPublicWebRead",
    tag: "Workspace settings",
    summary: "Turn public web read on or off for the workspace (admin)",
    description:
      "Off by default. While on, the egress proxy opens a public address that no allowed address lists, for GET, HEAD and OPTIONS requests only, to the sessions of every agent in the workspace. It reads each request under the workspace's certificate authority for inspected HTTPS, so a tool that does not trust that authority fails. It applies to hosts written as names. An IP address opens only when an allowed address lists it. A name that resolves to a private, metadata, link-local, loopback or installation address stays refused, and so does an address a credential is carried to. An allowed address that lists the host keeps deciding it. A change applies from the next new connection, at most 5 s later, and open connections are asked about again every 30 s. The access record of an address opened this way carries `allowed_by` `public:web_read`. One agent can be turned on while the workspace is off (PUT /v1/agents/{id}/public-web-read). Web search is a separate switch. Writes a `set_public_web_read` receipt with the values before and after. The current value is `workspace.settings.public_web_read` in GET /v1/auth/me.",
    auth: "session",
    body: "PublicWebReadRequest",
    requestExample: { public_web_read: true },
    success: {
      status: 200,
      schema: "PublicWebReadResponse",
      description: "Saved; the value as stored and the receipt's id.",
      example: {
        public_web_read: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c2",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/new-agent-packages",
    operationId: "setNewAgentPackages",
    tag: "Workspace settings",
    summary:
      "Turn the public package registries on or off for new agents (admin)",
    description:
      "Whether an agent made from now on starts with `packages_enabled` on: its sessions then download from the public npm, RubyGems, Go and PyPI registries, and no other address opens. No agent that exists already changes; each is switched with `packages_enabled` (PATCH /v1/agents/{id}). On in an installation first set up with this version or later, off in one upgraded from an earlier version until an admin turns it on. Writes a `set_new_agent_packages` receipt with the values before and after. The current value is `workspace.settings.new_agent_packages` in GET /v1/auth/me.",
    auth: "session",
    body: "NewAgentPackagesRequest",
    requestExample: { new_agent_packages: true },
    success: {
      status: 200,
      schema: "NewAgentPackagesResponse",
      description: "Saved; the value as stored and the receipt's id.",
      example: {
        new_agent_packages: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c6",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/channel-reading",
    operationId: "setChannelReading",
    tag: "Workspace settings",
    summary: "Set how the workspace's agents read Slack channels (admin)",
    description:
      "How far back (`channel_history_days`, 7 days at first) and how many posts at a time (`channel_history_posts`, 50 at first) a conversation reads a channel its agent is in; it may go on to earlier posts from there. `channel_search` (true at first) is whether an agent someone calls in Slack may search every public channel, those it is not in too; while false, agents read only the channels they are in, and no agent can be turned on by itself (PUT /v1/agents/{id}/channel-search). A conversation turn that starts reading after the change goes by the new values. Writes a `set_channel_reading` receipt with the values before and after. The current values are in `workspace.settings` of GET /v1/auth/me.",
    auth: "session",
    body: "ChannelReadingRequest",
    requestExample: {
      channel_history_days: 7,
      channel_history_posts: 50,
      channel_search: true,
    },
    success: {
      status: 200,
      schema: "ChannelReadingResponse",
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        channel_history_days: 7,
        channel_history_posts: 50,
        channel_search: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c3",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/shared-channels",
    operationId: "setSharedChannels",
    tag: "Workspace settings",
    summary:
      "Set what agents may do in Slack channels shared with another organization (admin)",
    description:
      "`shared_channel_calls` (true at first) is whether members may call agents in Slack channels shared with another organization; while false, no agent posts anything there, routine results included, and only the person who called is told. `shared_channel_tools` (false at first) is whether an agent's admins may turn on connected tools for such a channel: MCP servers, GitHub and API connections, on the workspace's own accounts alone. `shared_channel_files` (false at first) is the same for the files an agent made. Both are then turned on channel by channel (`shared_tools` and `shared_files` in PATCH /v1/agents/{id}/slack-bindings), and neither holds while `shared_channel_calls` is false. A channel keeps its own values while the workspace has them off. A channel with an invitation to another organization still pending counts as shared, and so does one Slack does not answer about. Applies from the next call. Writes a `set_shared_channels` receipt with the values before and after. The current values are in `workspace.settings` of GET /v1/auth/me.",
    auth: "session",
    body: "SharedChannelsRequest",
    requestExample: {
      shared_channel_calls: true,
      shared_channel_tools: true,
      shared_channel_files: false,
    },
    success: {
      status: 200,
      schema: "SharedChannelsResponse",
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        shared_channel_calls: true,
        shared_channel_tools: true,
        shared_channel_files: false,
        receipt_id: "019a0000-0000-7000-8000-0000000000c3",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/emergency-stop",
    operationId: "emergencyStopWorkspace",
    tag: "Workspace settings",
    summary: "Stop all of the workspace's work at once (admin)",
    description:
      "Turns the workspace's `kill_switch` setting on, with the `reason` (required; empty or blank answers 400) kept in the receipt. In the same transaction every open task session of the workspace, whatever its agent, is stopped as an emergency stop of one agent stops its own (POST /v1/agents/{id}/emergency-stop): its running turn ends `failed` with `terminal_reason` `emergency_stopped`, its queued input is cancelled, its worker is fenced out at once, and one with a committed checkpoint is paused with `pause_reason` `emergency_stopped`. Every approval and question those sessions wait on is cancelled as that stop cancels them, with `reason_code: workspace_emergency_stopped` in place of `agent_emergency_stopped`, every conversation turn of the workspace ends without a decision, and every post not yet sent is cancelled. While the stop holds, each refusal carries `details.reason_code` `workspace_stopped`: no new session starts, on the web, the API or Slack (409 `AGENT_NOT_RUNNABLE`, with a failed `create_session` receipt); no session takes a message, a resume or a `start_fresh` or `retry_restore` recovery decision (403 FORBIDDEN, with a failed receipt of that operation); no conversation turn starts; and the egress authorizer answers no call of the workspace's sessions (403 FORBIDDEN to the worker, with one `refuse_egress` receipt per attempt). A call already streaming is cut when the egress proxy next asks, within 30 seconds. Nothing goes on by itself once the workspace is on again (POST /v1/workspaces/{id}/reenable): a paused session resumes only when a person resumes it, and its cut-off turn goes on only from its [Continue]. The answer is the counts of sessions, turns and posts stopped. A workspace stopped already answers 409 REVISION_CONFLICT. Admins of the workspace, signed in; API keys are refused. Writes an `emergency_stop_workspace` receipt with the reason, the counts and `cancelled_requests`. The current value is `workspace.settings.kill_switch` in GET /v1/auth/me.",
    auth: "session",
    body: "WorkspaceEmergencyStopRequest",
    requestExample: { reason: "A credential of the workspace may have leaked" },
    success: {
      status: 200,
      schema: "WorkspaceEmergencyStopResponse",
      description: "What the stop ended.",
      example: {
        workspace_id: "019a0000-0000-7000-8000-0000000000a1",
        stopped: { sessions: 4, turns: 5, posts: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/reenable",
    operationId: "reenableWorkspace",
    tag: "Workspace settings",
    summary: "Turn an emergency-stopped workspace on again (admin)",
    description:
      "Turns the workspace's `kill_switch` setting off: it starts sessions and conversation turns again, its sessions take input, and the egress authorizer answers their calls. The `reason` is required (empty or blank answers 400). Sessions the stop paused stay paused: each goes on only when a person resumes it, and its cut-off turn only from its [Continue]. What the stop cancelled stays cancelled. A workspace no stop holds answers 200 with a null `receipt_id` and nothing written, so a second call changes nothing. Admins of the workspace, signed in; API keys are refused. Writes a `reenable_workspace` receipt with the reason and `emergency_stop_receipt_id`, the receipt of the stop it ended.",
    auth: "session",
    body: "WorkspaceEmergencyStopRequest",
    requestExample: { reason: "The credential was rotated" },
    success: {
      status: 200,
      schema: "ReenableWorkspaceResponse",
      description:
        "The workspace, on again; `receipt_id` is null when it was not stopped.",
      example: {
        workspace_id: "019a0000-0000-7000-8000-0000000000a1",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/personal-mcp-review",
    operationId: "setPersonalMcpReview",
    tag: "Workspace settings",
    summary:
      "Hold every personal MCP connection result for its owner's review (admin)",
    description:
      "Off by default. While on, a result a person's own MCP connection produced in a channel is never posted to the thread before that person reviews it: [Allow] is no longer offered, and an [Allow] chosen before it is read as review. DMs and sessions only that person can see post nowhere shared and are not affected. Writes a `set_personal_mcp_review_all` receipt naming who changed it. The current value is `workspace.settings.personal_mcp_review_all` in GET /v1/auth/me. Admins, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: "PersonalMcpReviewRequest",
    requestExample: { personal_mcp_review_all: true },
    success: {
      status: 200,
      schema: "PersonalMcpReviewResponse",
      description: "Saved; the setting as it is now and the change's receipt.",
      example: {
        personal_mcp_review_all: true,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/slack/config-token",
    operationId: "getSlackConfigToken",
    tag: "Workspace settings",
    summary: "Whether the Slack App Configuration Token is set (admin)",
    description:
      "Says whether a token is set, its last four characters, when it was last set and by whom, when the current access token expires and which Slack user issued it. `state` is `unset`, `active`, or `needs_reentry` when Slack no longer takes the stored token or a rotation's answer was lost: paste a new one. The token itself is never returned. `urls` are the addresses to copy into a Slack app made by hand, computed from the console's public origin (`CONSOLE_ORIGIN`) and fixed paths: `redirect_url` for Sign in with Slack and `events_url_template` with `{agent_id}` for the agent's id, on the events address an admin saved (PUT /v1/slack-settings) when there is one. Each is null when it cannot be computed: no origin, or (events) no saved address and an origin that is not https. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "SlackConfigTokenSummary",
      description: "The token's state; never its value.",
      example: EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/slack/config-token",
    operationId: "putSlackConfigToken",
    tag: "Workspace settings",
    summary: "Set or replace the Slack App Configuration Token (admin)",
    description:
      "Paste the refresh token from api.slack.com/apps. It is rotated with Slack at once (`tooling.tokens.rotate`), which proves Slack takes it; the new access and refresh tokens are stored encrypted together and the pasted one is spent. A token Slack refuses changes nothing stored (409 CONFIG_TOKEN_INVALID, `rejected`). When the token belongs to another Slack user than before, `warnings` says so: that user becomes the collaborator of every app made from now on. The response and the `set_slack_secret` receipt carry the last four characters only, and the value is in no log or error. API keys are refused.",
    auth: "session",
    body: "PutSlackSecretRequest",
    requestExample: { value: "<refresh-token-from-api.slack.com>" },
    success: {
      status: 200,
      schema: "PutSlackConfigTokenResponse",
      description:
        "Stored; the summary as GET now answers it, the receipt and any warnings.",
      example: {
        ...EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY,
        receipt_id: EXAMPLE_RECEIPT_ID,
        warnings: [],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["CONFIG_TOKEN_INVALID"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack could not be reached; nothing stored changed.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/config-token",
    operationId: "deleteSlackConfigToken",
    tag: "Workspace settings",
    summary: "Delete the Slack App Configuration Token (admin)",
    description:
      "Deletes the stored token and writes a `delete_slack_secret` receipt with its last four characters. 404 when none is set. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteSlackSecretResponse",
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/slack/overdue-purges",
    operationId: "getSlackOverduePurges",
    tag: "Workspace settings",
    summary: "Removed Slack installs whose delete is past its deadline (admin)",
    description:
      "A removed Slack app's content is deleted within 14 business days. This lists the installs where that deadline has passed and the delete has not finished, oldest first: the install, its Slack team and the deadline, and nothing of what was in them. Empty when none is overdue. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "SlackOverduePurges",
      description: "The overdue deletions.",
      example: {
        items: [
          {
            installation_id: "0b9c6f3e-2b0a-4f7e-9d6a-1c2b3a4d5e6f",
            team_id: "T0EXAMPLE",
            agent_name: "Helper",
            due_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-app",
    operationId: "getGitHubApp",
    tag: "Workspace settings",
    summary: "The workspace's GitHub App and where it is installed (admin)",
    description:
      "The App registered in the console (its id, name and page, and when and by whom the private key was last set; never the key), then GitHub's answer for it now, asked with the App's own JWT: its installations, and for each catalog repository written as `auth: { kind: github_app }` the installation that covers it (null when the App is not installed there). `check` is null with no App registered, and `failed` when GitHub did not answer (`github_unreachable`) or refused the App (`github_rejected`: a revoked key or a deleted App). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetGitHubAppResponse",
      description: "The App and its installations; never the private key.",
      example: {
        github_app: EXAMPLE_AUTHOR_GITHUB_APP,
        check: { state: "ok" },
        installations: [
          {
            id: 7654321,
            account: "acme",
            repository_selection: "selected",
            html_url:
              "https://github.com/organizations/acme/settings/installations/7654321",
          },
        ],
        repositories: [
          {
            id: "app",
            url: "https://github.com/acme/app.git",
            installation_id: 7654321,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-app",
    operationId: "putGitHubApp",
    tag: "Workspace settings",
    summary: "Register or replace the workspace's GitHub App (admin)",
    description:
      "The author App's route; `…/github-apps/author` is the same. Takes the App's id and the private key GitHub issued for it (the PEM file's text). The key must be an RSA private key (400 `invalid_private_key`), and GitHub must accept a JWT signed with it for that id (400 `github_app_rejected`); only then is it stored, encrypted under the master key, with the App's name and page as GitHub reports them. A workspace has one author App: this replaces the one before, and repositories written as `auth: { kind: github_app }` use the new one from their next token. Writes a `set_github_app` receipt naming the App id. The key is in no response, receipt, log or error. API keys are refused.",
    auth: "session",
    body: "PutGitHubAppRequest",
    requestExample: {
      app_id: 123456,
      private_key: "<the .pem file GitHub downloaded>",
    },
    success: {
      status: 200,
      schema: "PutGitHubAppResponse",
      description: "Stored; the App as GET now answers it, and the receipt.",
      example: {
        github_app: EXAMPLE_AUTHOR_GITHUB_APP,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
      GITHUB_APP_CONFLICT: "Here: `same_app`, the reviewer App is this App.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/github-app",
    operationId: "deleteGitHubApp",
    tag: "Workspace settings",
    summary: "Remove the workspace's GitHub App (admin)",
    description:
      "Deletes the App and its private key and writes a `delete_github_app` receipt. Repositories written as `auth: { kind: github_app }` can no longer be cloned, pushed to or get pull requests until an App is registered again. The App stays on GitHub. 404 when none is registered. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteGitHubAppResponse",
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    operationId: "getWorkspaceGitHubApp",
    tag: "Workspace settings",
    summary:
      "One of the workspace's GitHub Apps and where it is installed (admin)",
    description:
      "`role` is `author` (the App that clones, pushes and opens pull requests; `…/github-app` is the same) or `reviewer` (an optional second App that only submits pull request reviews, since GitHub refuses an approval from the App that opened the pull request), served while the role has at most one connection (else 409 `GITHUB_APP_CONFLICT` `ambiguous_role`), or a connection id (`GET …/github-apps` lists them; 404 for one not the workspace's). `usage` says what removing it affects: repositories pinned to it, agents with GitHub on whose active settings name one, sessions not ended on one, and whether people link their accounts with it. Answers as `GET …/github-app` does for that role's App: the App as registered, its permissions as GitHub reports them now, its installations, and for each catalog repository written as `auth: { kind: github_app }` the installation that covers it and what that installation grants (`installation_permissions`; it trails the App's own permissions until an owner approves a raise on GitHub). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetGitHubAppResponse",
      description: "The App and its installations; never the private key.",
      example: {
        github_app: EXAMPLE_REVIEWER_GITHUB_APP,
        check: { state: "ok" },
        installations: [
          {
            id: 7654322,
            account: "acme",
            repository_selection: "selected",
            html_url:
              "https://github.com/organizations/acme/settings/installations/7654322",
          },
        ],
        repositories: [
          {
            id: "app",
            url: "https://github.com/acme/app.git",
            installation_id: 7654322,
            installation_permissions: {
              contents: "read",
              metadata: "read",
              pull_requests: "write",
            },
          },
        ],
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    operationId: "putWorkspaceGitHubApp",
    tag: "Workspace settings",
    summary: "Register or replace one of the workspace's GitHub Apps (admin)",
    description:
      "Takes the App's id and private key as `PUT …/github-app` does, checks the key with GitHub the same way, and stores it. `role` is a role or a connection id. A role registers the role's first connection, or replaces it while the role has exactly one; with several it is 409 `GITHUB_APP_CONFLICT` `ambiguous_role` (name one by id, or add with `POST …/github-apps`). Replacing it with another App drops the repository pins it held (`pins_cleared`). A connection id rotates that connection's key: the `app_id` must be its App (400 `app_id_mismatch`). Each connection has its own key: changing one never touches another. One App is one connection in a workspace, whatever the role (409 `same_app`), and a reviewer App needs an author App first (409 `no_author_app`); both are decided under the workspace's lock. A reviewer App needs `pull_requests: write` and `contents`, `metadata` read; wider permissions are kept and listed in `warnings`. Writes a `set_github_app` receipt naming the App id and role. The key is in no response, receipt, log or error. API keys are refused.",
    auth: "session",
    body: "PutGitHubAppRequest",
    requestExample: {
      app_id: 234567,
      private_key: "[REDACTED]",
    },
    success: {
      status: 200,
      schema: "PutGitHubAppResponse",
      description: "Stored; the App as GET now answers it, and the receipt.",
      example: {
        github_app: EXAMPLE_REVIEWER_GITHUB_APP,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/author/manifest",
    operationId: "startGitHubAppManifest",
    tag: "Workspace settings",
    summary: "Start making the author GitHub App from a manifest (admin)",
    description: `Returns the manifest for a new author App and the GitHub URL the browser form-POSTs it to (field \`manifest\`), with a new single-use \`state\` in that URL, valid ${GITHUB_APP_MANIFEST_STATE_TTL_SECONDS / 60} minutes and bound to the caller and the workspace. \`owner\` picks an organization (its owners can create the App) or the caller's own account; a private App (\`public: false\`, the default) installs only on that account. The manifest asks for \`contents\`, \`pull_requests\` and \`workflows\` write and \`metadata\`, \`checks\` and \`actions\` read (editing workflow files and reading CI); \`actions: true\` asks for \`actions\` write instead, to run workflows directly; its webhook is off, its redirect is the console's \`/settings/workspace/integrations/github/new-app\` and its callback the account-link page. The App it makes is always another author connection, beside any registered: \`replace\` is ignored, and moving to the new App is removing the old connection afterwards. API keys are refused.`,
    auth: "session",
    body: "StartGitHubAppManifestRequest",
    requestExample: {
      owner: { kind: "organization", login: "acme" },
      public: false,
      actions: false,
    },
    success: {
      status: 200,
      schema: "StartGitHubAppManifestResponse",
      description:
        "Where the browser posts the manifest, and when the state expires.",
      example: {
        action_url:
          "https://github.com/organizations/acme/settings/apps/new?state=<single-use>",
        manifest: '{"name":"werft-acme-1a2b","public":false}',
        expires_at: "2026-11-01T10:00:00Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when the API runs without CONSOLE_ORIGIN (`console_origin_unset`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/author/manifest/complete",
    operationId: "completeGitHubAppManifest",
    tag: "Workspace settings",
    summary: "Finish making the author GitHub App with what GitHub returned",
    description:
      "The console's callback page sends the `code` and `state` from GitHub's redirect. The state is spent first: unknown, spent, expired, or issued to another caller or workspace answers 400 `BAD_REQUEST` `state_invalid`. The code is exchanged once with `POST /app-manifests/{code}/conversions` (400 `code_rejected` when GitHub refuses it, 503 `github_unreachable` when it cannot be reached; never retried). The App is stored as another author connection, with its private key, in one transaction with a `set_github_app` receipt (`source: manifest`); its OAuth client secret is kept only when it becomes the connection people link their accounts with (the workspace had no author connection), and the webhook secret is not kept. If storing fails, 503 `store_failed`, naming the App made on GitHub in `details.app_id` and `details.html_url`. No key, secret or code is in any response, receipt or log, and every answer carries `Referrer-Policy: no-referrer`. API keys are refused.",
    auth: "session",
    body: "CompleteGitHubAppManifestRequest",
    requestExample: {
      code: "code-from-the-redirect",
      state: "state-from-the-redirect",
    },
    success: {
      status: 200,
      schema: "CompleteGitHubAppManifestResponse",
      description:
        "Stored; the App, where it is installed next, and the receipt.",
      example: {
        github_app: {
          role: "author",
          app_id: 234568,
          slug: "werft-acme-1a2b",
          name: "werft-acme-1a2b",
          html_url: "https://github.com/apps/werft-acme-1a2b",
          private_key: {
            updated_at: "2026-11-01T09:05:00Z",
            updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
          },
          created_at: "2026-11-01T09:05:00Z",
          updated_at: "2026-11-01T09:05:00Z",
          permissions: {
            contents: "write",
            metadata: "read",
            pull_requests: "write",
          },
          permissions_checked_at: "2026-11-01T09:05:00Z",
          warnings: [],
        },
        install_url:
          "https://github.com/apps/werft-acme-1a2b/installations/new",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`), or the App could not be stored (`store_failed`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start",
    operationId: "startGitHubInstallation",
    tag: "Workspace settings",
    summary: "Start installing a connection's GitHub App on an account (admin)",
    description: `Returns the App's \`/installations/new\` page with a new single-use \`state\`, valid ${GITHUB_INSTALLATION_STATE_TTL_SECONDS / 60} minutes and bound to the caller, the workspace and the connection; only its SHA-256 is stored. GitHub sends the browser back to the App's setup URL with \`installation_id\` and the state, and \`POST …/github-apps/installations/complete\` records who connected it. 404 for a connection not the workspace's. API keys are refused.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartGitHubInstallationResponse",
      description:
        "Where the browser installs the App, and when the state expires.",
      example: {
        install_url:
          "https://github.com/apps/werft-acme-1a2b/installations/new?state=<single-use>",
        expires_at: "2026-11-02T10:00:00Z",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/installations/complete",
    operationId: "completeGitHubInstallation",
    tag: "Workspace settings",
    summary: "Record who connected a GitHub App installation from the console",
    description:
      "The console's setup page sends the `state` and `installation_id` GitHub's setup URL redirect carried. The state is spent first: unknown, spent, expired, issued to another caller or workspace, or for a connection that was removed or now holds another App answers 400 `BAD_REQUEST` `state_invalid`. The installation is read with the state's App's JWT (`GET /app/installations/{id}`): one that App does not have is 404 `installation_not_found`, and GitHub not answering is 502 `GITHUB_UNAVAILABLE` (`github_unavailable` or `github_app_auth_failed`). The caller and the time are recorded only when GitHub made the installation after the state, and only once: an installation that existed before, or already has someone recorded, answers `recorded: false` and keeps what it has. The setup URL's values can be forged, so the record is what `GET …/github-settings` shows as `detail.connected` and decides no access. Every answer carries `Referrer-Policy: no-referrer`. API keys are refused.",
    auth: "session",
    body: "CompleteGitHubInstallationRequest",
    requestExample: {
      state: "state-from-the-redirect",
      installation_id: 7654323,
    },
    success: {
      status: 200,
      schema: "CompleteGitHubInstallationResponse",
      description:
        "The installation's connection, and whether it was recorded now.",
      example: {
        connection_id: "6f1b8c1e-3a4d-4f0a-9c7e-2b5d8e9f0a1b",
        installation_id: 7654323,
        recorded: true,
      },
    },
    errors: [400, 401, 403, 404, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-apps/{role}/webhook-secret",
    operationId: "putWorkspaceGitHubAppWebhookSecret",
    screenPending: true,
    tag: "Workspace settings",
    summary:
      "Store the push webhook secret of one of the workspace's GitHub Apps (admin)",
    description:
      "For an App added with its key, or made before this server had a public address: the manager sets the App's webhook on GitHub to the URL the App's `webhook.url` shows, turns on the push event, and enters the same secret here. An App made from the console's manifest while a webhook address is saved (PUT /v1/github-webhook-settings) already has both. `role` is a role or a connection id, as for PUT …/github-apps/{role}. The secret is sealed like the App's key and is in no response, receipt, log or error; a push delivery is read only when a stored secret of its App verifies `X-Hub-Signature-256`. Writes a `set_github_app` receipt with `purpose: webhook_secret`. API keys are refused.",
    auth: "session",
    body: "PutGitHubAppWebhookSecretRequest",
    requestExample: { secret: "the-same-string-entered-on-github" },
    success: {
      status: 200,
      schema: "PutGitHubAppWebhookSecretResponse",
      description: "Stored.",
      example: { secret_set: true, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    operationId: "deleteWorkspaceGitHubApp",
    tag: "Workspace settings",
    summary: "Remove one of the workspace's GitHub Apps (admin)",
    description:
      "Deletes a connection and its private key and writes a `delete_github_app` receipt naming the role. `role` is a role while it has exactly one connection (else 409 `GITHUB_APP_CONFLICT` `ambiguous_role`), or a connection id. Repositories pinned to it keep their pin, emptied: their work for that role is refused (`pinned_app_removed`) until an admin pins another connection, or the same App is added again. The connection people link their accounts with is refused while another author connection exists (409 `in_use_for_user_link`; choose another with `PUT …/github-settings/user-link-app` first); the last author connection is removed with the link. Without a reviewer App, review work is refused from the next request on (409 `GITHUB_REFUSED` `no_reviewer_app`). `GET` on it answers `usage` first. The App stays on GitHub. 404 when none is registered. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteGitHubAppResponse",
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-apps",
    operationId: "listWorkspaceGitHubApps",
    tag: "Workspace settings",
    summary: "Every GitHub App connection of the workspace (admin)",
    description:
      "Each registered App connection, author ones first and oldest first within a role, with its `connection_id`, as stored: nothing is asked of GitHub. A role may have several connections; `…/github-apps/{connection_id}` reads, rotates the key of, or removes one. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListGitHubAppsResponse",
      description: "The connections; never a private key.",
      example: { github_apps: [] },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps",
    operationId: "addWorkspaceGitHubApp",
    tag: "Workspace settings",
    summary: "Add a GitHub App connection for a role (admin)",
    description:
      "Takes `role`, the App's id and private key, checks the key with GitHub as `PUT …/github-apps/{role}` does and stores a new connection; a role may have any number. An App already registered in the workspace, in either role, is 409 `GITHUB_APP_CONFLICT` `same_app`; a reviewer App needs an author App first (409 `no_author_app`). The first author connection is the one people link their accounts with. Pins that the same App held before it was removed are filled again with the new connection (`pins_restored`). Writes a `set_github_app` receipt. API keys are refused.",
    auth: "session",
    body: "PostGitHubAppRequest",
    requestExample: {
      role: "author",
      app_id: 234569,
      private_key: "[REDACTED]",
    },
    success: {
      status: 200,
      schema: "PutGitHubAppResponse",
      description: "Stored; the new connection and the receipt.",
      example: {
        github_app: {
          role: "author",
          connection_id: "019a0000-0000-7000-8000-0000000000c9",
          app_id: 234569,
          slug: "acme-second",
          name: "Acme second",
          html_url: "https://github.com/apps/acme-second",
          private_key: {
            updated_at: "2026-11-02T09:00:00Z",
            updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
          },
          created_at: "2026-11-02T09:00:00Z",
          updated_at: "2026-11-02T09:00:00Z",
          permissions: {
            contents: "write",
            metadata: "read",
            pull_requests: "write",
          },
          permissions_checked_at: "2026-11-02T09:00:00Z",
          warnings: [],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        pins_cleared: 0,
        pins_restored: 0,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-repositories",
    operationId: "listGitHubRepositories",
    tag: "Workspace settings",
    summary:
      "A page of the GitHub Apps' repositories, and the catalog's (admin)",
    description:
      "The repositories one installation of the workspace's GitHub Apps reaches, a page at a time as GitHub pages them (`GET /installation/repositories`): `installation_id` picks the installation (absent: the first not suspended, the author App's before the reviewer App's, by account; while the role read first has several connections, absent is 400 `installation_required`), `page` and `per_page` (at most 100) the page, and `total_count` is GitHub's count. `installations` lists the author App's installations, then the reviewer App's, each with its App's `connection_id` and `role`, the `permissions` the account approved, and `repository_count` (GitHub's count, asked for the first 20 installations; null past them or when GitHub did not give it). An App GitHub does not answer for leaves its installations out. Nothing is registered: a repository becomes a catalog row when an agent's manager picks it (`POST /v1/agents/{id}/github/repositories`), and `catalog_id` then names it; `agent_count` counts agents whose active settings name it, and on a reviewer App's page only those that turn review on. `unavailable` says why the page is empty: `no_author_app`, `no_installation`, or, with no `installation_id` named, GitHub not answering (`github_unavailable` or `github_app_auth_failed`, the author App's cause first) or every installation suspended (`installation_suspended`); then `catalog` and the installations that were read still come back, to name one. `catalog` lists the rows picks resolved or a seed left (`source` `selection`, `console` or `seed`; their branch is changed with PATCH), each with its `agent_count`; `installed` says whether an installation of any author App covers a row now (asked for the first 100 rows; null past them, or when GitHub could not answer for an App and none said yes), and a row's `pins` names the connection each role's work uses (`GET …/app-pins` for the choices). An installation id no registered App has, or one GitHub no longer has, is 404 `installation_not_found`; a suspended one is 409 `INSTALLATION_SUSPENDED`; GitHub not answering for the App that may hold a named installation is 502 `GITHUB_UNAVAILABLE` (`github_unavailable` is worth retrying, `github_app_auth_failed` is not). API keys are refused.",
    auth: "session",
    query: "GitHubRepositoryPageQuery",
    success: {
      status: 200,
      schema: "ListGitHubRepositoriesResponse",
      description: "The page and the catalog's repositories.",
      example: {
        installations: [EXAMPLE_GITHUB_INSTALLATION_SUMMARY],
        installation_id: 4242,
        page: 1,
        per_page: 30,
        total_count: 1,
        repositories: [
          {
            github_repository_id: 123456789,
            full_name: "acme/app",
            default_branch: "main",
            private: true,
            catalog_id: "app",
            agent_count: 1,
          },
        ],
        unavailable: null,
        catalog: [
          {
            id: "app",
            github_repository_id: 123456789,
            full_name: "acme/app",
            url: "https://github.com/acme/app.git",
            branch: "main",
            source: "selection",
            version: 1,
            installed: true,
            updated_at: "2026-11-01T09:00:00Z",
            agent_count: 1,
            agents: [{ id: EXAMPLE_AGENT_ID, name: "Release helper" }],
            last_used_at: "2026-12-20T04:12:00Z",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 409, 502],
    errorCodes: {
      409: ["INSTALLATION_SUSPENDED"],
      502: ["GITHUB_UNAVAILABLE"],
    },
  },
  {
    method: "patch",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}",
    operationId: "updateGitHubRepository",
    tag: "Workspace settings",
    summary: "Change a repository's default branch (admin)",
    description:
      "Sets the branch sessions start from. `version` is the one last read; another is 409 `REVISION_CONFLICT`. A session already running on the repository is refused its next repository request (`CATALOG_MISMATCH`). Writes a `set_repository_branch` receipt with the branch before and after. API keys are refused.",
    auth: "session",
    body: "PatchGitHubRepositoryRequest",
    requestExample: { branch: "develop", version: 1 },
    success: {
      status: 200,
      schema: "GitHubRepositoryWriteResponse",
      description: "Changed; the repository and the receipt.",
      example: {
        repository: {
          id: "app",
          github_repository_id: 123456789,
          full_name: "acme/app",
          url: "https://github.com/acme/app.git",
          branch: "develop",
          source: "selection",
          version: 2,
          installed: true,
          updated_at: "2026-11-01T09:05:00Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins",
    operationId: "getGitHubRepositoryAppPins",
    tag: "Workspace settings",
    summary:
      "Which App connection a repository uses per role, and the choices (admin)",
    description:
      "`pins` names the connection each role's work on the repository uses (null: none yet, or the pinned one was removed, which the gate then refuses as `pinned_app_removed`). `candidates` lists every connection with `installed`: whether an installation of its App covers the repository now (null when GitHub did not answer). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetGitHubRepositoryAppPinsResponse",
      description: "The pins and the candidates.",
      example: {
        catalog_id: "app",
        pins: {
          author: "019a0000-0000-7000-8000-0000000000c9",
          reviewer: null,
        },
        candidates: [
          {
            connection_id: "019a0000-0000-7000-8000-0000000000c9",
            role: "author",
            name: "Acme second",
            app_id: 234569,
            installed: true,
          },
        ],
      },
    },
    errors: [401, 403, 404],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins/{role}",
    operationId: "putGitHubRepositoryAppPin",
    tag: "Workspace settings",
    summary:
      "Pin the App connection a repository's work uses for a role (admin)",
    description:
      "Sets the connection `role`'s tokens for the repository are issued from. The connection must be the workspace's and of that role (else 404, or 400 `role_mismatch`), and an installation of its App must cover the repository now (400 `not_installed`); GitHub not answering is 502 `GITHUB_UNAVAILABLE`. Tokens already issued keep working until they expire; the next one comes from the new connection. Writes a `set_repository_github_app` receipt with the connection before and after; `receipt_id` is null when it was already pinned there. API keys are refused.",
    auth: "session",
    body: "PutGitHubRepositoryAppPinRequest",
    requestExample: { connection_id: "019a0000-0000-7000-8000-0000000000c9" },
    success: {
      status: 200,
      schema: "PutGitHubRepositoryAppPinResponse",
      description: "Pinned; the receipt.",
      example: {
        catalog_id: "app",
        role: "author",
        connection_id: "019a0000-0000-7000-8000-0000000000c9",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-settings",
    operationId: "getGitHubSettings",
    tag: "Workspace settings",
    summary: "The workspace's GitHub ceiling (members)",
    description:
      "What the workspace lets its agents turn on beyond writing a pull request: `workflows`, `actions`, `checks`, `issues`, `review`. `pull_request` and `pull_request_revision` are deprecated: pull request settings are retired and they read the defaults at revision 0 until they are removed. Until an admin saves the ceiling (`revision` 0 until then) it reads the default: `workflows` and `checks` on (workflow files and CI results), the rest off. `merge` is the ceiling's alone, no agent's settings hold it: it lets the workspace's agents merge the pull request their own session opened, it reads false when a stored ceiling lacks it, and GitHub's branch protection and required checks still apply. An agent's settings may turn a feature on only under the ceiling, and every GitHub token is cut to the ceiling again when it is issued. `agents_using` counts, per feature, agents with GitHub on whose active settings turn it on; sessions still running earlier settings are not counted. `connections` lists every registered App (author ones first; a role may have several) with its `name`, `app_id`, the `owner` account GitHub names, the `permissions` it asks for, `key_status`, and where it is installed: each installation's `account`, `account_type` and `status` (`suspended`, `approval_pending` when the account has not approved every permission the App asks for, `unknown` before the App's permissions were read or when the list could not be read now, else `active`). Installations are read from GitHub with each App's own key on every request, so one App failing does not hide another's: its `check` is `failed` with `reason_code` (`github_unavailable` or `github_app_auth_failed`), its `installations` is the last list read for that App with each `status` `unknown` (empty when none was ever read), and `installations_read_at` says when that list was read (null when never). An App whose stored key this server cannot open (sealed under another master key) is still listed and GitHub is not asked: `key_status` `unknown`, `check` `failed` with `github_app_auth_failed`, until its key is put again. An installation's `detail` (connection, account id, approved permissions, `approval`, `repository_count` for the first 20 when read now, `repository_selection`, its settings page, `created_at`, `suspended_at`, and `connected`: who finished installing it from the console and when, null when not recorded) is given to admins only; a member reads null, as for a connection's `name`, `app_id` and `html_url` and for `oauth.client_id`. `apps` has each role's App permissions as last read from GitHub; it reads null for a role with several Apps, so read `connections`. Any member signed in to the console reads it; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GitHubSettingsResponse",
      description: "The ceiling and who uses it.",
      example: {
        ceiling: {
          workflows: false,
          actions: true,
          checks: false,
          issues: false,
          review: false,
          merge: false,
        },
        revision: 3,
        agents_using: {
          workflows: 0,
          actions: 2,
          checks: 0,
          issues: 0,
          review: 0,
        },
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
        pull_request: EXAMPLE_PULL_REQUEST_SETTINGS,
        pull_request_revision: 0,
        connections: [EXAMPLE_GITHUB_CONNECTION],
        apps: {
          author: {
            permissions: {
              contents: "write",
              pull_requests: "write",
              actions: "write",
              metadata: "read",
            },
          },
          reviewer: null,
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings",
    operationId: "putGitHubSettings",
    tag: "Workspace settings",
    summary: "Change the workspace's GitHub ceiling (admin)",
    description:
      "Replaces the ceiling. `revision` is the one last read; a stale one is 409 `REVISION_CONFLICT` and nothing changes. Lowering a feature refuses it from the next GitHub token on (409 `GITHUB_REFUSED` `over_workspace_ceiling`), for sessions of all settings that turn it on; raising it lets the same settings use it again. `merge` is read on every merge call, so turning it on needs no new agent settings and applies from the next call, and turning it off refuses the next call before GitHub is called (the `merge_pull_request` tool answers `github_refused` with `details.reason_code` `merge_off`); a body without `merge` saves it as false. An agent merges only with its own `features.merge` on as well (`PUT /v1/agents/{id}/github/settings`); the refusal's `details.off_in` (`agent`, `ceiling` or `both`) names the side that is off. Writes a `set_github_ceiling` receipt with the ceiling before and after. API keys are refused.",
    auth: "session",
    body: "PutGitHubSettingsRequest",
    requestExample: {
      ceiling: {
        workflows: false,
        actions: true,
        checks: false,
        issues: false,
        review: false,
        merge: true,
      },
      revision: 2,
    },
    success: {
      status: 200,
      schema: "GitHubSettingsResponse",
      description: "Stored; the settings as GET now answers them.",
      example: {
        ceiling: {
          workflows: false,
          actions: true,
          checks: false,
          issues: false,
          review: false,
          merge: true,
        },
        revision: 3,
        agents_using: {
          workflows: 0,
          actions: 2,
          checks: 0,
          issues: 0,
          review: 0,
        },
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
        pull_request: EXAMPLE_PULL_REQUEST_SETTINGS,
        pull_request_revision: 0,
        connections: [EXAMPLE_GITHUB_CONNECTION],
        apps: { author: { permissions: null }, reviewer: null },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings/pull-request",
    operationId: "putGitHubPullRequestSettings",
    tag: "Workspace settings",
    summary: "Retired: change the workspace's pull request settings",
    description:
      "Retired with the pull request settings: a pull request is laid out on the repository's template when it has one, else the platform's, and always links the session. A signed-in console session is answered 410 ENDPOINT_RETIRED with `details.reason_code` `pull_request_settings_retired`, whatever its body, and nothing is stored; the checks the protected `/v1` routes share come first (401 without a login, 403 on a failed CSRF check, 408 and 413 while the body is read). The route will be removed in a later release. Settings saved before are not read.",
    auth: "session",
    success: { status: 204, never: true },
    errors: [401, 403, 410, 413, 503],
    errorCodes: { 410: ["ENDPOINT_RETIRED"] },
    idempotent: false,
    deprecated: true,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/slack/app-approvals",
    operationId: "listSlackAppApprovals",
    tag: "Workspace settings",
    summary: "List which agent apps need a new approval in Slack",
    description: `The installed agent apps the caller can approve, ${SLACK_APP_APPROVALS_PAGE_SIZE} per page: all of them for a workspace admin, and for anyone else those of the agents they administer. \`state\` is \`needs_approval\` when a feature lacks a scope, \`unfinished\` when someone went to Slack for it after the last approval and has not come back approved, and \`approved\` otherwise. They come in that order, and within a state the agent people talked to last comes first. \`q\` searches agent and managing team names, \`state\` takes one state or \`left\` for the first two, and \`feature\` keeps the apps that lack a scope of that feature. \`total\` counts what the filters match; \`counts\`, \`missing_features\`, \`next\` and \`last_approved\` cover every app the caller can approve. An approval starts at \`POST /v1/agents/{id}/slack/app/approval/start\`, and only while \`config_token\` is \`active\`. Someone who administers no agent is refused with 403, and so are API keys.`,
    auth: "session",
    query: "ListSlackAppApprovalsQuery",
    success: {
      status: 200,
      schema: "ListSlackAppApprovalsResponse",
      description: "A page of apps, and what is left over all of them.",
      example: {
        items: [EXAMPLE_SLACK_APP_APPROVAL],
        total: 1,
        counts: { needs_approval: 1, unfinished: 0, approved: 4 },
        missing_features: [
          { feature: "reactions", scopes: ["reactions:write"], apps: 1 },
        ],
        next: EXAMPLE_SLACK_APP_APPROVAL,
        last_approved: EXAMPLE_SLACK_APP_APPROVAL.last_approved,
        config_token: "active",
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/slack/apps",
    operationId: "listWorkspaceSlackApps",
    tag: "Workspace settings",
    summary: "List the Slack apps this console made in the workspace",
    description:
      "Every agent app and the account-link app the platform made here and still keeps (`creating`, `created` or `deleting`): the link app first, then agent apps by agent name. Manual apps and ones failed, abandoned or deleted are left out. Each agent app names its agent and whether the agent's bot is installed now. `left_in_slack` has the apps closed here that Werft could not take out of Slack and no longer tries to: an admin deletes each there, then calls `POST /v1/workspaces/{id}/slack/apps/{app_id}/cleanup`. One whose `secrets.slack_bot_token` is still stored has a bot token Slack did not confirm revoked, which may still work until the app is deleted. Admins only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListWorkspaceSlackAppsResponse",
      description: "The made apps; secrets only as whether each is stored.",
      example: {
        items: [
          {
            slack_app: EXAMPLE_SLACK_APP,
            agent: {
              id: EXAMPLE_SLACK_APP.agent_id,
              name: "Release notes",
              slug: "release-notes",
              installed: true,
            },
          },
        ],
        left_in_slack: [],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/slack/system-app",
    operationId: "getSlackSystemApp",
    tag: "Workspace settings",
    summary: "The workspace's own Slack app, which sends members notices",
    description:
      "The app members link their Slack accounts with; installed by an admin, it also sends them security notices by direct message. It is no agent: it reads nothing in Slack, and neither an agent nor a routine can send through it. While `connected`, Slack is asked whether the install still works (`auth.test`, waited for at most 3 seconds): a token it says was revoked (`token_revoked`, `account_inactive`) turns the app `disconnected`, with a `disconnect_slack_system_app` receipt that names no person; any other refusal, or no answer, leaves it as it was, with `team_name` null. `recipients` counts the active members and those of them with an active linked account in that team, never who they are. `last_notice` is when the latest notice to anyone went out and how, without whom it was for. Admins only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "SlackSystemApp",
      description:
        "Whether it is installed, whom it reaches and its last send.",
      example: {
        state: "connected",
        install: {
          team_id: "T0ACME",
          team_name: "Acme",
          installed_at: "2026-12-16T05:02:00.000Z",
          installed_by: "Jae",
          disconnected_at: null,
        },
        recipients: { active: 5, reachable: 4 },
        last_notice: { at: "2026-12-16T05:02:30.000Z", status: "sent" },
        reaches_you: true,
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/install",
    operationId: "startSlackSystemAppInstall",
    tag: "Workspace settings",
    summary:
      "Get a single-use link that installs the workspace's own Slack app",
    description: `Makes the app when the workspace has none, else sends it this build's manifest (name, closed message box, the bot scopes ${SLACK_SYSTEM_BOT_SCOPES.map((scope) => `\`${scope}\``).join(" and ")}), and sets its icon; an icon Slack does not take stops nothing. An app that was removed in Slack is deleted here and made again. Linked accounts stay as they are throughout. Returns Slack's consent URL with a new OAuth \`state\`, valid ${SLACK_INSTALL_STATE_TTL_SECONDS / 60} minutes and bound to the caller, the workspace and the app. The team it must be installed in is the one the workspace's App Configuration Token belongs to (409 CONFIG_TOKEN_INVALID when none works). An earlier creation whose answer was lost answers 409 SLACK_APP_CREATING with \`uncertain: true\`; \`replace_uncertain\` gives it up. Admins only; API keys are refused.`,
    auth: "session",
    body: "CreateSlackAppRequest",
    requestExample: {},
    success: {
      status: 200,
      schema: "StartSlackInstallResponse",
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `https://slack.com/oauth/v2/authorize?client_id=${EXAMPLE_SLACK_APP.client_id}&state=<single-use>`,
        expires_at: "2026-12-16T05:10:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_APP_CREATING",
        "SLACK_INSTALL_REJECTED",
        "REVISION_CONFLICT",
        "CONFIG_TOKEN_INVALID",
        "SLACK_LINK_NOT_CONFIGURED",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the app was deleted or replaced meanwhile.",
      SLACK_INSTALL_REJECTED:
        "Here: Slack refused the manifest (`error.details.slack_error`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/install/complete",
    operationId: "completeSlackSystemAppInstall",
    tag: "Workspace settings",
    summary: "Finish installing the workspace's own Slack app",
    description:
      "The console's callback page sends the `state` and the `code` (or Slack's `error`) from Slack's redirect. The state is spent first, whatever happens next: unknown, spent, expired, or issued to another caller, workspace or app, or for an agent's app, answers 409 SLACK_INSTALL_STATE_INVALID with `error.details.reason_code`. An `error` from Slack answers 409 SLACK_INSTALL_DENIED. The code is exchanged with `oauth.v2.access`; unless the answer names this app, the workspace's Slack team, no enterprise install and both bot scopes, and `auth.test` takes the token there, nothing is stored (409 SLACK_INSTALL_REJECTED). The bot token is then sealed under the app (never returned) with an `install_slack_system_app` receipt; notices of what happens from then on go out by direct message. Every answer carries `Referrer-Policy: no-referrer`. Admins only; API keys are refused.",
    auth: "session",
    body: "CompleteSlackSystemAppInstallRequest",
    requestExample: {
      state: "state-from-the-redirect",
      code: "code-from-the-redirect",
    },
    success: {
      status: 200,
      schema: "CompleteSlackSystemAppInstallResponse",
      description: "Installed; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_INSTALL_STATE_INVALID",
        "SLACK_INSTALL_DENIED",
        "SLACK_INSTALL_REJECTED",
        "SLACK_INSTALL_CONFLICT",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the app was deleted meanwhile.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/system-app",
    operationId: "disconnectSlackSystemApp",
    tag: "Workspace settings",
    summary: "Stop the workspace's own Slack app from sending notices",
    description:
      "Ends the install and drops the bot token here, then gives the token back to Slack once (`auth.revoke`): `token_revoked` false says Slack did not take it, and it works until the app is removed in Slack. The app itself and the members' linked accounts stay, so accounts can still be linked. When another admin does it the primary owner is told, by a last direct message and in the console. Notices show in the console alone from then on. 409 SLACK_NOT_INSTALLED when it is not installed. Writes a `disconnect_slack_system_app` receipt. Admins only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DisconnectSlackSystemAppResponse",
      description:
        "Disconnected; the receipt and whether Slack took the token back.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID, token_revoked: true },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/test-notice",
    operationId: "testSlackSystemApp",
    tag: "Workspace settings",
    summary:
      "Send yourself a test notice through the workspace's own Slack app",
    description:
      "Queues one direct message to the caller's own linked Slack account and to nobody else; it goes out within seconds, and `last_notice` of the app says what came of it. 409 SLACK_NOT_INSTALLED when it cannot: `error.details.reason_code` `not_connected` (the app is not installed) or `not_linked` (the caller has no active linked account in its team). Admins only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "TestSlackSystemAppResponse",
      description: "Queued; `last_notice` says what came of it.",
      example: { status: "queued" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings/oauth-client-secret",
    operationId: "putGitHubOAuthClientSecret",
    tag: "Workspace settings",
    summary: "Set the author App's client secret for user linking (admin)",
    description:
      "Stores the client secret of the author GitHub App people link their accounts with (`oauth.connection_id`), made in GitHub under the App's settings, so people can link their GitHub account. It is kept encrypted like the App's private key and never returned, logged or echoed; the answer carries only whether one is set. Setting it again replaces it. Registering a different App, or deleting the author App, drops it. Refused with 409 `GITHUB_LINK_NOT_CONFIGURED` (`reason_code` `no_author_app`) while the workspace has no author App. `client_id` names the App the secret was made for, as `oauth.client_id` showed it; when the author App's client id is another one by the time the secret is stored (the App was replaced meanwhile), nothing is stored and the answer is 409 `REVISION_CONFLICT` (`reason_code` `github_app_changed`). Writes a `set_github_app` receipt with the secret's last four characters. Does not change the ceiling's `revision`. API keys are refused.",
    auth: "session",
    body: "PutGitHubOAuthClientSecretRequest",
    requestExample: {
      client_id: "Iv23liExampleClientId",
      client_secret: "<client-secret-from-github>",
    },
    success: {
      status: 200,
      schema: "PutGitHubOAuthClientSecretResponse",
      description: "Stored; the receipt and the user-linking state.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_LINK_NOT_CONFIGURED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings/user-link-app",
    operationId: "putGitHubUserLinkApp",
    tag: "Workspace settings",
    summary:
      "Choose the author App people link their GitHub accounts with (admin)",
    description:
      "Names the author connection (`connection_id`) whose OAuth client people link their accounts with. The client secret belongs to that connection: after a change, `oauth.client_secret_set` is that connection's, so a secret may need setting again (`PUT …/oauth-client-secret`). A link started before the change cannot finish with the old connection's state. A reviewer connection is 400 `role_mismatch`; an unknown one 404. Writes a `set_github_app` receipt with the connection before and after; `receipt_id` is null when nothing changed. API keys are refused.",
    auth: "session",
    body: "PutGitHubUserLinkAppRequest",
    requestExample: { connection_id: "019a0000-0000-7000-8000-0000000000c9" },
    success: {
      status: 200,
      schema: "PutGitHubUserLinkAppResponse",
      description: "Stored; the receipt and the user-linking state.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        oauth: {
          connection_id: "019a0000-0000-7000-8000-0000000000c9",
          client_id: "Iv23liExampleClientId",
          client_secret_set: false,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/github-packages",
    operationId: "getGitHubPackages",
    tag: "Workspace settings",
    summary:
      "The workspace's GitHub Packages bot token and allowlist (members)",
    description:
      "What sessions may fetch from GitHub Packages (npm and RubyGems) through the egress proxy. `token` says whether a bot token is registered, with its last four characters, the GitHub login it belongs to and its expiry (`expires_at` null when it never expires), never the value. `allowlist` lists each owner's package, or every package of an owner (`name` `*`), that sessions may read; an entry with `repository_id` or `agent_id` applies only to sessions of that repository or agent. Without a token, or for a package no entry names, the proxy refuses the request. `revision` is 0 until the allowlist is first saved. Any member signed in to the console reads it; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GitHubPackagesSettingsResponse",
      description: "The token's summary and the allowlist.",
      example: {
        token: {
          configured: true,
          last4: "x9Qa",
          login: "acme-packages-bot",
          expires_at: "2027-01-30T00:00:00.000Z",
          updated_at: "2026-11-01T09:00:00.000Z",
          updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina" },
        },
        allowlist: [
          {
            registry: "npm",
            owner: "acme",
            name: "*",
            repository_id: null,
            agent_id: null,
          },
        ],
        revision: 1,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-packages/token",
    operationId: "putGitHubPackagesToken",
    tag: "Workspace settings",
    summary: "Register or replace the GitHub Packages bot token (admin)",
    description:
      "Stores a bot account's classic personal access token whose only scope is `read:packages`; GitHub Packages accepts no GitHub App token. Before storing, the API calls GitHub's `GET /user` with it: a token GitHub refuses is 400 `BAD_REQUEST` (`reason_code` `token_invalid`), and one with any other scope, or a fine-grained token, which has no classic scopes, is 400 (`reason_code` `token_scopes`). The login and expiry GitHub reports are kept beside it. The token is kept encrypted and never returned, logged or echoed; only the egress proxy's requests to GitHub Packages carry it. Setting it again replaces it. Writes a `set_github_packages_token` receipt with its last four characters. API keys are refused.",
    auth: "session",
    body: "PutGitHubPackagesTokenRequest",
    requestExample: { token: "ghp_EXAMPLE" },
    success: {
      status: 200,
      schema: "GitHubPackagesWriteResponse",
      description: "Stored; the receipt and the settings.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        token: {
          configured: true,
          last4: "MPLE",
          login: "acme-packages-bot",
          expires_at: "2027-01-30T00:00:00.000Z",
          updated_at: "2026-11-01T09:00:00.000Z",
          updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina" },
        },
        allowlist: [],
        revision: 0,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE: "When GitHub cannot be asked about the token.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/github-packages/token",
    operationId: "deleteGitHubPackagesToken",
    tag: "Workspace settings",
    summary: "Remove the GitHub Packages bot token (admin)",
    description:
      "Drops the stored token; from the next request on, the proxy refuses every GitHub Packages request. The allowlist stays. Writes a `delete_github_packages_token` receipt with the token's last four characters; 404 when none is stored. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GitHubPackagesWriteResponse",
      description: "Removed; the receipt and the settings.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        token: {
          configured: false,
          last4: null,
          login: null,
          expires_at: null,
          updated_at: null,
          updated_by: null,
        },
        allowlist: [],
        revision: 0,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/github-packages/allowlist",
    operationId: "putGitHubPackagesAllowlist",
    tag: "Workspace settings",
    summary: "Replace the GitHub Packages allowlist (admin)",
    description:
      "Replaces the whole allowlist, at most 200 entries. Each entry names a registry (`npm` or `rubygems`), a GitHub owner and a package name or `*`; `repository_id` (a catalog repository id) or `agent_id` narrows it to sessions of that repository or agent. Owners compare case-insensitively. `revision` is the one last read: a stale one is 409 `REVISION_CONFLICT`. Takes effect from the next request; a session's npm scopes and gem sources follow the owners named here from its next claim. Writes a `set_github_packages_allowlist` receipt. API keys are refused.",
    auth: "session",
    body: "PutGitHubPackagesAllowlistRequest",
    requestExample: {
      allowlist: [
        {
          registry: "rubygems",
          owner: "acme",
          name: "acme-auth",
          repository_id: "billing",
          agent_id: null,
        },
      ],
      revision: 0,
    },
    success: {
      status: 200,
      schema: "GitHubPackagesWriteResponse",
      description: "Stored; the receipt and the settings.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        token: {
          configured: false,
          last4: null,
          login: null,
          expires_at: null,
          updated_at: null,
          updated_by: null,
        },
        allowlist: [
          {
            registry: "rubygems",
            owner: "acme",
            name: "acme-auth",
            repository_id: "billing",
            agent_id: null,
          },
        ],
        revision: 1,
      },
    },
    errors: [400, 401, 403, 404, 409, 413],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/apps/{app_id}",
    operationId: "deleteSlackApp",
    tag: "Workspace settings",
    summary: "Delete one of the workspace's Slack apps",
    description:
      "Closes the app in Werft first, in one transaction: the row becomes `deleted`, its stored secrets but the bot token are dropped, and its installs, the agent identities pinned to them, their channel bindings, its outbox messages not yet being sent (closed as `app_deleted`) and its agent's judgment buffer for those channels are closed, all or nothing, with a `delete_slack_app` receipt (what it closed, never a token); when that fails nothing is closed. Running sessions and their turns stay; what a running session sends to the app afterwards is refused as `app_deleted`. Then Slack is asked to revoke the bot token (`auth.revoke`), which is dropped once Slack no longer takes it, and to delete the app (`apps.manifest.delete` with the config token); a token or app Slack no longer has counts as done. When either fails, the delete still succeeds and `slack_cleanup` names the failed steps. While `slack_cleanup.retrying` is true Werft tries them again on its own, four more times over about three hours, a restart of the server included; false means an admin deletes the app in Slack's app management page and then calls `POST /v1/workspaces/{id}/slack/apps/{app_id}/cleanup`, which is where it stops at once when Slack refuses the delete or no config token works. Only when the revoke then got no answer is it tried again as often, alone, before the admin is waited for. While `auth.revoke` is among the failed steps the token may still work; deleting the app in Slack ends it too. Each try's outcome replaces the receipt's `slack_cleanup`. A bot token that does not open on this server (sealed under another master key, or its stored value is damaged) does not stop the delete: it is dropped unopened like the other secrets, `auth.revoke` is never sent and is named failed, and `slack_cleanup.bot_token_unreadable` and the receipt's `bot_token_unreadable` are true: revoke the token in the app's settings in Slack. An uninstall or token revoke event Slack sends later changes nothing. Only an app recorded in this workspace's Slack apps can be named. An agent's app takes a workspace admin or that agent's admin; any other app a workspace admin. An app Slack no longer has counts as deleted. One still being created answers 409 SLACK_APP_CREATING. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteSlackAppResponse",
      description:
        "Closed in Werft; the app as now stored. `slack_cleanup` is what Slack's side came to, null when the app was already deleted.",
      example: {
        slack_app: {
          ...EXAMPLE_SLACK_APP,
          state: "deleted",
          secrets: {
            slack_signing_secret: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
            slack_client_secret: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
            slack_bot_token: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
          },
        },
        slack_cleanup: {
          outcome: "done",
          failed_steps: [],
          message: null,
          bot_token_unreadable: false,
          retrying: false,
        },
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_APP_CREATING"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspaces/{id}/slack/apps/{app_id}/cleanup",
    operationId: "recheckDeletedSlackApp",
    tag: "Workspace settings",
    summary: "Check a deleted Slack app again after removing it in Slack",
    description:
      "For an app in `left_in_slack` of `GET /v1/workspaces/{id}/slack/apps`: an admin deletes it in Slack's app management page, then calls this. Slack is asked once more to revoke the bot token and to delete the app, and an app Slack says is not there counts as done, whichever Slack user's config token asked. What fails without an answer is tried again on its own; what Slack refuses waits for the admin again. Writes a `recheck_slack_app_delete` receipt with the outcome. When nothing waits for an admin, nothing is tried and `slack_cleanup` is null. Admins only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteSlackAppResponse",
      description: "What the try came to.",
      example: {
        slack_app: { ...EXAMPLE_SLACK_APP, state: "deleted" },
        slack_cleanup: {
          outcome: "done",
          failed_steps: [],
          message: null,
          bot_token_unreadable: false,
          retrying: false,
        },
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/slack/apps/{app_id}/secrets/{purpose}",
    operationId: "putSlackAppSecret",
    screenPending: true,
    tag: "Workspace settings",
    summary: "Set a secret of a Slack app made by hand (admin)",
    description:
      "`purpose` is `slack_signing_secret`, `slack_client_secret` or `slack_bot_token`. Only an app of kind `manual` takes values from a person: the platform writes the secrets of the apps it created (403 `server_managed_secret`), since whoever knew an app's signing secret could sign events as Slack. The value is stored encrypted under the app; the response and the `set_slack_secret` receipt carry its last four characters only. API keys are refused.",
    auth: "session",
    body: "PutSlackSecretRequest",
    requestExample: { value: "<value-from-api.slack.com>" },
    success: {
      status: 200,
      schema: "PutSlackSecretResponse",
      description: "Stored; its summary and the receipt.",
      example: {
        configured: true,
        last4: "a9f3",
        updated_at: "2026-10-23T09:00:00Z",
        updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorNotes: {
      BAD_REQUEST:
        "Also when `app_id` is not a UUID or `purpose` is not one of the three, `slack_config_token` included.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/login-providers",
    operationId: "listLoginProviders",
    tag: "Auth",
    summary: "List the sign-in providers and where each stands",
    description: `${LOGIN_PROVIDER_MANAGERS} Every provider, on or off, with the redirect URI to register at it, the endpoints discovery named, and \`state\`: \`draft\` (no client ID or secret yet), \`needs_test\`, \`ready\`, \`enabled\`, or \`enabled_secret_pending\` (on, with a new secret waiting for a test sign-in). A client secret is never returned, only its last four characters.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ListLoginProvidersResponse",
      description:
        "`console_origin_configured: false` means no provider can be made until `CONSOLE_ORIGIN` is set; `redirect_uri` is null then.",
      example: {
        providers: [LOGIN_PROVIDER_EXAMPLE],
        console_origin_configured: true,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/login-providers/discover",
    operationId: "discoverLoginProvider",
    tag: "Auth",
    summary: "Check an issuer's discovery document without saving anything",
    description: `${LOGIN_PROVIDER_MANAGERS} Reads \`<issuer>/.well-known/openid-configuration\` now and says whether this server can sign people in with it. A document that cannot be used answers 200 with \`outcome: "failed"\` and the problem; the provider's response body is never returned.`,
    auth: "session",
    body: "DiscoverLoginProviderRequest",
    requestExample: { issuer: "https://idp.example.com/realms/acme" },
    success: {
      status: 200,
      schema: "DiscoverLoginProviderResponse",
      description:
        "`ok` with the hosts this server would send requests to, or `failed` with the problem.",
      example: {
        outcome: "ok",
        endpoint_hosts: ["idp.example.com"],
        signing_algs: ["RS256"],
        token_auth_methods: ["client_secret_basic", "client_secret_post"],
        pkce_advertised: true,
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/login-providers",
    operationId: "createLoginProvider",
    tag: "Auth",
    summary: "Make a sign-in provider from its issuer; it starts off",
    description: `${LOGIN_PROVIDER_MANAGERS} Checks the issuer's discovery document and, when it can be used, keeps the endpoints it names. The provider is made off, with no client ID and no secret: register the returned \`redirect_uri\` at the provider first.`,
    auth: "session",
    body: "CreateLoginProviderRequest",
    requestExample: {
      display_name: "Keycloak",
      issuer: "https://idp.example.com/realms/acme",
    },
    success: {
      status: 201,
      schema: "LoginProviderResponse",
      description: "The new provider, in state `draft`.",
      example: {
        provider: {
          ...LOGIN_PROVIDER_EXAMPLE,
          client_id: null,
          client_secret: null,
          state: "draft",
          tested_at: null,
          revision: 1,
        },
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    errorNotes: {
      BAD_REQUEST:
        "Also when the discovery document cannot be used; `details.problem` names why.",
      ALREADY_EXISTS: "A provider with this issuer exists already.",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/login-providers/join",
    operationId: "setLoginJoin",
    tag: "Auth",
    summary: "Say who may join through the sign-in providers",
    description: `${LOGIN_PROVIDER_MANAGERS} Changes every provider in one transaction. \`invited\` sets \`jit_role\` to null on all of them, so only an address with an invite comes in for the first time. \`open\` sets it to \`member\` on each provider that has \`allowed_domains\`, so anyone in those domains joins as a member; a provider without domains is left as it is. Send every provider with the \`revision\` you read: if one was added, removed or changed since, nothing is written. People who already have an account keep signing in either way. Each provider that changes writes an \`update_login_provider\` receipt.`,
    auth: "session",
    body: "SetLoginJoinRequest",
    requestExample: {
      join: "invited",
      providers: [
        {
          id: LOGIN_PROVIDER_EXAMPLE.id,
          revision: LOGIN_PROVIDER_EXAMPLE.revision,
        },
      ],
    },
    success: {
      status: 200,
      schema: "ListLoginProvidersResponse",
      description: "Every provider after the change.",
      example: {
        providers: [LOGIN_PROVIDER_EXAMPLE],
        console_origin_configured: true,
      },
    },
    errors: [400, 401, 403, 412, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    errorNotes: {
      VERSION_MISMATCH:
        "`providers` is not every provider at its current `revision`. Read `GET /v1/login-providers` again.",
    },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/login-providers/{id}",
    operationId: "updateLoginProvider",
    tag: "Auth",
    summary: "Change a sign-in provider's settings",
    description: `${LOGIN_PROVIDER_MANAGERS} Name only the fields to change, with \`If-Match: <revision>\`. Anything but \`display_name\` makes the settings a new revision, so a provider that is off has to pass a test sign-in again before it can be turned on. On a provider that is on, \`client_id\` and \`token_auth_method\` cannot change: turn it off first. A request naming \`jit_role\` or \`allowed_domains\` that would leave a \`jit_role\` with no \`allowed_domains\` is refused with 400 and \`details.problem: jit_requires_domains\`, whatever the issuer; a provider saved that way before keeps its other fields editable. For Google (\`https://accounts.google.com\`), where anyone can make an account, \`require_verified_email: false\` is refused too (\`verified_email_required\`).`,
    auth: "session",
    body: "UpdateLoginProviderRequest",
    requestExample: { client_id: "werft-console" },
    ifMatch: "revision",
    success: {
      status: 200,
      schema: "LoginProviderResponse",
      description: "The provider after the change.",
      example: { provider: LOGIN_PROVIDER_EXAMPLE },
    },
    errors: [400, 401, 403, 404, 409, 412, 428, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      428: ["PRECONDITION_REQUIRED"],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "The provider is on and the change names its client ID or client authentication (`details.reason_code: provider_enabled`).",
      VERSION_MISMATCH:
        "The provider changed since `revision` was read; `details.current_version` is the one to send.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/login-providers/{id}/refresh-discovery",
    operationId: "refreshLoginProviderDiscovery",
    tag: "Auth",
    summary: "Read the provider's discovery document again",
    description: `${LOGIN_PROVIDER_MANAGERS} Replaces the kept endpoints with what the issuer names now. Only on a provider that is off; the settings become a new revision.`,
    auth: "session",
    success: {
      status: 200,
      schema: "LoginProviderResponse",
      description: "The provider with the endpoints discovery names now.",
      example: { provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "needs_test" } },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST:
        "The discovery document cannot be used; `details.problem` names why.",
      REVISION_CONFLICT:
        "The provider is on (`details.reason_code: provider_enabled`).",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/login-providers/{id}/client-secret",
    operationId: "setLoginProviderSecret",
    tag: "Auth",
    summary: "Set the provider's client secret",
    description: `${LOGIN_PROVIDER_MANAGERS} Write-only. On a provider that is off the value becomes its secret and the settings a new revision. On a provider that is on the value waits as a replacement: sign-ins keep the secret they have until a test sign-in passes with the new one. The value a provider that is off already has, or the one that already waits (on with none waiting: the one in use), changes nothing: no revision, no receipt, and a test that passed stands. The value in use, sent while another waits, withdraws the one that waits.`,
    auth: "session",
    body: "SetLoginProviderSecretRequest",
    requestExample: { value: "example-client-secret" },
    success: {
      status: 200,
      schema: "LoginProviderResponse",
      description:
        "The provider; the secret shows as its last four characters only.",
      example: { provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "needs_test" } },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/login-providers/{id}/test/start",
    operationId: "startLoginProviderTest",
    tag: "Auth",
    summary: "Begin a test sign-in with the provider as it is set now",
    description: `${LOGIN_PROVIDER_MANAGERS} Works on a provider that is off. Sets the flow cookie and answers the provider's URL to open; the browser comes back to the redirect URI and POST /v1/auth/oidc/callback answers \`outcome: "tested"\`. A test makes no account and no session. A pass is written down only if the settings and the secret are still the ones the test started with.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartProviderLoginResponse",
      description:
        "The test has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST:
        "The provider's authorization endpoint is plain http outside a local stack.",
      REVISION_CONFLICT:
        "The provider has no client ID or no client secret yet (`details.reason_code: not_tested`).",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/login-providers/{id}/enable",
    operationId: "enableLoginProvider",
    tag: "Auth",
    summary: "Turn a sign-in provider on",
    description: `${LOGIN_PROVIDER_MANAGERS} Only when a test sign-in passed with the settings as they are now. The provider then shows on the login page.`,
    auth: "session",
    success: {
      status: 200,
      schema: "LoginProviderResponse",
      description: "The provider, on.",
      example: { provider: LOGIN_PROVIDER_EXAMPLE },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "No test sign-in passed with the settings as they are now, or the client ID or secret is missing (`details.reason_code: not_tested`).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/login-providers/{id}/disable",
    operationId: "disableLoginProvider",
    tag: "Auth",
    summary: "Turn a sign-in provider off and end its sessions",
    description: `${LOGIN_PROVIDER_MANAGERS} In one transaction the provider goes off and every live session made through it ends, the caller's own included when they signed in with it. A replacement secret that was waiting is dropped.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DisableLoginProviderResponse",
      description: "The provider, off, and how many sessions ended.",
      example: {
        provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "ready" },
        sessions_revoked: 3,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Password sign-in is closed and this is the last provider that is on (`details.reason_code: last_provider`): open password sign-in first.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/login-providers/{id}",
    operationId: "deleteLoginProvider",
    tag: "Auth",
    summary: "Delete a sign-in provider that is off",
    description: `${LOGIN_PROVIDER_MANAGERS} Its client secret goes with it. The login methods people made through it stay, so they sign in as the same users if a provider with the same issuer is made again.`,
    auth: "session",
    success: { status: 204, description: "The provider is deleted." },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "The provider is on (`details.reason_code: provider_enabled`).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/login-settings",
    operationId: "getLoginSettings",
    tag: "Auth",
    summary: "Who may sign in with a password, and the emergency admin",
    description: `${LOGIN_PROVIDER_MANAGERS} \`password_login\` is \`on\` (everyone with a password) or \`emergency_only\` (the emergency admin alone; everyone else comes in through a provider). The emergency admin is the one admin whose password sign-in stays open either way; \`eligible: false\` says they are no longer an admin who can sign in with a password, so another has to be named before passwords can be closed. \`emergency_admin_candidates\` are the admins of the caller's workspace who can be named (on, with a password), oldest membership first, at most 100; the one named is listed like any other, while still eligible and within those 100. \`caller_has_provider_account\` says whether the caller has an account of a provider that is on; without one, PATCH refuses to close passwords (\`locks_out_actor\`) unless the caller is the emergency admin. The emergency admin's password is their own way back, not the caller's.`,
    auth: "session",
    success: {
      status: 200,
      schema: "LoginSettingsResponse",
      description:
        "The password switch, the emergency admin, how many providers are on, who can be named emergency admin, and whether the caller could come back through a provider.",
      example: {
        settings: LOGIN_SETTINGS_EXAMPLE,
        emergency_admin_candidates: [
          {
            user_id: LOGIN_SETTINGS_EXAMPLE.emergency_admin.user_id,
            email: LOGIN_SETTINGS_EXAMPLE.emergency_admin.email,
            display_name: LOGIN_SETTINGS_EXAMPLE.emergency_admin.display_name,
          },
        ],
        caller_has_provider_account: true,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "patch",
    path: "/v1/login-settings",
    operationId: "updateLoginSettings",
    tag: "Auth",
    summary: "Close or open password sign-in, or name the emergency admin",
    description: `${LOGIN_PROVIDER_MANAGERS} One change a request: \`password_login\` or \`emergency_admin_user_id\`, each one transaction and one receipt. Closing passwords (\`emergency_only\`) ends, in that transaction, every password session but the emergency admin's; from then on a password sign-in, a password invite acceptance and an admin-issued reset link are refused for everyone else. Naming another emergency admin while passwords are closed ends the former one's password sessions. The designation is replaced, never cleared. A value that is already set answers 200 with \`sessions_revoked: 0\` and leaves no receipt.`,
    auth: "session",
    body: "UpdateLoginSettingsRequest",
    requestExample: { password_login: "emergency_only" },
    success: {
      status: 200,
      schema: "UpdateLoginSettingsResponse",
      description:
        "The settings after the change, and how many sessions ended.",
      example: {
        settings: {
          ...LOGIN_SETTINGS_EXAMPLE,
          password_login: "emergency_only",
        },
        sessions_revoked: 4,
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`details.reason_code` says why. Closing passwords: `no_provider` (no provider is on), `no_emergency_admin` (none is named, or the one named can no longer sign in with a password), `locks_out_actor` (the caller is not the emergency admin and has no account of a provider that is on; GET answers this ahead as `caller_has_provider_account: false`). Naming the emergency admin: `not_eligible` (not an admin who is on and has a password), `locks_out_actor` (passwords are closed, and the caller is the one being replaced with no provider account to come back with).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/credential-lifetimes",
    operationId: "getCredentialLifetimes",
    tag: "Installation settings",
    summary: "How long a sign-in and each kind of API key may live at most",
    description: `${SETTINGS_MANAGERS} Days by kind, for the whole installation: a sign-in (\`web_session_max_days\`), a member's personal key, an agent's key, and the organization admin key, which is not issued yet. \`operator_key_max_days\` is still read and written, but no operator key is issued any more, so it bounds nothing. \`null\` is no maximum: that kind behaves as it did before this setting existed. An installation starts at 90 days for a sign-in and for the organization admin key, and 365 for the other keys.`,
    auth: "session",
    success: {
      status: 200,
      schema: "CredentialLifetimesResponse",
      description: "Every kind's maximum, in days.",
      example: { lifetimes: CREDENTIAL_LIFETIME_DEFAULT_DAYS },
    },
    errors: [401, 403, 503],
  },
  {
    method: "patch",
    path: "/v1/credential-lifetimes",
    operationId: "updateCredentialLifetimes",
    tag: "Installation settings",
    summary: "Change how long a sign-in or a kind of API key may live",
    description: `${SETTINGS_MANAGERS} Names the kinds to change; the rest stay. Each takes 1 to 365 days, or \`null\` for no maximum; \`org_admin_key_max_days\` takes no \`null\`. A sign-in is judged from when it was made, against the value as it stands: lowering \`web_session_max_days\` holds at the next request of every session, and one already older signs in again. A key's maximum is put on keys issued from then on: no key that exists is changed, whatever expiry it has or lacks, until an admin applies the lifetimes to the keys with none (POST /v1/credential-lifetimes/existing-keys/apply). One transaction and one \`set_credential_lifetimes\` receipt holding every kind's days \`before\` and \`after\`; saving the values already stored writes one too.`,
    auth: "session",
    body: "UpdateCredentialLifetimesRequest",
    requestExample: { web_session_max_days: 30, agent_key_max_days: null },
    success: {
      status: 200,
      schema: "UpdateCredentialLifetimesResponse",
      description: "Every kind's maximum after the change, and the receipt.",
      example: {
        lifetimes: {
          ...CREDENTIAL_LIFETIME_DEFAULT_DAYS,
          web_session_max_days: 30,
          agent_key_max_days: null,
        },
        receipt_id: "0d6f0f6e-3a7b-4c1d-9e2f-5a6b7c8d9e0f",
      },
    },
    errors: [400, 401, 403, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/credential-lifetimes/existing-keys",
    operationId: "previewCredentialLifetimeApply",
    tag: "Installation settings",
    summary: "The keys with no expiry that applying the lifetimes would move",
    description: `${SETTINGS_MANAGERS} Counts the live keys of the admin's workspace that have no expiry, by kind, with the latest recorded use among them: what POST /v1/credential-lifetimes/existing-keys/apply would give an expiry now. A kind whose maximum is \`null\` is \`null\`, as apply leaves its keys alone. \`operator_without_expiry\` counts live operator keys with no expiry across the installation; operator keys are revoked and none is issued any more, so it answers 0 after the upgrade. It changes nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: "CredentialLifetimeApplyPreview",
      description: "The keys with no expiry, by kind.",
      example: {
        personal: { count: 3, last_used_at: "2026-12-15T08:30:00.000Z" },
        agent: { count: 1, last_used_at: null },
        operator_without_expiry: 2,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/credential-lifetimes/existing-keys/apply",
    operationId: "applyCredentialLifetimes",
    tag: "Installation settings",
    summary: "Give the keys with no expiry one 30 days out",
    description: `${SETTINGS_MANAGERS} Every live personal and agent key of the admin's workspace that has no expiry gets one ${API_KEY_APPLY_GRACE_DAYS} days from now, for each kind whose maximum is not \`null\`, so no key ends on the day this is pressed. Keys with an expiry, however far, and revoked keys stay as they are. Each key moved carries \`lifetime_applied_at\`, from which its owner's key list tells them: a personal key's issuer, an agent key's admins. Nothing is sent outside the console. One transaction and one \`apply_credential_lifetimes\` receipt with how many keys of each kind moved and their \`expires_at\`; when none had to move nothing is written and \`receipt_id\` is null.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ApplyCredentialLifetimesResponse",
      description: "How many keys of each kind moved, and their expiry.",
      example: {
        personal: 3,
        agent: 1,
        expires_at: "2027-01-16T03:00:00.000Z",
        receipt_id: "0d6f0f6e-3a7b-4c1d-9e2f-5a6b7c8d9e0f",
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN:
        "The caller is not a signed-in admin: a member, or an API key whatever it holds.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/slack-settings",
    operationId: "getSlackSettings",
    tag: "Installation settings",
    summary: "Where Slack's events enter, for the whole installation",
    description: `${SETTINGS_MANAGERS} \`events_public_url\` is the https base an admin saved because Slack's event and interaction requests enter apart from the console (another ingress, a funnel); null means \`computed_events_base\`, the console's origin from \`CONSOLE_ORIGIN\` (null when there is none or it is not https). \`events_url_template\` is what an agent app's event subscription is sent, \`{agent_id}\` standing for the agent's id; its interactions address is beside it under \`/v1/slack/interactions/\`. The value applies to every workspace of the installation.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SlackSettings",
      description:
        "The saved address, the computed one, and what Slack is sent.",
      example: {
        events_public_url: null,
        computed_events_base: "https://werft.example.com",
        events_url_template:
          "https://werft.example.com/v1/slack/events/{agent_id}",
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "put",
    path: "/v1/slack-settings",
    operationId: "updateSlackSettings",
    tag: "Installation settings",
    summary: "Save or clear where Slack's events enter",
    description: `${SETTINGS_MANAGERS} \`events_public_url\`: an absolute https URL without a query, fragment or credentials, at most 2048 characters; a path prefix is kept and a trailing slash dropped. Null or an empty string clears it, and the base is computed from \`CONSOLE_ORIGIN\` again. A change is one transaction and one receipt (\`update_slack_settings\`, the saved and the previous address); the value already saved answers 200 without \`receipt_id\`, leaves no receipt and sends no app. After a changed address commits, every \`created\` agent app of every workspace is sent its manifest with the events address in effect (the saved one, or \`computed_events_base\` after clearing), as POST /v1/agents/{id}/slack/app/events/recheck sends it: all at once, each through its workspace's App Configuration Token. The answer waits at most 20 seconds. \`updates\` says per app what happened: \`updated\` (\`reinstall_required\` when Slack took new permissions with it), \`sending\` (Slack had not answered when the wait ended; the outcome lands on the app's \`manifest_sync\` once it does), or \`failed\` with \`reason_code\` \`config_token_inactive\`, \`events_url_unset\`, \`slack_refused\` (a rate limit included: its Retry-After is not waited out) or \`no_answer\`, the same reason the app's \`manifest_sync\` records. A failed app keeps the address it was sent before; the new address stays saved either way, and POST /v1/slack-settings/retry sends it again. \`updates\` is empty when nothing changed, or when clearing leaves no https address.`,
    auth: "session",
    body: "UpdateSlackSettingsRequest",
    requestExample: { events_public_url: "https://events.example.com/werft" },
    success: {
      status: 200,
      schema: "UpdateSlackSettingsResponse",
      description: "The settings after the change.",
      example: {
        events_public_url: "https://events.example.com/werft",
        computed_events_base: "https://werft.example.com",
        events_url_template:
          "https://events.example.com/werft/v1/slack/events/{agent_id}",
        receipt_id: EXAMPLE_RECEIPT_ID,
        updates: [
          {
            slack_app_id: "019a0000-0000-7000-8000-0000000000b1",
            agent_id: "019a0000-0000-7000-8000-0000000000c1",
            name: "Release notes",
            outcome: "updated",
            reinstall_required: false,
          },
          {
            slack_app_id: "019a0000-0000-7000-8000-0000000000b2",
            agent_id: "019a0000-0000-7000-8000-0000000000c2",
            name: "Triage",
            outcome: "failed",
            reason_code: "config_token_inactive",
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "Also when the address is not an https URL without a query, fragment or credentials (`details.reason_code: events_url_invalid`), or is longer than 2048 characters.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/slack-settings/retry",
    operationId: "retrySlackEventsUpdates",
    tag: "Installation settings",
    summary: "Send apps whose events address update failed the address again",
    description: `${SETTINGS_MANAGERS} \`slack_app_ids\` (1 to 100) are app ids from a save's \`updates\`; each is sent the events address in effect again, as the save sends it, and \`updates\` answers per app. An id that is no longer a \`created\` agent app answers \`failed\` with \`reason_code: not_found\`, \`agent_id\` and \`name\` null. Writes no receipt: the saved address does not change.`,
    auth: "session",
    body: "RetrySlackEventsUpdatesRequest",
    requestExample: {
      slack_app_ids: ["019a0000-0000-7000-8000-0000000000b2"],
    },
    success: {
      status: 200,
      schema: "RetrySlackEventsUpdatesResponse",
      description: "What happened per app.",
      example: {
        updates: [
          {
            slack_app_id: "019a0000-0000-7000-8000-0000000000b2",
            agent_id: "019a0000-0000-7000-8000-0000000000c2",
            name: "Triage",
            outcome: "updated",
            reinstall_required: false,
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/github-webhook-settings",
    operationId: "getGitHubWebhookSettings",
    tag: "Installation settings",
    summary: "Where GitHub's App webhooks enter, for the whole installation",
    description: `${SETTINGS_MANAGERS} \`webhook_public_url\` is the https base an admin saved, where GitHub reaches this API; null when none is, and then Apps made from the console's manifest get no webhook and Git skills sync without push deliveries. \`webhook_url\` is what an App's webhook is set to (\`<base>/v1/github/webhook\`). \`apps\` are the Apps a save sets: one per App that a connection in any workspace holds a webhook secret for; \`other_workspaces\` counts the workspaces besides the caller's that hold it. An App added with its key and no webhook secret is not set. The value applies to every workspace of the installation.`,
    auth: "session",
    success: {
      status: 200,
      schema: "GitHubWebhookSettings",
      description:
        "The saved address, the webhook URL, and the Apps a save sets.",
      example: {
        webhook_public_url: "https://hooks.example.com",
        webhook_url: "https://hooks.example.com/v1/github/webhook",
        apps: [
          {
            app_id: 123456,
            name: "werft-agent-1a2b",
            other_workspaces: 0,
            deliveries: {
              state: "ok",
              last: {
                received_at: "2026-01-01T00:00:00.000Z",
                event: "push",
                repository: "acme/skills",
                failure: null,
              },
              failed_24h: 0,
              mismatched: null,
            },
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "put",
    path: "/v1/github-webhook-settings",
    operationId: "updateGitHubWebhookSettings",
    tag: "Installation settings",
    summary: "Save or clear where GitHub's App webhooks enter",
    description: `${SETTINGS_MANAGERS} \`webhook_public_url\`: an absolute https URL without a query, fragment or credentials, at most 2048 characters; a path prefix is kept and a trailing slash dropped. Null or an empty string clears it. A change is one transaction and one receipt (\`update_github_webhook_settings\`, the saved and the previous address); the value already saved answers 200 without \`receipt_id\`, leaves no receipt and sets no App. After a changed address commits, each App in \`apps\` is set to the new \`webhook_url\` on GitHub with its own JWT (\`PATCH /app/hook/config\`, the URL only: the secret and content type stay), and \`updates\` says what GitHub answered per App: \`updated\`, or \`failed\` with \`reason_code\` \`github_rejected\` (GitHub refused the App's token), \`url_refused\` (GitHub refused the URL), \`github_unreachable\`, or \`key_unreadable\` (no key of the App opens under this server's master key). A failed App keeps its old URL; the address stays saved either way, and POST /v1/github-webhook-settings/retry sends it again. What GitHub answered is in no receipt and is not kept. Clearing sets no App: GitHub's hook config cannot turn a webhook off.`,
    auth: "session",
    body: "UpdateGitHubWebhookSettingsRequest",
    requestExample: { webhook_public_url: "https://hooks.example.com" },
    success: {
      status: 200,
      schema: "UpdateGitHubWebhookSettingsResponse",
      description:
        "The settings after the change, and what GitHub said per App.",
      example: {
        webhook_public_url: "https://hooks.example.com",
        webhook_url: "https://hooks.example.com/v1/github/webhook",
        apps: [
          { app_id: 123456, name: "werft-agent-1a2b", other_workspaces: 0 },
        ],
        receipt_id: EXAMPLE_RECEIPT_ID,
        updates: [
          { app_id: 123456, name: "werft-agent-1a2b", outcome: "updated" },
        ],
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "Also when the address is not an https URL without a query, fragment or credentials (`details.reason_code: webhook_url_invalid`), or is longer than 2048 characters.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/github-webhook-settings/retry",
    operationId: "retryGitHubWebhookUpdates",
    tag: "Installation settings",
    summary: "Set Apps whose webhook update failed to the saved address again",
    description: `${SETTINGS_MANAGERS} \`app_ids\` (1 to 100) are App ids from a save's \`updates\`; each is set to the saved \`webhook_url\` on GitHub again, as the save does, and \`updates\` answers per App. An id that is no longer an App in \`apps\` answers \`failed\` with \`reason_code: not_found\` and \`name: null\`. Writes no receipt: the saved address does not change.`,
    auth: "session",
    body: "RetryGitHubWebhookUpdatesRequest",
    requestExample: { app_ids: [123456] },
    success: {
      status: 200,
      schema: "RetryGitHubWebhookUpdatesResponse",
      description: "What GitHub said per App.",
      example: {
        updates: [
          { app_id: 123456, name: "werft-agent-1a2b", outcome: "updated" },
        ],
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "No address is saved (`details.reason_code: webhook_url_unset`): save one first.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/monitoring",
    operationId: "getMonitoring",
    tag: "Installation settings",
    summary: "Where the server's logs, metrics and traces are sent",
    description: `${SETTINGS_MANAGERS} \`connection\` is null while nothing is sent. \`has_credential\` says whether a credential is stored; no answer, receipt or log holds it or any part of it. \`state\` is \`connected\`, \`partly_failing\` (the latest try of some signals failed) or \`failing\` (of all). Each signal gives when it last went through and why the latest try did not: \`reason\` is Werft's own word and \`status\` the HTTP status, where the receiver answered. What the receiver wrote is not kept. A signal with nothing to send is not failing. \`from_environment\` is true while the connection is the one carried over from the server's \`OTEL_*\` environment, still to that address, and sends traces alone. The connection is the whole installation's.`,
    auth: "session",
    success: {
      status: 200,
      schema: "Monitoring",
      description: "The connection, and how the latest tries went.",
      example: { connection: EXAMPLE_MONITORING_CONNECTION },
    },
    errors: [401, 403, 503],
  },
  {
    method: "put",
    path: "/v1/monitoring",
    operationId: "connectMonitoring",
    tag: "Installation settings",
    summary:
      "Test where monitoring data goes, and store it when every test went",
    description: `${SETTINGS_MANAGERS} Sends one test record of each of \`signals\` to \`target\` over OTLP/HTTP. When all went through the connection is stored in place of the one before, with a \`connect_monitoring\` receipt, and answers \`connected\`. When one did not, nothing is stored, the connection there was goes on, and \`failed\` gives each signal's result. \`refused\` sent nothing: \`field\` is the field to change and \`reason\` why. \`credential\` is the destination's own: an API token (\`grafana_cloud\`), an API key (\`datadog\`), a secret key (\`langfuse\`) or the authorization header (\`custom\`: \`Name: value\`, or the value of \`Authorization\`). Left out, the stored one is kept while the destination and its address stay the same; for another address it is never sent and has to be given again. Null takes it off. The address must be \`https://\` and public, and a credential is required. \`custom\` alone may also be on the internal network, and there alone be \`http://\` or have no credential: the rules are a model connection's, so loopback, link-local and cloud metadata addresses and the installation's own are refused. The address is judged again each time something is sent, and no redirect is followed. \`langfuse\` takes \`traces\` alone.`,
    auth: "session",
    body: "ConnectMonitoringRequest",
    requestExample: {
      target: { destination: "datadog", site: "us5.datadoghq.com" },
      signals: ["logs", "traces"],
      credential: "<API key>",
    },
    success: {
      status: 200,
      schema: "ConnectMonitoringResponse",
      description: "Stored, or why not.",
      example: {
        outcome: "failed",
        results: [
          { signal: "logs", failure: null },
          {
            signal: "traces",
            failure: { reason: "credential_refused", status: 403 },
          },
        ],
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "The connection was changed or removed while this one was tested (`details.reason_code: monitoring_connection_changed`); nothing was stored.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/monitoring",
    operationId: "disconnectMonitoring",
    tag: "Installation settings",
    summary: "Stop sending monitoring data and delete the stored credential",
    description: `${SETTINGS_MANAGERS} Writes a \`disconnect_monitoring\` receipt; with no connection it changes nothing. What was sent stays with the receiver. A collector still named in the server's environment is not connected again.`,
    auth: "session",
    success: {
      status: 200,
      schema: "Monitoring",
      description: "No connection.",
      example: { connection: null },
    },
    errors: [401, 403, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/monitoring/test",
    operationId: "testMonitoring",
    tag: "Installation settings",
    summary: "Send a test record through the connection as it is stored",
    description: `${SETTINGS_MANAGERS} Sends one test record of each signal the connection has, and notes how each went as any other try's. Changes nothing else and writes no receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: "TestMonitoringResponse",
      description: "How each signal went, and the connection after it.",
      example: {
        results: [
          { signal: "logs", failure: null },
          {
            signal: "traces",
            failure: { reason: "too_many_requests", status: 429 },
          },
        ],
        connection: EXAMPLE_MONITORING_CONNECTION,
      },
    },
    errors: [401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "There is no connection (`details.reason_code: monitoring_connection_changed`).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/installation-config",
    operationId: "getInstallationConfig",
    tag: "Installation settings",
    summary: "Execution settings for the whole installation",
    description: `${SETTINGS_MANAGERS} Each key gives \`value\`, what applies now; \`default\`, what applies while nothing is saved; \`saved\`, false until an admin saves the key or an upgrade carries its old environment variable in; and \`blocked\`, true while that variable held a value the key does not accept and nothing is saved: only what the key sets is refused (503, retryable) until a value is saved, and no default stands in. \`pending_request_ttl_sec\` is how long a permission or question a session raised takes answers once registered (1 to 604800 seconds); while blocked, a permission or question is not registered. A session queues every input it is given; no key limits how many. \`storage_limit_bytes\` is the input bytes the installation retains before the next input answers 413; while it is blocked, a new session or input is refused. \`session_cost_limit_usd\` (above 0, up to 1000000) and \`session_token_limit\` (0 sets none) stop a session that reached either: it is launched, claimed and given nothing more, and a new provider call is refused. A raised limit reaches a running worker at its next claim; a lowered one stops the next provider call. While either is blocked, no session is launched and no provider call is opened. \`workspace_enforce\` (\`warn\`, \`fail\`, \`off\`) is what a worker does once its workspace outgrows its quota, read at each claim. \`session_archive_after_days\` (0 archives nothing, otherwise 30 to 3650) and \`session_archive_dry_run\` (true only counts) are read by the session event archive job at each run; while either is blocked, the job moves nothing and exits 1. \`session_archive\` is not a setting: whether this API's object store settings could hold archived events (\`reason\`: \`object_store_disabled\` or \`unversioned\` when not); it does not know whether the job itself is turned off. \`audit_export_enabled\` (default false) copies the installation's audit rows to the object store under \`audit-log/\`, those from before it was turned on too; saving true answers 400 (\`details.reason_code: object_store_disabled\`) where this API has no object store. \`audit_export\` is not a setting: how that copy stands. Its \`state\` is \`off\`, \`unavailable\` (no object store), \`waiting\` (on, and the reconciler has said nothing for 10 minutes), \`running\` or \`stopped\` (on, and nothing goes out since \`stopped_since\`), and \`reason\` says why it is unavailable or stopped: \`object_store_disabled\`, \`key_missing\` or \`key_differs\` (the reconciler has no export key, or not the one the database holds: run the migrate step again), \`object_store_failed\`, or \`rows_failed\` (the rows of some table could not be read or confirmed; the others go out). \`waiting_rows\` are the rows not copied yet (null while it is off), without those from before the start still to be counted while \`reading_earlier_rows\`. Absent from an API older than it. \`workspace_stopped_ttl_sec\`, \`workspace_paused_ttl_sec\` and \`workspace_detached_ttl_sec\` (0 to 315360000 seconds) are how long a stopped session, a paused one with a checkpoint to resume from, and an open one whose worker left (counted from then, and only if its checkpoint covers its last turn) keep their workspace before a scheduler pass reclaims it; 0 reclaims it at the next pass, and a later resume or input restores from the checkpoint. While any of the three is blocked, none of these sessions' workspaces is reclaimed. \`workspace_detached_ttl_sec\` is absent from an API older than it. A permission or question with an approval-wait checkpoint that nobody answers for \`pending_request_park_after_sec\` (1 to 604800, default 300; at once for a turn no person asked, and when every execution slot is taken while a session waits for one) parks its turn and frees the worker, and then takes answers until \`parked_request_ttl_sec\` (1 to 604800, default 604800) after it was registered. What an agent asks back about work another agent handed it is waited for as long. A session's \`permission_wait\` only shortens the first two. Unless the park wait is below \`pending_request_ttl_sec\` and that is not above the parked lifetime, requests wait on their worker and expire at \`pending_request_ttl_sec\`. No setting turns parks off. The values apply to every workspace of the installation. \`packages_redirect_overlaps\` is not a setting: the saved \`packages_redirect_hosts\` entries some workspace also allows its agents to reach directly, kept from before saving them was refused; a save may drop them one by one or leave them and change the others. Absent from an API older than it. \`allowed_address_refusals\` is not a setting either: the saved allowed addresses of any workspace, public or private, that adding there now is refused as \`packages_redirect_host\` or \`resolves_to_private\`, each \`host:port\` once with its \`reason\`; kept from a carry of an old list, which carries a name on a private address all the same, or an add before the address became one, they stay until an admin removes them. Absent from an API older than it. \`budget_time_zone\` (an IANA time zone name, default \`UTC\`) is where team and person budget accounts, and the month an unknown price is held to, start each month: at 00:00 on the 1st there. A saved change starts from the 1st of the next month as the zone in force counts it; the month under way keeps its boundary and its account row. \`budget_time_zone_change\` is not a setting: \`{previous, applies_from}\` while a saved zone waits for that 1st, \`previous\` cutting months until \`applies_from\`, and null once the saved zone cuts them. A second change in the same month keeps \`previous\` and \`applies_from\`. Absent from an API older than it. \`slack_channel_kind_check_utc_minute\` (0 to 1439, default 240, which is 04:00 UTC) and \`slack_channel_kind_check_interval_hours\` (1 to 168, default 24) say when the Slack role asks Slack again whether each channel with sessions is public or private, and moves the sessions of one that changed. The checks fall every interval from that minute of 1970-01-01. A change applies from the next check due.`,
    auth: "session",
    success: {
      status: 200,
      schema: "InstallationConfig",
      description: "Every key, as it applies now.",
      example: INSTALLATION_CONFIG_EXAMPLE,
    },
    errors: [401, 403, 503],
  },
  {
    method: "patch",
    path: "/v1/installation-config",
    operationId: "updateInstallationConfig",
    tag: "Installation settings",
    summary: "Save execution settings",
    description: `${SETTINGS_MANAGERS} Only the keys sent change; saving a key's default keeps it saved, so an old environment variable is never carried in again. Only the primary owner saves \`session_cleanup_after_days\` (\`session_cleanup.manage\`). All keys are one transaction and one receipt (\`update_installation_config\`, each changed key's value and the one before); values already saved answer 200 without \`receipt_id\` and leave no receipt. This API applies a change at once; another replica within 10 seconds. A permission or question already registered keeps the wait it was given. A raised cost limit reaches a running worker at its next claim; a lowered one stops its next provider call.`,
    auth: "session",
    body: "UpdateInstallationConfigRequest",
    requestExample: {
      pending_request_ttl_sec: 3600,
      session_cost_limit_usd: 10,
    },
    success: {
      status: 200,
      schema: "UpdateInstallationConfigResponse",
      description: "Every key after the change.",
      example: {
        ...INSTALLATION_CONFIG_EXAMPLE,
        pending_request_ttl_sec: {
          value: 3600,
          default: 1800,
          saved: true,
          blocked: false,
        },
        session_cost_limit_usd: {
          value: 10,
          default: 25,
          saved: true,
          blocked: false,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "Also when a value is outside its key's range or of another type; `details.issues[].path` names that key. An unknown key is reported on the body itself, with an empty `path`. `packages_redirect_hosts` adding an entry some workspace also allows its agents to reach directly (the same host at the same port, case, a trailing dot and IPv6 brackets aside) is `details.reason_code: allowed_address_overlap`, those entries as sent in `details.hosts`; nothing is saved. Entries the saved list already shared with an allowed address are not counted: a list that drops one of them, or adds or drops one that overlaps nothing, is saved. An allowed address added at the same time is judged after the save or before it, never beside it. A `budget_time_zone` this API's runtime lists but the database does not know is `details.reason_code: unknown_time_zone`; nothing is saved.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/lost-checkpoint-notices",
    operationId: "listLostCheckpointNotices",
    tag: "Installation settings",
    summary: "Checkpoints a test installation gave up at start",
    description: `${NOTICE_MANAGER} One entry for each start at which the API gave up the checkpoints an emptied object store held (\`CHECKPOINT_OBJECTS_LOST=forget\`, accepted only on a test installation whose object store is LocalStack) and that nobody has closed yet, oldest first. The console shows them as a banner on every page, and \`GET /readyz\` counts their sessions in \`detail.checkpoints_forgotten_on_boot\`. Empty on an installation that never gave any up.`,
    auth: "session",
    success: {
      status: 200,
      schema: "LostCheckpointNotices",
      description: "The notices still open.",
      example: LOST_CHECKPOINT_NOTICES_EXAMPLE,
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/installation-status",
    operationId: "getInstallationStatus",
    tag: "Installation settings",
    summary: "What the console says about the installation itself",
    description: `${NOTICE_MANAGER} \`profile\` is \`INSTALLATION_PROFILE\`. \`no_disk_quota\` is true when the API runs with \`EXECUTION_WORKSPACE_QUOTA=off\`: worker workspaces have no kernel quota, and each worker measures its own at most once a minute and stops a turn that outgrows the limit. The console then shows a note on the workspace settings screen, and \`GET /readyz\` stays ready with \`detail.no_disk_quota\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "InstallationStatus",
      description: "The installation's profile and disk quota.",
      example: { profile: "test", no_disk_quota: true },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/lost-checkpoint-notices/close",
    operationId: "closeLostCheckpointNotices",
    tag: "Installation settings",
    summary: "Close the notices of checkpoints given up at start",
    description: `${NOTICE_MANAGER} Closes the named notices for the whole installation and records who closed them: the banner goes for everyone and \`GET /readyz\` stops counting them. The sessions stay in \`recovery_required\` until each gets its recovery decision. Send the ids that were read, so a start that gave up more after the read stays open; one request takes up to 100, and a longer list goes in several. An id that names no open notice changes nothing.`,
    auth: "session",
    body: "CloseLostCheckpointNoticesRequest",
    requestExample: { ids: [EXAMPLE_LOST_CHECKPOINT_NOTICE_ID] },
    success: {
      status: 200,
      schema: "LostCheckpointNotices",
      description: "The notices still open after the close.",
      example: { notices: [] },
    },
    errors: [400, 401, 403, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/conversation-runtime-tokens",
    operationId: "listConversationRuntimeTokens",
    tag: "Installation settings",
    summary: "The conversation runtimes' tokens",
    description: `${SETTINGS_MANAGERS} One row per token a conversation runtime was given, live ones first, then the newest. A runtime gets its token by enrolling when it starts: \`seat\` is its Pod's name (\`enrolled_via: kubernetes\`) or its container's hostname (\`socket\`), and \`default\` for a token read from the API's environment (\`origin: env\`). \`reported_at\` is when its runtime last asked for a turn or beat for one. A token's text and its hash are never returned. \`unanswered\` is there only once no runtime is there, none has asked for two minutes (one that stopped without saying so counts as there for 200 seconds after it last asked, so it shows about 3 minutes 20 seconds after), and the workspace has an agent whose conversation switch is \`on\`: those agents' ids and names, and \`since\`, when a runtime last asked (null when none ever did).`,
    auth: "session",
    success: {
      status: 200,
      schema: "ConversationRuntimeTokens",
      description: "Every token.",
      example: { tokens: [EXAMPLE_CONVERSATION_RUNTIME_TOKEN] },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/conversation-runtime-tokens/{token_id}/revoke",
    operationId: "revokeConversationRuntimeToken",
    tag: "Installation settings",
    summary: "Take a conversation runtime's token back",
    description: `${SETTINGS_MANAGERS} In one transaction the token stops opening anything, the turns it holds end as \`lease_expired\` (a called turn is tried again) and a \`revoke_conversation_runtime_token\` receipt is written. Its runtime is refused from then on and goes down; the same Pod, or the same hostname, enrols no more, so a new Pod or container has to take its place. A token that is not live, or unknown, answers 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "RevokeConversationRuntimeTokenResponse",
      description: "The token as it is now and the turns that ended with it.",
      example: {
        token: {
          ...EXAMPLE_CONVERSATION_RUNTIME_TOKEN,
          revoked_at: "2026-12-16T09:05:00.000Z",
          revoke_reason: "operator",
          held_turns: 0,
          responding: false,
        },
        ended_turn_ids: ["5f0c3a52-0a43-4b62-9d0e-2c1b8a7e6f11"],
        receipt_id: "9b6d2f0e-7a1c-4e55-8f3a-6c2d1e0b4a97",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/conversation-runtime-tokens/{token_id}",
    operationId: "deleteConversationRuntimeToken",
    tag: "Installation settings",
    summary: "Forget a conversation runtime's token that was taken back",
    description: `${SETTINGS_MANAGERS} Removes the row of a token that is no longer live, such as one a dead node left behind, and writes a \`delete_conversation_runtime_token\` receipt. 409 \`REQUEST_STALE\` with \`details.reason_code\`: \`runtime_token_live\`, the token has to be revoked first; \`runtime_token_holds_turns\`, a turn leased under it has not ended yet. Forgetting a token an operator revoked also forgets that its Pod or hostname may not enrol.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteConversationRuntimeTokenResponse",
      description: "The receipt of the removal.",
      example: { receipt_id: "9b6d2f0e-7a1c-4e55-8f3a-6c2d1e0b4a97" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/logout",
    operationId: "logout",
    tag: "Auth",
    summary: "Revoke the session cookie",
    description:
      "Revokes the cookie session that sent the request and clears the cookie. The user's other sessions stay signed in.",
    auth: "session",
    success: {
      status: 204,
      description: "The session is revoked and the cookie cleared.",
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "Also when the caller is not a cookie session (an API key).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/auth/me",
    operationId: "getAuthMe",
    tag: "Auth",
    summary: "The authenticated principal, user and workspace",
    description:
      "Returns the authenticated principal and workspace. The principal retains its credential scopes. Top-level `scopes` excludes `sessions:write` or `sessions:control` when the person cannot submit or control a session. For a cookie session, `permissions` lists management actions after workspace assignments and primary ownership checks. Each request still checks its target. For an API key, `user` is null and `permissions` is empty. A legacy key may have no workspace. `workspace_primary_owner` names the workspace's primary owner to its admins, null while there is none. `slack_account` is there only while the linked Slack account could not be checked and the Slack guest setting holds the person for it: `unconfirmed` when the check may pass later, `unreadable` when Slack refused every app of the workspace.",
    scope: "read",
    success: {
      status: 200,
      schema: "AuthMeResponse",
      description:
        "The caller and the actions available before resource checks.",
      example: {
        principal: {
          kind: "user",
          id: EXAMPLE_USER_ID,
          workspace_id: EXAMPLE_WORKSPACE.id,
          role: "admin",
          scopes: ALL_SCOPES,
        },
        user: {
          id: EXAMPLE_USER_ID,
          email: "owner@example.com",
          display_name: "Ada Owner",
          locale: "ko",
        },
        workspace: EXAMPLE_WORKSPACE,
        scopes: ALL_SCOPES,
        permissions: [
          "workspace.manage",
          "audit_retention.manage",
          "member.manage",
          "team.manage",
          "api_key.manage",
          "api_key.manage_own",
          "account.link",
          "agent.create",
          "agent.manage",
          "agent.admin.manage",
          "agent.ownerless.manage",
          "binding.manage",
          "session.audit_read",
          "session.admin_list",
          "usage.installation_read",
          "usage.agent_read",
          "usage.people_read",
          "judgment.read",
          "conversation_turn.read",
          "egress_denial.read",
          "installation.settings.manage",
        ],
      },
    },
    errors: [401, 503],
    errorNotes: {
      UNAUTHORIZED: "Also when the session's workspace no longer exists.",
    },
  },
  {
    method: "patch",
    path: "/v1/auth/me",
    operationId: "updateAuthMe",
    tag: "Auth",
    summary: "Change the signed-in user's own name and language",
    description:
      "Changes the fields that are sent, at least one, on the signed-in user and nobody else. `display_name` is the name every member of the workspace sees: 1 to 64 characters once trimmed, of visible text on one line, without control characters or characters that reorder or hide text. A name that changes writes a `rename_self` receipt with the old and the new one, and records written before keep the name they were written with. `locale` (`ko`, `ja` or `en`) is what `user.locale` in GET /v1/auth/me returns and the language the user's Slack notices are written in. Slack's ephemeral notices follow the reader's language; a thread's replies and notices follow the language of whoever started the session. A user who never saved one reads English.",
    auth: "session",
    body: "UpdateAuthMeRequest",
    requestExample: { display_name: "Ada Lovelace", locale: "en" },
    success: { status: 204, description: "What was sent is saved." },
    errors: [400, 401, 403, 413, 503],
    errorNotes: {
      FORBIDDEN:
        "Also when the caller is not a cookie session (an API key), or has just lost their membership.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/auth/me/login-methods",
    operationId: "listMyLoginMethods",
    tag: "Auth",
    summary: "The signed-in user's own ways to sign in",
    description:
      "The password and the provider accounts linked to the signed-in user, whether each can be used now (`usable`: a password that is set, or a provider that is on), and the providers that are on and not linked yet (`linkable`). `can_change` is false once the session is older than ten minutes: sign in again to link or remove one. `confirmed` is false for a way that was connected without the user confirming it with one they had: one linked by its address alone, from a session or a provider that could not confirm them, or by a release that did not ask. It signs the user in and confirms nothing else as them. `current` marks the way this session was signed in with. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListMyLoginMethodsResponse",
      description: "The user's ways to sign in, and what can be linked.",
      example: {
        methods: [
          {
            id: "0d6f4b1e-2a37-4c58-9e60-b1c2d3e4f5a6",
            kind: "password",
            provider: null,
            issuer: null,
            email_at_link: null,
            created_at: "2026-10-01T09:00:00Z",
            last_login_at: "2026-10-11T09:00:00Z",
            usable: true,
            confirmed: true,
            current: true,
          },
        ],
        linkable: [
          {
            id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
            display_name: "Example IdP",
          },
        ],
        can_change: true,
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  {
    method: "post",
    path: "/v1/auth/me/login-methods/{provider_id}/link/start",
    operationId: "startMyLoginMethodLink",
    tag: "Auth",
    summary:
      "Begin linking a provider account to the signed-in user; answers the provider's URL to open",
    description:
      'For an account with a password, only from a session made within the last ten minutes. Send your current password, which counts against your login failure window: nothing is linked when it is wrong. An account that signs in only with a provider has no password to send: it starts at POST /v1/auth/me/reauth/start with `action.kind: link_login_method` instead. Sets the flow cookie, bound to this user and this session; the browser comes back to the redirect URI and POST /v1/auth/oidc/callback answers `outcome: "linked"` in the same session. A sign-in flow cannot be turned into a link, and a link cannot be ended from another session. The link writes a `link_login_method` receipt whose `confirmed_with` is `password`, `provider`, or null when the person\'s provider could not confirm them.',
    auth: "session",
    body: "StartMyLoginMethodLinkRequest",
    requestExample: { current_password: "correct horse battery" },
    success: {
      status: 200,
      schema: "StartProviderLoginResponse",
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 401, 403, 404, 413, 429, 503],
    errorNotes: {
      FORBIDDEN:
        "The caller is not a cookie session, the session is older than ten minutes (`details.reason_code: session_too_old`), or the current password is wrong.",
      NOT_FOUND: "No provider has this id, or it is turned off.",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/me/reauth/start",
    operationId: "startReauth",
    tag: "Auth",
    summary:
      "Begin signing in again to confirm one action; answers the provider's URL to open",
    description:
      'For an account without a password, to do something a session alone may not. Sets the flow cookie, bound to this user, this session and this action. The provider is the one the session was signed in with, and it is asked to sign the person in again (`prompt=login`, `max_age=0`; Google is sent `max_age=0` alone). The browser comes back to the redirect URI, and POST /v1/auth/oidc/callback checks the sign-in, does the action and answers `outcome: "reauthenticated"`. `link_login_method` links one more way to sign in: like a link by password, it starts only from a session made within the last ten minutes, and the callback answers `outcome: "link_started"` with the next URL to open. Starting again replaces the earlier flow of the same browser.',
    auth: "session",
    body: "StartReauthRequest",
    requestExample: {
      action: {
        kind: "transfer_primary_owner",
        user_id: "7b0c3f1a-2d4e-4f8a-9c1b-5e6d7a8b9c0d",
      },
    },
    success: {
      status: 200,
      schema: "StartProviderLoginResponse",
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example&prompt=login&max_age=0",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      FORBIDDEN:
        "The caller is not a cookie session, or may not do this action. `details.reason_code` is `session_too_old` for a link from a session older than ten minutes, and `method_unconfirmed` when the session's way to sign in was linked without being confirmed, which confirms nothing but another link.",
      NOT_FOUND:
        "The provider the session was signed in with is gone or turned off.",
      REVISION_CONFLICT:
        "The account has a password, which confirms the action instead (`details.reason_code: password_required`).",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/auth/me/login-methods/{id}",
    operationId: "unlinkMyLoginMethod",
    tag: "Auth",
    summary: "Remove one of the signed-in user's ways to sign in",
    description:
      "Only from a session made within the last ten minutes, like a link. In one transaction the way to sign in is removed and every live session made with it ends, this one included when it was. Removing the password clears it, and it does not come back: a reset link is issued only to an account that has a password. Refused when no usable way to sign in would be left: a provider that is off does not count as one. A session signed in with an unconfirmed way (`confirmed: false`) removes that way alone. Writes an `unlink_login_method` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: "UnlinkMyLoginMethodResponse",
      description: "Removed, and how many sessions ended with it.",
      example: {
        sessions_revoked: 1,
        receipt_id: "7a1c9e3b-5d2f-4a6c-8e0b-1d3f5a7c9e2b",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      UNAUTHORIZED:
        "Also when the session ended, or its user was turned off, while the request waited its turn: nothing was removed.",
      FORBIDDEN:
        "The caller is not a cookie session, the session is older than ten minutes (`details.reason_code: session_too_old`), or it was signed in with an unconfirmed way and asks to remove another (`details.reason_code: method_unconfirmed`).",
      NOT_FOUND: "The user has no way to sign in with this id.",
      REVISION_CONFLICT:
        "It is the only usable way to sign in the user has (`details.reason_code: last_login_method`): while password sign-in is closed a password counts as one only for the emergency admin. Or it is the emergency admin's password (`details.reason_code: emergency_admin`): name another admin first.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/auth/me/login-sessions",
    operationId: "listLoginSessions",
    tag: "Auth",
    summary: "The signed-in user's own live sign-ins",
    description:
      "Every session of the signed-in user that is neither ended nor expired, the one that sent the request marked `current`: the browser's user agent as sent at sign-in, how it signed in (`login_method`, null for a session made before sessions recorded it), when it began, when it was last used and when it expires (`expires_at` is the sliding expiry, or the end of the installation's maximum for a sign-in when that comes first). `last_seen_at` moves at most once an hour and is null until it first does. Ordered by `last_seen_at`, most recent first and null last, then by `created_at`, newest first. No address or place is stored, so none is returned. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListLoginSessionsResponse",
      description: "The user's live sign-ins.",
      example: {
        sessions: [
          {
            id: "3f2a6c1e-8b4d-4e7a-9c10-5d6e7f8a9b0c",
            current: true,
            user_agent:
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            login_method: {
              kind: "oidc",
              provider_display_name: "Example IdP",
            },
            created_at: "2026-10-11T09:00:00Z",
            last_seen_at: "2026-10-12T08:30:00Z",
            expires_at: "2026-10-26T08:30:00Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  {
    method: "delete",
    path: "/v1/auth/me/login-sessions/{id}",
    operationId: "revokeLoginSession",
    tag: "Auth",
    summary: "End one of the signed-in user's sign-ins",
    description:
      "Ends the session at once: its cookie answers 401 from the next request. Ending the session that sent the request also clears its cookie. No recent sign-in is asked for, so a session left open elsewhere can be ended from any of the user's sessions. Writes no receipt, as logout writes none.",
    auth: "session",
    success: {
      status: 204,
      description: "The session is ended.",
    },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND:
        "The user has no live session with this id: another user's session answers the same.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/auth/me/login-sessions/revoke-others",
    operationId: "revokeOtherLoginSessions",
    tag: "Auth",
    summary: "End every sign-in of the user but this one",
    description:
      "Ends every live session of the signed-in user except the one that sent the request, and answers how many it ended: none when there were no others. No recent sign-in is asked for. Writes no receipt, as logout writes none.",
    auth: "session",
    success: {
      status: 200,
      schema: "RevokeOtherLoginSessionsResponse",
      description: "How many sessions ended.",
      example: { sessions_revoked: 2 },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/auth/me/view-marks/{view}",
    operationId: "readViewMark",
    tag: "Auth",
    summary: "When the signed-in user last saw a console view",
    description:
      "The time the signed-in user last marked `view` seen, or null before they first did. It is kept for the user in this workspace, not for the browser, so every device reads the same. The only view is `home`. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ViewMarkResponse",
      description: "The user's mark for the view.",
      example: { view: "home", seen_at: "2026-10-12T08:30:00Z" },
    },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND: "`view` is not a console view that keeps a mark.",
    },
  },
  {
    method: "put",
    path: "/v1/auth/me/view-marks/{view}",
    operationId: "markViewSeen",
    tag: "Auth",
    summary: "Mark a console view seen up to a time",
    description:
      "Moves the signed-in user's mark for `view` forward to `seen_at` and answers the mark as stored. A time before the stored mark changes nothing and answers the stored mark; a time ahead of the server's clock is stored as the server's present time. Sending the same time again answers the same. Writes no receipt.",
    auth: "session",
    body: "MarkViewSeenRequest",
    requestExample: { seen_at: "2026-10-12T08:30:00Z" },
    success: {
      status: 200,
      schema: "ViewMarkResponse",
      description: "The mark as stored after the request.",
      example: { view: "home", seen_at: "2026-10-12T08:30:00Z" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND: "`view` is not a console view that keeps a mark.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions",
    operationId: "createSession",
    tag: "Sessions",
    summary: "Durably accept a session and its first input",
    description:
      "Creates a session of an agent (`agent_id`) and queues `message` as turn `1`; the session starts on the agent's settings as they are now, the last saved. `agent_release_id` is no longer taken (400, naming `agent_id`). A preview sends `settings_id`, the saved settings it tries, instead of `agent_id`. A private agent (`GET /v1/agents/{id}/usage`) is used only by the members of its teams, the workspace's admins, its admins and the members of its managing team; for anyone else its settings answer 404, the very answer of settings that do not exist, before the integrity and state refusals below and whatever else the caller lacks (a key without the scope, or bound to another agent, or a Slack channel past its ceiling, included). Whoever may use the agent starts it, inside it or not, and a personal key as its creator. The session runs the spec of the agent's active settings (their connection, runtime and the card's model); a preview alone runs the settings it names. The session's detail shows those settings in `agent` (`settings_label`, `settings_version_no`, `settings_is_active`), and `GET /v1/admin/sessions` in `agent_settings_id`. `repository_id` is optional; a repository named here is checked against the agent's GitHub settings list where those apply and against the workspace ceiling, else 403 GITHUB_REFUSED. A session created without one starts in an empty workspace, has no repository of its own (`POST /v1/sessions/{id}/pull-requests` must name an attached one with `repository_id`) and its detail's `repository_id` is null. The 201 means the input is stored, not that it ran: follow the turn with `GET /v1/sessions/{id}/turns/{turn_id}` or the event stream. `model` picks one of the models the settings' connection offers; omitted, the model of the settings' card runs. The session's detail reports it as `model`. A session waits in `queued` while no execution slot is free; it is never refused for that. A key bound to the agent may create it (it reads the agent's `id` from `GET /v1/usable-agents`). Omitted, an agent with GitHub settings starts without a repository and attaches what it needs, and an agent with none uses the settings' `repository_id`. Settings whose connection is disabled or gone, or whose model left the connection's list, answer 409 RELEASE_SPEC_UNAVAILABLE; so do stored settings this build cannot read (ones a newer build stored) when they are the settings the session would run, with `details.reason_code` `release_unreadable` and its `release_id`. An agent that is paused or archived answers 409 AGENT_NOT_RUNNABLE with `details.reason_code` `agent_inactive`, and an agent with no active settings answers 404. An active agent no one administers (`ownerless`) is not refused for that. A retry of a session made earlier gets its first answer. The caller limits of the agent (`GET /v1/agents/{id}/caller-limits`) that reach the caller are merged (the workspace's, those of the teams the caller is in, and the Slack channel's) and fixed on the session as `caller_limit`; the first turn runs under the creator's limit, so a start is checked the way an input is: a repository outside the merged `repositories`, an MCP server outside `mcp_servers`, or a tool the settings load that `tools_deny` names answers 403 `FORBIDDEN` with `details` `{reason_code: caller_limited, dimension: repository | mcp_server | tool}` and no session. The write merges the limits again under lock, and its result wins over a rule changed since. The receipt settles with turn `1`: `succeeded` when it completes, parks to wait for a person's answers (`interrupted` with reason `input_wait_parked`; the turn that carries on is a turn of its own), gives its slot up (`interrupted` with reason `slot_yielded`; the turn that carries on is a turn of its own) goes on in a new turn after a long run (`interrupted` with reason `ran_long`; the turn that carries on is a turn of its own) or goes on in another worker because its own was told to stop (`interrupted` with reason `worker_drained`; the turn that carries on is a turn of its own. When the third turn in a row carried on this way is stopped again with no tool finished, no turn carries it on: the session waits for a person, its stream says `turn_drain_held`, and the receipt stays `succeeded`), `failed` when it fails, is otherwise interrupted, or is cancelled, `unknown` when its outcome is unknown. `succeeded` says the input was taken, not that the work is done: read the end from the session's state or its events (a stop that waits for a person is the `turn_drain_held` event).",
    scope: "write",
    body: "CreateSessionRequest",
    requestExample: {
      agent_id: "019a0000-0000-7000-8000-0000000000b1",
      repository_id: "sample-app",
      message: "Add a health check endpoint and a test for it.",
    },
    success: {
      status: 201,
      schema: "CreateSessionResponse",
      description:
        "The session and its first turn are stored; `receipt_id` tracks the acceptance.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        turn_id: "1",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
        status: "queued",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: {
      400: ["BAD_REQUEST"],
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "IDEMPOTENCY_CONFLICT",
        "RELEASE_SPEC_UNAVAILABLE",
        "AGENT_NOT_RUNNABLE",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      BAD_REQUEST:
        "A body its schema refuses, `agent_id` missing included, names each field at fault in `details.issues` (`RequestBodyInvalidDetails`).",
      GITHUB_REFUSED:
        "`repository_not_allowed`: the agent's GitHub settings cannot be read, they do not list `repository_id`, the workspace ceiling does not allow the session's repository (one named, or the agent settings' one when the agent has no GitHub settings), or one of `attached_repository_ids` is the session's own repository, not listed there, or outside the workspace ceiling, or the list was sent for an agent with no GitHub settings. No receipt is written: `details.receipt_id` is null.",
      UNSUPPORTED_CAPABILITY:
        "The settings' connection is disabled, its runtime is no longer shipped, its connection does not offer `model`, or `repository_id` is not in the catalog.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions",
    operationId: "listSessions",
    tag: "Sessions",
    summary: "List the owner's sessions, newest first",
    description:
      "Lists the sessions of the credential's owner that the caller can read, newest `created_at` first, closed ones included, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. `status` keeps only sessions reporting that status, `needs_input` included; `relation` keeps the ones the caller started, was shared or administers the agent of; `q` searches titles and id prefixes; `agent_id` keeps the sessions of one agent, on any of its settings. Every filter only narrows what the caller can read. It changes nothing. `status` and `admission_state` each accept one value or a comma-separated list. A session must match at least one value from each supplied filter.",
    scope: "read",
    query: "ListSessionsQuery",
    success: {
      status: 200,
      schema: "ListSessionsResponse",
      description: "One page of session summaries.",
      example: {
        items: [EXAMPLE_SESSION_SUMMARY],
        next_cursor: null,
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/counts",
    operationId: "countSessions",
    tag: "Sessions",
    summary: "Count the sessions a list would return, per status",
    description:
      "Counts, for each status, the sessions `GET /v1/sessions` would list with that `status` and the same `relation` and `q` when read to its last page; `total` is their sum. A session the caller cannot read is never counted. It changes nothing. `status` and `admission_state` accept the same single values and comma-separated lists as the list endpoint. `cost_usd` and `awaiting_me` also follow those filters. The `cut_off` count is already included in `idle`. `by=agent` also answers `agents`, the `running`, `needs_input` and `idle` sessions of each agent, which add up to the same counts. An agent that `GET /v1/sessions` does not name to the caller is never named here: its sessions stand in one row for all such agents. A server older than `by` ignores it and sends no `agents`.",
    scope: "read",
    auth: "session",
    query: "CountSessionsQuery",
    success: {
      status: 200,
      schema: "CountSessionsResponse",
      description: "The number of sessions per status.",
      example: {
        counts: {
          queued: 0,
          running: 2,
          needs_input: 1,
          idle: 5,
          failed: 1,
          stopped: 3,
          cut_off: 1,
        },
        total: 12,
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/timeline",
    operationId: "readTimeline",
    tag: "Sessions",
    summary: "What happened in the workspace, newest first",
    description:
      "Lists, newest `at` first, what happened after `since` and up to `until` (the server's present time when omitted, answered as `as_of`): a session started (`session_started`), a turn ended (`turn_ended`, with `outcome` `succeeded`, `failed` or `stopped`), a session asked a person for input (`input_requested`, with `request_kind`), and an agent replied in a channel conversation (`conversation_replied`, with no `session_id`). An item carries no message or answer text, only ids, the agent, the time and the session's title. `session_title` is the title `GET /v1/sessions` serves the caller. It is null for an untitled session, for a title withheld because its Slack message was deleted, and for a conversation reply. A session's events are listed when the caller can read the session in `GET /v1/sessions` and it is no preview; a reply is listed for the workspace's admins and for an agent's live admins. Nothing asked for in a private channel or a DM is listed, for any reader, admins included: those are read in the conversation tab. `agent_id` keeps one agent's events; `outcome` keeps only the turns that ended that way. `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor` with the same `since` and `as_of` as `until` for the next page. It changes nothing.",
    auth: "session",
    query: "TimelineQuery",
    success: {
      status: 200,
      schema: "TimelineResponse",
      description: "One page of events.",
      example: {
        items: [
          {
            id: "42",
            kind: "turn_ended",
            at: "2026-10-12T08:30:00Z",
            agent: { id: EXAMPLE_AGENT_ID, name: "release-helper" },
            session_id: EXAMPLE_SESSION_ID,
            session_title: "Release notes for v1.4",
            outcome: "succeeded",
            request_kind: null,
          },
        ],
        next_cursor: null,
        as_of: "2026-10-12T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "A query its schema refuses, or a `cursor` this list did not hand out.",
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}",
    operationId: "getSession",
    tag: "Sessions",
    summary: "Session detail with projection, execution and durability",
    description:
      "Reads one session: its `admission_state` (whether it takes input and controls: `active`, `pausing`, `paused`, `resuming`, `stopping`, `stopped`, `recovery_required`, `closing`, `closed`), its `status`, the current `revision`, the execution as last observed, the number of pending requests, `attention` (why the session is held or slowed, if it is) and checkpoint `durability`. Read `revision` here and send it as `expected_revision` to pause, resume, close, terminate or decide recovery. `status: needs_input` and `attention` are computed on each read; reading changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: "SessionDetail",
      description: "The session as it stands now.",
      example: EXAMPLE_SESSION_DETAIL,
    },
    errors: [401, 404, 503],
  },
  {
    method: "patch",
    path: "/v1/sessions/{id}",
    operationId: "updateSession",
    tag: "Sessions",
    summary: "Rename the session",
    description:
      "Sets `title`, in any admission state; the session's `revision` does not change and no receipt is written. Allowed to the session's creator, the workspace's admins, and the admins of its agent. Anyone else the session is visible to, through its share, gets 403; anyone it is not visible to, 404. A changed title is a `status` event on the stream carrying `title`; naming the title the session already has writes none. Answers with the session as `GET /v1/sessions/{id}` reads it.",
    scope: "write",
    auth: "session",
    body: "UpdateSessionRequest",
    requestExample: { title: "Fix the flaky checkout test" },
    success: {
      status: 200,
      schema: "SessionDetail",
      description: "The session with its new title.",
      example: EXAMPLE_SESSION_DETAIL,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/share",
    operationId: "getSessionShare",
    tag: "Sessions",
    summary: "Who sees the session",
    description:
      "Readable by whoever sees the session. A session never re-shared reads `workspace` at revision 0. `audience_limited` is true when `workspace` does not reach every member just by being one: the session is an agent's, and the agent is not held by the 'Unassigned agents' team of migration 0243, so those inside the agent see it, and for a public channel's session also whoever may use the agent. `audience` names which. The team is the one that managed the agent when the session was last shared with it: once the agent has moved to another team, that team's people and the workspace's admins see the session, and the new team's do not.",
    scope: "read",
    auth: "session",
    success: { status: 200, schema: "SessionShare" },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/share",
    operationId: "setSessionShare",
    tag: "Sessions",
    summary: "Change who sees the session",
    description:
      "`private` is the creator alone; `people` and `team` add the people or the current members of the teams named; `workspace` is every member, or, while `audience_limited` holds, those inside the agent and for a public channel's session whoever may use it (GET /v1/sessions/{id}/share). A person's session is changed only by its creator; a session an API key made, by admins and the admins of its agent. Anyone else the session is visible to gets 403; anyone it is not visible to, 404. A session that is `private` now stays so: any other scope is 409 `REVISION_CONFLICT` with `reason_code` `private_session`, whoever asks, and the team goes on in a new session. Narrowing a shared session to `private` is allowed and is then kept, save that a session no person started (an agent key's, a routine's) is 409 with `session_without_starter`. A preview is 409 with `preview_session`, a private channel's session with `private_channel_session`. Open event streams that may no longer see the session end. Writes a `share_session` receipt unless the share was already as asked (`receipt_id` null). A session moved because its Slack channel changed kind gets one too, whose `reason` is `slack_channel_converted` (Slack's message of the change), `slack_message_channel_kind` (a message showed the channel's kind had changed) or `operator_private_channel_migration` (a server command an earlier release had).",
    auth: "session",
    body: "SetSessionShareRequest",
    success: { status: 200, schema: "SetSessionShareResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/audit-read",
    operationId: "auditReadSession",
    tag: "Admin",
    summary: "Read a session outside its share, with a reason",
    description:
      "The workspace's primary owner only; other admins get `403`. Returns the session detail and a page of its turns, whatever the share. Nothing on the session changes and no other action is opened by it. A turn whose instruction was deleted in Slack keeps its `message` and `terminal_reason` here, with `source_deleted_at` set; every other read leaves them out. `author_kind` says who sent the instruction in Slack, as the turn kept it: `member`, `guest`, `external`, or `unconfirmed` when it kept none; null when no person sent it there. A turn that goes on with people's answers is marked with who answered, or `unconfirmed` when more than one person did. While the workspace's `audit_slack_text_hidden` setting is on, a turn written in Slack has an empty `message` and `message_hidden: true`, and a title made from a Slack message is null (`title_hidden: true` for the session's own).\n\nSend `justification_category`, `justification` and `justification_reference` with every request, next pages included. A request whose note or reference is missing or only whitespace, or whose category is missing, reads nothing and answers 403 with `reason_code` `justification_required`. A category outside the five values, an empty or whitespace-only string included, answers 400. Allowed and refused reads are recorded with what was sent.",
    auth: "session",
    body: "AuditReadRequest",
    success: { status: 200, schema: "AuditReadResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/turns/{turn_id}/audit-tool-calls",
    operationId: "auditReadSessionToolCalls",
    tag: "Admin",
    summary: "Read one turn's tool calls outside the share, with a reason",
    description:
      "The workspace's primary owner only, as `POST /v1/sessions/{id}/audit-read`; other admins, members and API keys get `403`. Returns the tool calls of one turn, oldest first, with each call's input and result as the session screen is sent them, subagents' calls included. Calls of a turn whose instruction was deleted in Slack carry their names alone. The `audit_slack_text_hidden` setting does not change tool inputs or results. Values are masked when they are stored; this read masks nothing further. There is no search and no download.\n\nSend `justification_category`, `justification` and `justification_reference` as for the session's audit read. Each allowed or refused request is recorded with the turn's number. A read that cannot be recorded returns nothing.",
    auth: "session",
    body: "AuditToolCallsRequest",
    success: { status: 200, schema: "AuditToolCallsResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/admin/sessions",
    operationId: "listAdminSessions",
    screenPending: true,
    tag: "Admin",
    summary: "Every session of the workspace, metadata only",
    description:
      "Admins. Who made each session, its agent settings id, state and share scope, newest first; no content, title or summary.",
    auth: "session",
    success: { status: 200, schema: "ListAdminSessionsResponse" },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/admin/audit-targets",
    operationId: "listAuditTargets",
    tag: "Admin",
    summary: "What Audit view can open for one person, metadata only",
    description:
      "The primary owner, signed in. Lists the topics of the DMs of the person named by `user_id`, the private channel threads they asked something in, and the sessions they started that are frozen, that an admin hid, or that your own sharing does not reach. Newest activity first. A conversation has one row per thread or topic, `topic_id`, and one with a null `topic_id` for what was written in none. Each row holds ids, the kind, the agent, the last activity, `hidden_at` once an admin hid it, and either the turn count or the session's status and share scope. It holds no text, title or summary, and nothing can be searched by content. Sessions hidden by the unused-session cleanup, and conversations deleted since, are left out. A person of another workspace lists nothing. Opening a row is a separate audit read with a reason.",
    auth: "session",
    query: "AuditTargetsQuery",
    success: {
      status: 200,
      schema: "ListAuditTargetsResponse",
      description: "One page of targets, newest activity first.",
      example: {
        items: [
          {
            kind: "conversation",
            id: EXAMPLE_SESSION_ID,
            topic_id: "019a0000-0000-7000-8000-0000000000f2",
            conversation_kind: "dm",
            agent_id: EXAMPLE_AGENT_ID,
            last_activity_at: "2026-11-02T09:00:00Z",
            hidden_at: null,
            turn_count: 4,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/admin/session-cleanups",
    operationId: "listSessionCleanups",
    tag: "Admin",
    summary: "The sessions the unused-session cleanup told, hid or put off",
    description:
      "Admins. `state=notified` lists the sessions told they go, soonest first (one whose `delete_after` is null, its notice's Slack line not yet seen sent or seen not to go, comes last); `state=deleted` the ones hidden, with those being purged, soonest purge first; `state=deferred` the ones put off because a push request or a recovery decision was still open. `restorable` is true while `POST /v1/admin/session-cleanups/{session_id}/restore` can still bring a session back. `title` and `slack_permalink` are null for a session the caller may not read. `counts` counts the workspace's sessions in each state, whatever the page. No turn's content is in it. It changes nothing.",
    auth: "session",
    query: "ListSessionCleanupsQuery",
    success: {
      status: 200,
      schema: "ListSessionCleanupsResponse",
      description: "One page of the list asked for, and the counts.",
      example: {
        counts: { notified: 1, deleted: 0, purging: 0, purged: 3, deferred: 0 },
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            state: "notified",
            title: "Fix the flaky checkout test",
            agent_id: EXAMPLE_AGENT_ID,
            requested_by_user_id: EXAMPLE_USER_ID,
            slack_permalink: null,
            last_used_at: "2026-08-02T09:00:00Z",
            notified_at: "2026-11-02T09:00:00Z",
            delete_after: "2026-11-09T09:00:00Z",
            slack_notice: "sent",
            deleted_at: null,
            purge_after: null,
            restorable: false,
            deferred_at: null,
            deferred_reason: null,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/admin/session-cleanups/{session_id}/restore",
    operationId: "restoreSessionCleanup",
    tag: "Admin",
    summary: "Bring back a session the unused-session cleanup hid",
    description:
      "Admins, signed in. Brings back, as it was, a session the cleanup deleted, while its `purge_after` has not passed: it reads and lists again, and nothing of the session itself changes. Writes a `restore_inactive_session` receipt. A session already restored answers as it was, with the time it was restored and no new receipt. A session that is not deleted (told only, being purged or purged), or whose restore time ran out, answers 409 `REQUEST_STALE` with `details.reason_code` `not_restorable` and its cleanup `details.state` (null when the cleanup never named it).",
    auth: "session",
    success: {
      status: 200,
      schema: "RestoreSessionCleanupResponse",
      description: "The session is back, since `restored_at`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        state: "restored",
        restored_at: "2026-11-12T10:30:00Z",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/admin/conversation-hiding-preview",
    operationId: "previewConversationHiding",
    tag: "Admin",
    summary: "What hiding a conversation would take with it",
    description:
      "Admins, signed in. `conversation` names one: the id of a session of it or of its topic, the console address of the session, a link to a Slack message in it, or the first eight characters of a session's id. A conversation the caller may see answers with its place, its sessions and the copies made from them, and what stays elsewhere; the primary owner gets this for every conversation, without the titles they may not see. One the caller may not see answers `conversation: null` to a whole id or link, and `404` to eight characters, as one that is not there does. `state: hidden` is a conversation already in the caller's list. It changes nothing.",
    auth: "session",
    query: "PreviewConversationHidingQuery",
    success: {
      status: 200,
      schema: "PreviewConversationHidingResponse",
      description: "The conversation as the caller may know it.",
      example: { state: "shown", conversation: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/admin/hidden-conversations",
    operationId: "hideConversation",
    tag: "Admin",
    summary: "Hide a conversation with its sessions",
    description:
      "Admins, signed in. Takes `conversation`, named as in `GET /v1/admin/conversation-hiding-preview`, with a `reason`, or `hide_request_id` for one a person asked to hide. The conversation is one Slack thread, one DM topic or one session no thread holds, with every agent's part in it and every session opened from it. What runs in them stops, and what waits for an answer is cancelled. From then on no list, page, search, API or agent shows it; its data stays on the server. Copies of its sessions are hidden too, but for those in `keep_session_ids`; one there that the caller may not see is hidden all the same, and the answer does not say so. Writes a `hide_conversation` receipt with ids, times and the reason. `409 REQUEST_STALE` (`already_hidden`) for one in the caller's list already; `404` for one that is not there, or that another admin hid and the caller may not see.",
    auth: "session",
    body: "HideConversationRequest",
    requestExample: {
      conversation: EXAMPLE_SESSION_ID,
      reason: "sensitive",
      keep_session_ids: [],
    },
    success: {
      status: 201,
      schema: "HiddenConversation",
      description: "The hidden conversation, as the caller's list shows it.",
      example: EXAMPLE_HIDDEN_CONVERSATION,
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/admin/hidden-conversations",
    operationId: "listHiddenConversations",
    tag: "Admin",
    summary: "The hidden conversations, last hidden first",
    description:
      "Admins, signed in. The primary owner gets every one. Another admin gets those they may see, and those they hid without seeing: the latter with `conversation: null`, by id and time alone. A hidden conversation the caller may not know of is not in the list and nothing says so. `restorable` is true where the caller may bring it back.",
    auth: "session",
    query: "ListHiddenConversationsQuery",
    success: {
      status: 200,
      schema: "ListHiddenConversationsResponse",
      description: "One page of the list.",
      example: { items: [EXAMPLE_HIDDEN_CONVERSATION], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/admin/hidden-conversations/{id}",
    operationId: "getHiddenConversation",
    tag: "Admin",
    summary: "One hidden conversation",
    description:
      "Admins, signed in. As one row of `GET /v1/admin/hidden-conversations`; `404` for one not in the caller's list.",
    auth: "session",
    success: {
      status: 200,
      schema: "HiddenConversation",
      description: "The hidden conversation.",
      example: EXAMPLE_HIDDEN_CONVERSATION,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/admin/hidden-conversations/{id}/restore",
    operationId: "restoreHiddenConversation",
    tag: "Admin",
    summary: "Bring a hidden conversation back",
    description:
      "Admins, signed in: the primary owner for any conversation, another admin for one they may see now (`403` with `details.reason_code` `primary_owner_only` for one they hid without seeing). It shows again to whoever may see it now, with the share it had, and its agents read it again. A session hidden with another conversation as well stays hidden, and nothing that was stopped starts by itself. Writes a `restore_conversation` receipt. `409 REQUEST_STALE` (`wrong_state`) for one to be deleted.",
    auth: "session",
    success: { status: 204, description: "The conversation is back." },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/admin/hidden-conversations/{id}/deletion",
    operationId: "scheduleConversationDeletion",
    tag: "Admin",
    summary: "Book the deletion of a hidden conversation, seven days from now",
    description:
      "The primary owner, signed in. Until `delete_after` it can be called off with `DELETE` on this path; from then on it cannot be undone. In an installation with an object store it is deleted again when a backup is restored; without one a restored backup may bring it back. A booking can be let go after a restore or a restart of the database server: the conversation stays hidden with `deletion_released_at` set, and the primary owner is told. Deleted are what was said in the conversation, its summaries and the records of when the agent joined in, and, within a day after that, the contents and files of every session hidden with it. The fact that the sessions ran, what they cost and the audit log stay, and so do messages in Slack and what agents remember. `session_count` is how many sessions you saw listed with it: nothing is booked when another was hidden with it since. Send your current password, which counts against your login failure window. An account that signs in only with a provider has none to send: it starts at POST /v1/auth/me/reauth/start with `action.kind: delete_conversation`, and the deletion is booked when the person has signed in again. Writes a `schedule_conversation_deletion` receipt, with the reason chosen and no content.",
    auth: "session",
    body: "ScheduleConversationDeletionRequest",
    requestExample: {
      reason: "personal_data",
      session_count: 2,
      current_password: "the password you sign in with",
    },
    success: { status: 204, description: "The deletion is booked." },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    errorNotes: {
      FORBIDDEN:
        "You are not the workspace's primary owner, or the current password is wrong.",
      REQUEST_STALE:
        "A deletion is already booked or under way (`details.reason_code: wrong_state`), or another number of sessions is hidden with it than `session_count` (`sessions_changed`).",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/admin/hidden-conversations/{id}/deletion",
    operationId: "cancelConversationDeletion",
    tag: "Admin",
    summary: "Call off the deletion of a hidden conversation",
    description:
      "The primary owner, signed in, until its `delete_after`. The conversation stays hidden and nothing of it was deleted. This is recorded in the object store as well, so that it holds in a database restored from a backup. Writes a `cancel_conversation_deletion` receipt. `409 REQUEST_STALE` (`wrong_state`) where no deletion is booked, or its days are over.",
    auth: "session",
    success: { status: 204, description: "The deletion is called off." },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/admin/conversation-hide-requests",
    operationId: "listConversationHideRequests",
    tag: "Admin",
    summary: "The people who asked to have a conversation of theirs hidden",
    description:
      "Admins, signed in. The requests that wait, oldest first: who asked, when and the reason they chose. Which conversation it is, its kind and its place are not in it.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListConversationHideRequestsResponse",
      description: "The requests that wait.",
      example: {
        items: [
          {
            id: "b7d0c2f4-1e3a-4c5b-8d6e-9f0a1b2c3d4e",
            requested_by_user_id: EXAMPLE_USER_ID,
            requested_at: "2026-12-24T09:00:00Z",
            reason: "sensitive",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/admin/conversation-hide-requests/{id}/refuse",
    operationId: "refuseConversationHideRequest",
    tag: "Admin",
    summary: "Turn down a request to hide a conversation",
    description:
      "Admins, signed in. The conversation stays as it is and its person may ask again. Writes a `refuse_hide_request` receipt. `404` when the request no longer waits.",
    auth: "session",
    success: { status: 204, description: "The request no longer waits." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/conversation-hiding",
    operationId: "getConversationHiding",
    tag: "Sessions",
    summary: "Whether a conversation of the caller's is hidden, or asked to be",
    description:
      "Every member, signed in. `conversation_id` is the id of a session or of a DM topic. `may_request` is true for the person who started the conversation while it is not hidden. `hidden` answers those who could see it: when it was hidden, when they asked for it if they did, whom to ask to bring it back, whether its content is being deleted or was (`deletion`; nothing brings it back then), and whether its messages are in Slack. For any other id, one that does not exist included, all three are false or null.",
    auth: "session",
    query: "ConversationHidingQuery",
    success: {
      status: 200,
      schema: "ConversationHidingResponse",
      description: "What the caller may know of its hiding.",
      example: { may_request: true, request: null, hidden: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/conversation-hide-requests",
    operationId: "requestConversationHiding",
    tag: "Sessions",
    summary: "Ask the admins to hide a conversation of the caller's",
    description:
      "The person who started the conversation, signed in, with a reason if they choose one. It goes on as it is until an admin hides it. One request waits for a conversation at a time: asking again answers with the one that waits. `404` for a conversation the caller did not start, or one hidden already.",
    auth: "session",
    body: "RequestConversationHidingRequest",
    requestExample: {
      conversation_id: EXAMPLE_SESSION_ID,
      reason: "sensitive",
    },
    success: {
      status: 201,
      schema: "RequestConversationHidingResponse",
      description: "The request that waits.",
      example: {
        request: {
          id: "b7d0c2f4-1e3a-4c5b-8d6e-9f0a1b2c3d4e",
          requested_at: "2026-12-24T09:00:00Z",
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/conversation-hide-requests/{id}",
    operationId: "withdrawConversationHideRequest",
    tag: "Sessions",
    summary: "Take back a request to hide a conversation",
    description:
      "The person who asked, signed in. `404` when it no longer waits, or is another's.",
    auth: "session",
    success: { status: 204, description: "The request no longer waits." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/admin/sessions/{id}/terminate",
    operationId: "adminTerminateSession",
    tag: "Admin",
    summary: "End any session of the workspace, with a reason",
    description:
      "Admins, whatever the session's share; a private channel's session outside their reach is stopped this way only while frozen. The `justification` is recorded with the decision and becomes the stop reason. The session's `admin_termination` then says when and why (not who), and its requester can no longer resume it or start it fresh (403 FORBIDDEN, `details.reason_code` `admin_terminated`), only start a new session; this holds for a session already stopped too. Otherwise as `POST /v1/sessions/{id}/terminate`.",
    auth: "session",
    body: "AdminTerminateSessionRequest",
    success: { status: 202, schema: "TerminateSessionResponse" },
    errors: [...CONFLICTS, 403, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSED",
      ],
    },
  },
  {
    method: "post",
    path: "/v1/admin/sessions/{id}/pull-requests/close",
    operationId: "adminCloseSessionPullRequests",
    tag: "Admin",
    summary: "Close a frozen session's open pull requests",
    description:
      "Admins, signed in. Closes, as the GitHub App, each open pull request of a session whose requester was disabled. It reads nothing of the session: the answer is pull request numbers and states only. A pull request already closed or merged answers that state. One that could not be closed answers `open`, and the same request tries it again. The `justification` is recorded with the decision, and each pull request leaves a `close_pull_request` receipt. A session that is not frozen answers 404, as one that is not there does. A frozen session that began in a private channel is closed this way too.",
    auth: "session",
    body: "AdminClosePullRequestsRequest",
    requestExample: { justification: "Offboarding, ticket OPS-12" },
    success: {
      status: 200,
      schema: "AdminClosePullRequestsResponse",
      description: "Where each open pull request ended up.",
      example: { pull_requests: [{ number: 7, state: "closed" }] },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/admin/sessions/{id}/recovery-decisions",
    operationId: "adminDecideSessionRecovery",
    screenPending: true,
    tag: "Admin",
    summary: "Decide recovery for any session of the workspace",
    description:
      "Admins only, whatever the session's share. The decision's `reason` is the justification, recorded with the decision. Otherwise as `POST /v1/sessions/{id}/recovery-decisions`.",
    auth: "session",
    body: "RecoveryDecisionRequest",
    success: { status: 202, schema: "RecoveryDecisionResponse" },
    errors: [...CONFLICTS, 403, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
    },
  },
  {
    method: "post",
    path: "/v1/admin/sessions/{id}/execution-revocation",
    operationId: "adminRevokeSessionExecution",
    screenPending: true,
    tag: "Admin",
    summary: "Revoke a session's execution Grant, with a reason",
    description:
      "Admins, signed in, on any session of the workspace by its id, whatever its share or private channel: it stops the run and opens nothing of the session. In one step it fences the current worker out, revokes the session's worker tokens and holds the session from running until `POST /v1/admin/sessions/{id}/execution-restore`; it does not touch the session's owner or any other session. The `reason` is kept on the session and its `execution_revoked` event, which names the actor as `admin`. Writes a `revoke_execution` receipt, `accepted` until the execution is seen gone. A session already revoked answers 200 with the time it was revoked, a null `receipt_id` and nothing changed. A session of another workspace answers 404. A closed session answers 409 `SESSION_CLOSED`; a session on a legacy pod binding answers 409 `REQUEST_STALE` with `details.reason_code` `legacy_binding`.",
    auth: "session",
    body: "AdminSessionExecutionRequest",
    requestExample: { reason: "Its agent key leaked; stop it until rotated" },
    success: {
      status: 200,
      schema: "AdminRevokeSessionExecutionResponse",
      description: "The session is revoked, since `revoked_at`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        state: "revoked",
        revoked_at: "2026-11-12T10:30:00Z",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SESSION_CLOSED", "REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/admin/sessions/{id}/execution-restore",
    operationId: "adminRestoreSessionExecution",
    screenPending: true,
    tag: "Admin",
    summary: "Lift a session's execution revocation, with a reason",
    description:
      "Admins, signed in, as `POST /v1/admin/sessions/{id}/execution-revocation`. Nothing else is undone: revoked tokens stay revoked and the session keeps the state it reached, for its owner to resume or an admin to decide its recovery. Records an `execution_restored` event with the `reason`. A session that is not revoked answers `not_revoked` and changes nothing. A revocation made on the server, which an earlier release's grants command could, or one kept before who revoked was recorded, answers 409 `REQUEST_STALE` with `details.reason_code` `operator_revoked` and changes nothing: only `grants.ts restore` on the server lifts it. While the revoked execution has not been seen gone it answers 409 `REQUEST_STALE` with `details.reason_code` `execution_unconfirmed` and its `details.execution_id`.",
    auth: "session",
    body: "AdminSessionExecutionRequest",
    requestExample: { reason: "The key was rotated" },
    success: {
      status: 200,
      schema: "AdminRestoreSessionExecutionResponse",
      description: "The session may run again, or was not revoked.",
      example: { session_id: EXAMPLE_SESSION_ID, state: "restored" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/usage",
    operationId: "getSessionUsage",
    tag: "Sessions",
    summary: "Estimated cost of a session and whether every turn reported it",
    description:
      "Reads the session's estimated provider cost and token count over its lifetime, its cost and token limits, and how many inputs it has queued (`queued_input_count`). A session queues every input it is given. The cost is the platform's estimate from the model calls it saw, not a bill, and it is the cost of the calls whose price is known. A call whose requested or answering model neither the platform's price tables nor its LiteLLM snapshot names, or that falls outside the entry of a model a table names (a prompt longer than its rates cover), has no amount: it adds nothing to the cost, and the cost limit does not count it. `unknown_price` gives those calls' count and their tokens; while its `call_count` is above 0 the cost is that of the other calls alone, and what the session cost in all is unknown. On a connection that bills (`billing` other than `none`) a provider call naming a model of unknown price is refused before it is sent. A call can still be marked as of unknown price when it settles (its answer named such a model, or its prompt ran past what the requested model's rates cover); from then on the session's next calls are refused too, with `attention.session_limit: unknown_price_tokens` (`attention` shows a reached cost or token limit, or an earlier budget account refusal, first). `cost.complete: false` means a turn is still open or ended without reporting, so the true total is unknown; do not read it as zero. `budget_exceeded: true` means either limit is reached: no new turn is dispatched, but input is still accepted and queued. `opening_turn` is the conversation turn (a Slack mention or DM) that opened the session: its calls' cost, apart from `cost` and the session's limits, as `GET /v1/usage/outcomes` adds it to the session's outcomes; `complete` is false while one of those calls is not settled. It is null for a session no turn opened (one started from the web or the API, or opened before turns recorded the sessions they opened). It changes nothing. A session's cost is told to whoever started it, its agent's admins and managing team, the agent's own keys, and workspace admins. Anyone else the session is open to reads it without a cost, and is refused here with 403 FORBIDDEN and `details.reason_code: role`.",
    scope: "read",
    success: {
      status: 200,
      schema: "SessionUsageResponse",
      description: "The session's usage as of `refreshed_at`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        period: "session_lifetime",
        refreshed_at: "2026-10-11T08:15:43Z",
        cost: {
          amount_usd: "0.4231",
          kind: "estimated",
          source: "provider_usage",
          completeness_scope: "turn_reports",
          complete: false,
          reported_turn_count: 2,
          unreported_turn_count: 0,
          open_turn_count: 1,
          estimated_call_count: 0,
        },
        cost_limit_usd: "20",
        token_count: 182450,
        token_limit: null,
        unknown_price: {
          call_count: 0,
          token_count: 0,
        },
        budget_exceeded: false,
        queued_input_count: 1,
        opening_turn: { cost_usd: "0.0124", complete: true },
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/outputs",
    operationId: "listSessionOutputs",
    tag: "Sessions",
    summary: "Files the session left under out/ at its latest checkpoint",
    description:
      "Lists the files under the workspace's `out/` directory as the session's latest committed checkpoint recorded them: `path` (relative to the workspace, starting with `out/`), `bytes` and `sha256`. A file over the output limits is listed with `omitted: too_large` and `sha256: null`; its bytes were not kept, so it cannot be downloaded. A file written after the latest checkpoint is not listed until the next one commits. A session with no committed checkpoint answers an empty list with `checkpoint_revision: null`. Download a listed file with `GET /v1/sessions/{id}/outputs/{path}`. Reading changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: "ListSessionOutputsResponse",
      description: "The outputs of the session's latest committed checkpoint.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        checkpoint_revision: 2,
        items: [
          {
            path: "out/report.md",
            bytes: 2048,
            sha256:
              "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            omitted: null,
          },
          {
            path: "out/recording.mp4",
            bytes: 734003200,
            sha256: null,
            omitted: "too_large",
          },
        ],
      },
    },
    errors: [401, 404, 409, 503],
    errorCodes: { 409: ["CHECKPOINT_UNAVAILABLE"] },
    errorNotes: {
      CHECKPOINT_UNAVAILABLE:
        "The latest checkpoint's manifest is missing, damaged or unreadable; `message` names it.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/outputs/{path}",
    operationId: "downloadSessionOutput",
    tag: "Sessions",
    summary: "Download one file the session left under out/",
    description:
      "Streams one file that `GET /v1/sessions/{id}/outputs` lists, as `application/octet-stream` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. `{path}` is the listed `path` exactly, percent-encoded as one path segment (`out/report.md` is `out%2Freport.md`). The bytes are the ones the checkpoint verified; if the store no longer holds them the transfer ends early with an error rather than completing with other bytes, so check the length (or `sha256`) of what arrived. A path the list does not name, a file listed with `omitted`, or a session with no committed checkpoint answers 404.",
    scope: "read",
    success: {
      status: 200,
      download: true,
      description: "The file's bytes.",
    },
    errors: [401, 404, 409, 503],
    errorCodes: { 409: ["CHECKPOINT_UNAVAILABLE"] },
    errorNotes: {
      NOT_FOUND:
        "Also when the path is not listed, is listed as `omitted`, or the session has no committed checkpoint.",
      CHECKPOINT_UNAVAILABLE:
        "The latest checkpoint's manifest or this file's stored object is missing, damaged or unreadable; `message` names it.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/checkpoints",
    operationId: "listSessionCheckpoints",
    tag: "Sessions",
    summary: "The session's checkpoints and what each changed",
    description:
      "Lists the session's committed checkpoints newest first, `limit` per page (default 20, at most 50); pass `next_cursor` back as `cursor` for the next page. Each names the revision it was built on (`parent_revision`, null for the first of a history: the session's first, or the first after start_fresh), the turn and attempt that committed it (null on checkpoints from before attempts were recorded), and whether it is the session's `current` one, `retired` by a start_fresh, or `collected` (its stored objects removed; it can no longer be restored). `changes` is what the checkpoint's workspace changed against its parent, or against the commit the branch shares with its upstream for the first of a history, as git counted it when the control plane verified the checkpoint: `files_changed`, `additions` and `deletions` count every file, `files` names up to 200 of them and `more_files` says how many it leaves out. A binary file has null counts. A file git does not track counts as added with null counts (`untracked: true`) and adds nothing to the line totals. A rename is one file with `previous_path`. Paths longer than 512 characters are cut. `changes` is null when nothing was counted: a session without a repository, a count that failed or ran out of time, a base that could not be read, or a checkpoint from before counting began. Reading changes nothing.",
    scope: "read",
    auth: "session",
    query: "ListSessionCheckpointsQuery",
    success: {
      status: 200,
      schema: "ListSessionCheckpointsResponse",
      description: "One page of the session's checkpoints.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        current_revision: 3,
        items: [
          {
            revision: 3,
            parent_revision: 2,
            turn_id: "4",
            attempt_id: "att_01",
            committed_at: "2026-10-11T08:20:00Z",
            model: "claude-sonnet-5-6",
            current: true,
            retired: false,
            collected: false,
            changes: {
              files_changed: 3,
              additions: 42,
              deletions: 7,
              files: [
                {
                  path: "src/api.ts",
                  previous_path: null,
                  additions: 40,
                  deletions: 7,
                  binary: false,
                  untracked: false,
                },
                {
                  path: "docs/logo.png",
                  previous_path: null,
                  additions: null,
                  deletions: null,
                  binary: true,
                  untracked: false,
                },
                {
                  path: "src/routes.ts",
                  previous_path: "src/router.ts",
                  additions: 2,
                  deletions: 0,
                  binary: false,
                  untracked: false,
                },
              ],
              more_files: 0,
            },
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/handoffs",
    operationId: "listSessionHandoffs",
    tag: "Sessions",
    summary: "The work agents handed each other in the session",
    description:
      "Lists what the session's agent handed to other agents (`given`, oldest first) and the work another agent handed the session (`received`, null when none did). Each handoff names both agents, where it stands (`state`: `opening` before its session starts, `working`, `asking` while the agent waits for the giver's answer, `held` while both wait for a person to write, `ended`, with why in `end_reason`), and what the two wrote to each other in order: the giver writes `request` and `answer`, the other agent `question`, `decline` and `result`. `giver.turn_id` is the turn the work was handed on in; it, `giver.session_id` and `giver.session_title` are null when a conversation handed it on, and the title alone also when the session has none or its source was deleted. `receiver.session` is the session that does the work, null before it starts, and `cost_usd` is null for a caller who is not told that session's cost. What was written goes with that session: for a caller who may not see it now, `readable` is false, `title`, `messages` and `receiver.session` are null, and only `message_count` tells how much was said. An agent the caller is not told of has `agent_id` and `name` null and `agent_hidden` true. A `text` is null once what it was written from is deleted, and so is the title. Whoever may read the session may read this and is refused alike. It changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListSessionHandoffsResponse",
      description: "The session's handoffs as they stand now.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        received: null,
        given: [
          {
            id: "5d1c8e2a-7f40-4b9d-8e63-0a2b4c6d8e1f",
            state: "ended",
            end_reason: "done",
            readable: true,
            title: "Release notes for 3.21",
            giver: {
              agent_id: EXAMPLE_AGENT_ID,
              name: "Release helper",
              session_id: EXAMPLE_SESSION_ID,
              session_title: "Prepare 3.21",
              turn_id: "1",
            },
            receiver: {
              agent_id: "2b7e9c14-3a5d-4f80-9c21-6d8e0f1a2b3c",
              name: "Docs keeper",
              session: {
                id: "9e3a5c71-0b2d-4f68-8a94-1c3e5d7f9b20",
                status: "idle",
                cost_usd: "0.580000",
              },
            },
            created_at: "2026-10-11T08:00:09Z",
            ended_at: "2026-10-11T08:14:30Z",
            message_count: 2,
            messages: [
              {
                id: "71f0a3c5-8d2e-4b6a-9c17-5e4d3f2a1b09",
                kind: "request",
                text: "Draft the release notes for 3.21. Customer-visible changes only.",
                created_at: "2026-10-11T08:00:09Z",
              },
              {
                id: "82a1b4d6-9e3f-4c7b-8d28-6f5e4a3b2c10",
                kind: "result",
                text: "The draft is written: 9 changes customers will see.",
                created_at: "2026-10-11T08:14:30Z",
              },
            ],
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/messages",
    operationId: "appendSessionMessage",
    tag: "Messages & turns",
    summary: "Enqueue the next input after the current turn",
    description:
      "Queues `message` as the session's next turn in the same engine conversation, after every turn already queued. An `active` session takes input, and so does one the platform paused to wait for a person's answer (`pausing` or `paused` with `pause_reason` `awaiting_input`): its turn stays queued while the session is paused and runs once the answer carries the work on, after the turn that carries the answer, so its `turn_id` may skip a number. Once every request the session is paused on expired unanswered, a person's input wakes it instead: the parked turn goes on first with them declined, then this input, and the response says `resumed: true`; input from a bot or a key waits for an answer or a resume. A session the platform paused for heavy token use (`pause_reason` `heavy_token_use`) takes input too: a person's input wakes it (`resumed: true`) unless its spend is past the session's cost or token limit, which the response says with `held_by: session_limit`; input from a bot or a key waits for a resume. The other admission states, a pause a person asked for included, answer the 409 codes below. The 202 means the input is stored under a new sequential `turn_id`, not that it ran: follow the turn with `GET /v1/sessions/{id}/turns/{turn_id}` or on the event stream. A session over its budget still queues input but runs no new turn (`attention.code: BUDGET_EXCEEDED`). The receipt settles with the turn: `succeeded` when it completes, parks to wait for a person's answers (`interrupted` with reason `input_wait_parked`; the turn that carries on is a turn of its own), gives its slot up (`interrupted` with reason `slot_yielded`; the turn that carries on is a turn of its own), goes on in a new turn after a long run (`interrupted` with reason `ran_long`; the turn that carries on is a turn of its own) or goes on in another worker because its own was told to stop (`interrupted` with reason `worker_drained`; the turn that carries on is a turn of its own. When the third turn in a row carried on this way is stopped again with no tool finished, no turn carries it on: the session waits for a person, its stream says `turn_drain_held`, and the receipt stays `succeeded`), `failed` when it fails, is otherwise interrupted, or is cancelled, `unknown` when its outcome is unknown. `succeeded` says the input was taken, not that the work is done: read the end from the session's state or its events (a stop that waits for a person is the `turn_drain_held` event). A caller who sees the session but may not use its private agent (`GET /v1/agents/{id}/usage`) is refused with 403 `FORBIDDEN`, `reason_code` `agent_private`, and no one to ask; a retry of an input taken before they lost the agent still gets its stored answer. A sender whose caller limits (`GET /v1/agents/{id}/caller-limits`) leave out something the session loads, after the limit the session was created under took its part away, is refused with 403 `FORBIDDEN`, `reason_code` `caller_limited` and `details.dimension` (`tool`, `mcp_server`, `repository` or `credential`); a rule change counts from the next input.",
    scope: "write",
    body: "PostSessionMessageRequest",
    requestExample: { message: "Now add the endpoint to the README." },
    success: {
      status: 202,
      schema: "PostSessionMessageResponse",
      description: "The input is stored as a queued turn.",
      example: {
        turn_id: "4",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: [
        "IDEMPOTENCY_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
        "AGENT_NOT_RUNNABLE",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `agent_budget_zero`: the agent's monthly budget is 0. Nothing is queued; send the message again once a workspace admin sets a budget.",
      UNSUPPORTED_CAPABILITY:
        "A failed session that has no runtime spec pinned on its own model, which it needs to run again once specs are authoritative; nothing is queued.",
      CHECKPOINT_UNAVAILABLE:
        "A pending checkpoint problem holds new work, so a new turn could not be checkpointed; `message` names it.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/turns",
    operationId: "listSessionTurns",
    tag: "Messages & turns",
    summary: "Queued and finished turns",
    description:
      "Lists the session's turns oldest first, in `turn_id` order: queued, running and finished, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. Items are summaries; read one turn for its result, usage and attempts. It changes nothing.",
    scope: "read",
    query: "ListTurnsQuery",
    success: {
      status: 200,
      schema: "ListTurnsResponse",
      description: "One page of turn summaries.",
      example: {
        items: [
          EXAMPLE_TURN_SUMMARY,
          {
            ...EXAMPLE_TURN_SUMMARY,
            turn_id: "2",
            status: "running",
            message: "Now add the endpoint to the README.",
            checkpoint_revision: null,
            created_at: "2026-10-11T08:14:00Z",
            started_at: "2026-10-11T08:14:02Z",
            ended_at: null,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/turns/{turn_id}",
    operationId: "getSessionTurn",
    tag: "Messages & turns",
    summary: "Committed result of one turn",
    description:
      "Reads one turn: its status, terminal reason, the engine's committed `result` and `usage`, and the worker attempts that ran it. This is the durable answer to whether a turn finished: `completed`, `failed`, `interrupted`, `cancelled` and `outcome_unknown` are terminal. `completed` means the engine ended the turn normally, not that the requested work is done. `result` and `usage` are null until the turn ends, and their shape is the runtime's. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: "TurnDetail",
      description: "The turn as it stands now.",
      example: {
        ...EXAMPLE_TURN_SUMMARY,
        result: {
          type: "result",
          subtype: "success",
          result: "Added GET /health and a test for it.",
        },
        usage: { input_tokens: 48210, output_tokens: 3120 },
        attempts: [
          {
            attempt_id: "att_01",
            state: "exited",
            lease_epoch: 1,
            execution_generation: 1,
            started_at: "2026-10-11T08:00:05Z",
            ended_at: "2026-10-11T08:03:12Z",
          },
        ],
      },
    },
    errors: [401, 404, 503],
    errorNotes: {
      NOT_FOUND: "Also when `turn_id` names no turn of the session.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/turns/{turn_id}/tool-calls",
    operationId: "listSessionTurnToolCalls",
    tag: "Messages & turns",
    summary: "The tool calls of one turn, one line each",
    description:
      "Lists the tool calls the turn's events record, oldest first, subagents' calls included, each once. Read from the events whenever asked; nothing is stored for it. `kind` is what the call did (`read`, `edit`, `run`, `search`, `web`), as the codec of the session's runtime tells it from the tool's name and input; a tool it does not know, an input it cannot read, or a session whose runtime no installed codec reads is `other` with a null `target`. `name` is the engine's own tool name. `target` is the one thing the call is about, cut at 200 characters: a file path, a search pattern or query, a URL without its login, query or fragment (also when it has no scheme), and for `run` only the command's name (its first word that is not a `NAME=value` setting; null when that word still holds an `=`), never the rest of the command line, which may carry a key. A turn whose Slack message was deleted keeps `kind` and `name` with a null `target`. `is_error` and `duration_ms` are null until the call's result arrives, and `is_error` stays null when the engine said neither; `duration_ms` runs from `started_at`, when the call was published, to its result. Whoever may read the turn (`GET /v1/sessions/{id}/turns/{turn_id}`) may read them and is refused alike. It changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListTurnToolCallsResponse",
      description: "The turn's tool calls as its events stand now.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        turn_id: "1",
        items: [
          {
            kind: "read",
            name: "Read",
            target: "src/server.ts",
            is_error: false,
            started_at: "2026-10-11T08:00:07Z",
            duration_ms: 42,
          },
          {
            kind: "run",
            name: "Bash",
            target: "bun",
            is_error: true,
            started_at: "2026-10-11T08:00:09Z",
            duration_ms: 5310,
          },
          {
            kind: "other",
            name: "TodoWrite",
            target: null,
            is_error: null,
            started_at: "2026-10-11T08:00:15Z",
            duration_ms: null,
          },
        ],
      },
    },
    errors: [401, 404, 503],
    errorNotes: {
      NOT_FOUND: "Also when `turn_id` names no turn of the session.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/turns/{turn_id}/continue",
    operationId: "continueSessionTurn",
    tag: "Messages & turns",
    summary: "Go on from a turn its worker's lost lease cut off",
    description:
      "Queues a new turn with the input of turn `turn_id`, which ended `failed` with `terminal_reason` `worker_ownership_lost`, `worker_gone`, `storage_unavailable`, `conversation_hidden` or `emergency_stopped` (refused with 403 while its channel is stopped); the next worker takes it from the session's last checkpoint. The caller is judged as for `POST /v1/sessions/{id}/messages`: the person who asked or anyone who may write to the session, and on a private channel's session only a current member. One lost turn is continued once, whoever asks and from wherever, the Slack notice's Continue button included: a second request answers the first request's turn and receipt, whatever its `Idempotency-Key`, unless that turn was cancelled before it ran (by an emergency stop, say), when the lost turn may be continued again. Once any later turn follows the lost one (a message sent since, or one that waited behind it), one cancelled before it ran aside, the request is refused with 409 `CONTROL_SUPERSEDED` and nothing is queued. A `worker_ownership_lost` or `worker_gone` turn that left no trace of reaching outside (no call let out to an allowed address, no accepted MCP tool call) is run again by the platform itself, up to 3 runs of its input in all, while whoever asked for it may still use the agent: that run is this continuation, so a request answers with its turn. Any other lost turn is not run again by itself. What it did after the last checkpoint is not undone, so check it.",
    scope: "write",
    success: {
      status: 202,
      schema: "PostSessionMessageResponse",
      description: "The lost turn's input is stored as a queued turn.",
      example: {
        turn_id: "4",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: [
        "CONTROL_SUPERSEDED",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
    errorNotes: {
      REQUEST_STALE:
        "`details.reason_code` says why the turn's input is not run again: `source_edited`, its Slack message was edited since; `writer_unnamed`, asked for on the console, of a turn with no `created_by`. Nothing is queued: send what is needed as a new message.",
      NOT_FOUND:
        "Also when `turn_id` names no turn of the session that its worker's lost lease ended.",
      CONTROL_SUPERSEDED:
        "A later turn of the session already follows the lost one; nothing is queued.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/events",
    operationId: "streamSessionEvents",
    tag: "Events",
    summary: "Durable event replay and live stream (SSE)",
    description:
      "Streams the session's events as Server-Sent Events: first the stored events after `Last-Event-ID` (all of them without it), then new ones as they are written. Each frame's `id` is its cursor, `event` its kind (`system`, `assistant`, `tool_use`, `tool_result`, `question`, `result`, `status`, `error`), and `data` a versioned envelope naming the session, turn and attempt. Frames arrive in `id` order, the order to rely on; a new event's `occurred_at` is no earlier than the one before it. An event an attempt publishes while it has no turn open is put on the turn that attempt ended last, with `after_turn: true` in its data; when that attempt has ended no turn, it belongs to no turn (`turn_id` null). `question` events announce pending requests; `status` events report the session's status and, after a pause, resume, terminate or recovery decision, its `admission_state`. `system` events with a platform `subtype` are the control plane's own: `session_closed` when a close commits, and `input_wait` with `stage` (`parked` when a turn parks on its unanswered requests, `expired` when a parked turn's requests expire and count as declined, `held` when they expire while the session stays paused on them, still taking an answer, `ended` when they expire on a turn that had no checkpoint to park on and the turn ends there, `lost` when the worker holding them went away unanswered) and the `request_ids` it covers, and `approval_checkpoint_failed` once for a pending request registered without the checkpoint the worker tried to take for it, with its `request_id` and `reason` (`capture_failed`, `capture_timed_out`, or `verification_failed` when the control plane could not verify the one taken): unless a later approval-wait checkpoint of the turn covers the request, a crash before it is answered leaves the turn `outcome_unknown`. The event records the registration and stays after later checkpoints clear `durability.checkpoint_pending_reason`. The stream does not end with a turn or the session: it stays open until the client disconnects, the credential is revoked, the session's share stops covering the caller (the reconnect then answers 404), the stream is put to rest, or the server starts shutting down. Reading changes nothing.\n\nReconnect after backoff with the last complete event id in `Last-Event-ID`; replay resumes strictly after that event. The stream sends a comment keepalive every 15 seconds, and a `: connected` comment as soon as it opens with nothing to replay.\n\nNo stream is refused for how many are open. A person keeps eight streams awake, whether through the console or through keys they made (an agent's key counts on its own): opening a ninth puts to rest the one that sent its last event longest ago, which gets a `: rested` comment and ends. Reconnect a rested stream with `Last-Event-ID` when it is wanted again (the console does so when its tab is seen again), not at once: that would put another of the same person's streams to rest. `410 CURSOR_EXPIRED` means the cursor fell outside retained history and the client must resynchronize from resource state; alpha does not trim events, so this response is reserved. A `result` event is engine output, not durable completion: confirm the turn with `GET /v1/sessions/{id}/turns/{turn_id}` and treat only `completed`, `failed`, `interrupted`, `cancelled`, or `outcome_unknown` as terminal.",
    scope: "read",
    lastEventId: true,
    success: {
      status: 200,
      schema: "SseEvent",
      sse: true,
      description:
        "`text/event-stream`: one frame per event, each an `id:`, an `event:` and a `data:` line, with the envelope as JSON on the `data:` line.",
      example: {
        id: "ev_2s",
        event: "status",
        data: {
          schema_version: 1,
          session_id: EXAMPLE_SESSION_ID,
          turn_id: "2",
          attempt_id: "att_01",
          occurred_at: "2026-10-11T08:14:02Z",
          data: { phase: "running" },
        },
      },
    },
    // 410 CURSOR_EXPIRED is declared for clients but never produced in alpha:
    // events are not trimmed.
    errors: [400, 401, 404, 410, 503],
  },
  {
    method: "get",
    path: "/v1/console/stream",
    operationId: "streamConsoleEvents",
    tag: "Events",
    summary: "What changed in the sessions you see (SSE)",
    description:
      "Streams, as Server-Sent Events, how the sessions of your workspace that you see stand right after they change, so a screen can show it before its next read. A `sessions` frame lists each changed session with its status and the ids of the requests a person can still answer in it; a session you do not see (as GET /v1/sessions decides it at that moment) is never in it. The first change after a quiet spell is sent at once; the changes that follow within the next second are sent together when it ends. A `resync` frame means some changes may have gone untold: read what the screen shows again. Frames can be lost, so they only hurry a screen along: keep reading on a clock of your own. The stream sends a `: connected` comment as soon as it opens and a comment keepalive every 15 seconds, and stays open until the client disconnects, the credential is revoked, or the server starts shutting down; then reconnect after backoff. No stream is refused for how many are open, and these streams are counted apart from the session event streams. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ConsoleEvent",
      sse: true,
      description:
        "`text/event-stream`: one frame per change, an `event:` and a `data:` line, with the frame's `data` as JSON.",
      example: {
        event: "sessions",
        data: {
          items: [
            {
              session_id: EXAMPLE_SESSION_ID,
              status: "needs_input",
              open_request_ids: ["req_7f3a"],
            },
          ],
        },
      },
    },
    errors: [401],
  },
  {
    method: "get",
    path: "/v1/pending-requests",
    operationId: "listAnswerablePendingRequests",
    tag: "Pending requests",
    summary: "Open requests you may answer",
    description:
      "Lists the open permission and question requests of your workspace that you may answer, oldest first, each with its session's id and title. Who may answer depends on where the session was asked: in a public channel, the console or the API, the person who asked for the turn (for a key's turn, the person who made the key), the agent's admins and the workspace's admins; in a private channel, those of them who are members of the channel now; in a direct message, only the person who asked. The session need not be shared with you: the list shows its title and the request, nothing else of it. Answer with `POST /v1/sessions/{id}/answers`. `stopped_waits` lists waits you asked for that will not go on by themselves, longest stopped first and at most 100. Its `reason` says why: `same_failure` (woken turns failed the same way three times), `budget` (the agent's monthly budget ran short), `expired` (the end date passed), `asker_gone` (you may no longer use the agent or the session) or `needs_person` (what it waited for happened, and it goes on once you write in the session). For `same_failure`, `held_cause` is there when the turns were refused the model: `budget` (the agent's monthly budget), `session_limit`, `unknown_price`, `limits` (more than one of them) or `mixed` (some were refused and some failed). Only waits of sessions with no Slack thread are listed, because a thread is told there. A wait leaves the list once you mark it with POST /v1/waits/{wait_id}/seen, once it goes on or is turned off, or once the session waits on the same pull request again after it ended. `session_endings` lists the sessions cut off while they were doing work you had asked for (`asked_as` `requester`), or that an agent you administer was doing on its own or for a person who is no longer a member (`agent_admin`), or was doing so for an agent with no admin when you administer the workspace (`workspace_admin`), whose result nobody could confirm. `cause` says what cut it off: `closed` (a person ended the session; GET /v1/sessions/{id} names the work in `unconfirmed_work`), `wait_expired` (a request its turn waited on expired with no answer; the session is still open), `cut_off` (its turn was cut off midway; the session is still open, and goes on from its last save once you write in it) or `saves_failing` (nothing was cut off yet: the open session cannot be saved, and its unsaved work is given up if that goes on; `work_kinds` is empty). Only those Slack could not tell you of are listed, and one told to you as an admin only while you still are that admin. `ended_at` is when the session was first asked to end or the turn ended, and `session` is null for one you cannot see now: as an admin you then get the kinds of the work in `work_kinds`, which is empty otherwise, and `session_id` is null. `agent_name` is null for an agent you are not told of by name. One leaves the list once you mark it with POST /v1/session-endings/{id}/seen. Both fields are absent from a server older than them. The call changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAnswerablePendingRequestsResponse",
      description: "The requests you may answer now; empty when none.",
      example: {
        items: [
          {
            session_id: "019a0000-0000-7000-8000-00000000e0a1",
            session_title: "Release notes for 2.4",
            agent_name: "release-notes",
            request: {
              request_id: "req_7f3a",
              turn_id: "2",
              attempt_id: "att_01",
              created_at: "2026-10-11T08:14:30Z",
              expires_at: "2026-10-12T08:14:30Z",
              state: "waiting",
              park_at: "2026-10-11T08:44:30Z",
              group: "2",
              answerable: true,
              kind: "permission",
              tool: "Bash",
              input: { command: "npm test", description: "Run the tests" },
            },
          },
        ],
        more: false,
      },
    },
    errors: [401, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/pending-requests",
    operationId: "listPendingRequests",
    tag: "Pending requests",
    summary: "Open permission and question requests",
    description:
      "Lists the permission and question requests the session waits on that a client can still answer, oldest first: open, unexpired, and either raised by the worker attempt that holds the running turn (`state: waiting`) or parked (`state: parked`). A request nobody answers by `park_at` has its turn parked: the platform stops the turn with its checkpoint and pauses the session, and the request stays answerable until `expires_at` whatever happened to the worker that asked. Requests of one `group` resume their turn together. A `permission` item names the `tool` and its `input`; a `question` item carries the questions and their option ids. Answer before `expires_at` with `POST /v1/sessions/{id}/answers`. New requests also arrive as `question` events on the event stream. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: "ListPendingRequestsResponse",
      description: "Every request that can be answered now; empty when none.",
      example: {
        items: [
          {
            request_id: "req_7f3a",
            turn_id: "2",
            attempt_id: "att_01",
            created_at: "2026-10-11T08:14:30Z",
            expires_at: "2026-10-12T08:14:30Z",
            state: "waiting",
            park_at: "2026-10-11T08:44:30Z",
            group: "2",
            kind: "permission",
            tool: "Bash",
            input: { command: "npm test", description: "Run the tests" },
          },
        ],
        answerable: true,
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/answers",
    operationId: "answerPendingRequest",
    tag: "Pending requests",
    summary: "Answer a pending permission or question request",
    description:
      "Answers one pending request by `request_id`: a permission with `action` `allow` or `deny` (a denial may carry a `reason`, which the model is given; an `allow` takes none), a question with one answer per question, by option ids or free text where the question allows it. The answer is stored and the request closes at once: the pending list drops it and a `status` event ends the wait. The worker then hands the answer to the engine, and the receipt settles when it reports: `succeeded` once delivered, `failed` if the request expired (`REQUEST_EXPIRED`) or was cancelled (`REQUEST_STALE`, with why in its message: an interrupt, a park, a shutdown, the worker refusing the answer, or the engine having closed the request already) first, `unknown` if the execution ended before it reported or the engine no longer knew the request, so it may or may not have acted on the answer.\n\nA parked request (`state: parked`) is answered the same way, whichever worker asked. The answer is kept until every request of its `group` is answered or expired; the one that closes the group resumes the session (`resumed: true`), and the receipt settles once the turn that resumes it has the answer. `waiting_for` counts the group's requests still open. A parked request that expired unanswered while its session stays paused on it (`expired: true` in the list) still takes an answer, which carries the turn on with the session's other expired requests declined; once the session is resumed, written to or paused by a person instead, it answers `REQUEST_EXPIRED`. A session paused by a person rather than by its park keeps the answer and stays paused. A request an emergency stop of its agent cancelled takes no answer, the agent turned on again or not: 409 `REQUEST_EXPIRED` with `reason_code: agent_emergency_stopped`, and nothing changes; one an emergency stop of its workspace cancelled answers the same with `reason_code: workspace_emergency_stopped`, and one a change of its agent's managing team cancelled with `reason_code: managing_team_changed`.\n\nSeeing a session is not answering for it. Who answers depends on where the request's turn was asked: in a public channel, the console or the API, the person who asked for the turn (for a key's turn, the person who made the key), its agent's admins and the workspace's admins; in a private channel, those of them who are members of the channel now; in a direct message, only the person who asked. An agent's admin answers even where the session is not shared with them. Only a signed-in person answers: an API key gets 403 (`reason_code: web_session_required`) before the body is read, and the request stays open for a person who may answer it. Anyone else the session is visible to gets 403 (`reason_code: role`) and the request stays open; anyone it is not visible to, 404.",
    scope: "approve",
    auth: "session",
    body: "PostSessionAnswerRequest",
    requestExample: {
      request_id: "req_7f3a",
      kind: "permission",
      action: "allow",
    },
    success: {
      status: 202,
      schema: "PostSessionAnswerResponse",
      description:
        "The answer is stored; the receipt tracks its delivery, and `approval` records who answered and the decision that let them.",
      example: {
        ...ACCEPTED_RECEIPT,
        approval: {
          answered_by: {
            principal: { kind: "user", id: EXAMPLE_USER_ID },
            actor_user_id: EXAMPLE_USER_ID,
            agent_id: null,
          },
          surface: "web",
          decision_id: "5b9e2d7a-1c4f-4a83-b6e0-8d3f7a2c1e94",
        },
      },
    },
    errors: [...CONFLICTS, 413, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REQUEST_EXPIRED",
        "REQUEST_STALE",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "With `reason_code: code_channel_only` where the work went from a private channel to a Slack code channel: it is answered by those who are in both now, and the caller is not known to be in the code channel. Work from a public channel asks this of guests and people from another organization alone.",
      SOURCE_DELETED:
        "A Slack message among the sources of one of the session's turns was deleted and its last turn has ended: the answer is not kept. While the turn still runs, its own question takes the answer.",
      RECOVERY_REQUIRED:
        "A parked request whose session has a turn with an unknown outcome: the answer is not kept, since the turn could not resume.",
      CHECKPOINT_UNAVAILABLE:
        "A parked request whose session has no checkpoint to resume from: the answer is not kept.",
      BACKEND_UNAVAILABLE:
        "Also for a parked request while the session's workspace is being reclaimed: the answer is not kept, and the same request goes through once the reclaim settles; `Retry-After` is 10.",
      BAD_REQUEST:
        "Also when the answer does not fit the pending request (its kind, question or option ids); `message` says how.",
      NOT_FOUND: "Also when `request_id` names no request of the session.",
      REQUEST_STALE:
        "The attempt that asked is no longer the session's live attempt: it ended, lost its lease, or the turn moved on. A parked request can be answered whatever happened to the attempt that asked.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/pushes",
    operationId: "listSessionPushes",
    tag: "Pushes & pull requests",
    summary: "List what the session pushed",
    description:
      "Every branch and tag the session's own `git push` sent to GitHub, newest first, at most 200. A row is written before the send. `state` is `sent` until the end is known, and stays so when nobody learned it: the ref on GitHub says it then. It becomes `pushed`, or `refused` with GitHub's reason in `reason`. A push refused before it was sent has no row; its `push` receipt says why.\n\nA push an earlier version had taken to send later is here too, under the id it had, with `turn_id` null. An update ends the ones still waiting: `refused` with `reason` `server_updated` was not sent; `pushed` with `pull_request_not_opened` is on GitHub without its pull request; `pushed` with `pull_request_unknown` is on GitHub, and nobody learned whether its pull request is open.",
    scope: "read",
    success: {
      status: 200,
      schema: "ListSessionPushesResponse",
      description: "The session's pushes.",
      example: { items: [EXAMPLE_SESSION_PUSH] },
    },
    errors: [401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/pull-requests",
    operationId: "listPullRequests",
    tag: "Pushes & pull requests",
    summary: "List the session's pull requests",
    description:
      "The pull requests the session opened or took over, newest first, as they were recorded. `GET /v1/sessions/{id}/outcomes` says which are merged or closed.",
    scope: "read",
    success: {
      status: 200,
      schema: "ListPullRequestsResponse",
      description: "The session's pull requests.",
      example: { items: [EXAMPLE_PULL_REQUEST] },
    },
    errors: [401, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/pull-requests",
    operationId: "openPullRequest",
    tag: "Pushes & pull requests",
    summary: "Open a pull request from a branch the session pushed",
    description:
      "Opens a pull request on the repository's forge (GitHub or GHES) from the branch `head` into `base`, or into the catalog entry's `branch` when the call names none. `repository_id` (default: the session's own) names the repository. Only a branch this session pushed, and that still holds the commit it pushed, opens one: a branch it never pushed is refused with `PUSH_NOT_PUSHED`, and one that holds another commit now with `REVISION_CONFLICT` and `refusal: head_moved`. A `base` the repository does not have is refused with `NOT_FOUND` and `refusal: base_not_found`; the pull request is not opened into another branch in its place. The platform calls GitHub with its own credential: an installation token of the catalog's GitHub App, scoped to this repository with `contents: read` and `pull_requests: write`.\n\nThe content is the structured fields `summary`, `changes`, `rationale`, `testing`, `notes` and `related`, or the legacy `body` text, never both. The platform lays the fields out on the repository's pull request template when its default branch has one (`.github/`, the repository root or `docs/`, a `pull_request_template.md` or the one file of a `PULL_REQUEST_TEMPLATE/` directory; read at the default branch's commit as it is when the request is handled, never from the pull request's own branch), under the template's headings or at its `<!-- werft:slot summary -->` lines, keeping the template's own text, comments and checkboxes; otherwise on its default template, a heading per field that has content, in English. A template that is over 16 KiB, not a plain UTF-8 file, ambiguous (several in a directory), unreadable, or written with HTML, tables, reference definitions or comments that share a row with text is passed over for the default template, and the pull request still opens; `body_source.kind` is `repository` with the template's `path`, or `platform` with `skipped` saying why, and the receipt's `template` records the commit, path and blob read. The template's own mentions, closing keywords and references are broken like the fields', a secret-shaped value is replaced like theirs, and it cannot pass for the platform's tail. On either layout, `related` items become `Closes #N` (an issue of the pull request's own repository, when `closes` is true) or `Refs owner/repo#N`, written by the platform from the catalog, and an item whose `repository_id` the session's catalog does not have is left out (`body_source.related_dropped` counts them). A legacy `body` is used as written. `body_source` says which one the platform wrote, and is null when the pull request was already open and its body was left alone.\n\n`title` (default `Agent session <session-id>`) and the text are cleaned before GitHub sees them: `@` mentions, cross-repository references (`owner/repo#N`), closing keywords (`Closes #N` and the like) and HTML comments are broken with a zero-width space, a secret-shaped value (a private key block whole) is replaced by `[REDACTED]`, an engine's own signature line (Claude Code's `Generated with` link) is removed, and the body is cut to GitHub's limit, the last fields first. The body ends with a line naming the session and the commit. This call never approves, merges or asks for reviews. A session's agent merges its own pull request with the built-in `github` MCP server's `merge_pull_request`, only while the workspace allows it.\n\nSafe to retry: a branch has at most one open pull request. When GitHub already has an open one for the branch, on the pushed commit, it is answered with `created: false` (200). An open one into another branch than the `base` of the call is left as it is: `REVISION_CONFLICT` with `refusal: base_differs` and its `number`, `url` and `base`. Every attempt, refused ones included, leaves an `open_pull_request` receipt; `receipt_id` names this one, and a refusal's `error.details.receipt_id` names it.\n\nA verified credential that holds `sessions:approve` opens one. One that may only submit to the session (an agent's key without `sessions:approve`, or the key that started the session) opens one too, since the branch was already pushed. The token is issued through the agent's GitHub settings: with GitHub off for the agent, or the repository outside its agent settings, the call is refused with `GITHUB_REFUSED`. Worker credentials are not accepted on `/v1` (401).",
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: "OpenPullRequestRequest",
    requestExample: {
      head: EXAMPLE_PULL_REQUEST.head,
      title: "Add retry to the sync job",
    },
    success: {
      status: 201,
      schema: "OpenPullRequestResponse",
      description:
        "The pull request: 201 when this call opened it, 200 with `created: false` when it was already open.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        created: true,
        body_source: { kind: "platform" },
        receipt_id: EXAMPLE_PULL_REQUEST.receipt_id,
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "PUSH_NOT_PUSHED",
        "REVISION_CONFLICT",
        "CATALOG_MISMATCH",
        "GITHUB_REFUSED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, or the repository has no GitHub credential (a GitHub App).",
      REVISION_CONFLICT:
        "Here: the branch holds another commit than the one the session pushed (`refusal: head_moved`), or its pull request is open into another branch than `base` (`base_differs`).",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
  {
    method: "patch",
    path: "/v1/sessions/{id}/pull-requests/{number}",
    operationId: "updatePullRequest",
    tag: "Pushes & pull requests",
    summary: "Change, close or reopen a pull request of the session",
    description:
      'Changes the title or the body of a pull request the session opened or took over, and closes it without merging (`state: "closed"`) or opens it again (`"open"`). `repository_id` (default: the session\'s own) names the repository. Structured fields replace the whole body, a field left out is empty, and the text is cleaned and laid out as when a pull request is opened; the body keeps its last line naming the session and the commit. `changed` says whether this call closed or reopened it. A merged pull request is neither closed nor reopened: `PULL_REQUEST_MERGED`. One the session took over is not closed: `GITHUB_REFUSED` with `details.reason_code` `not_own_pull_request`.\n\nEvery attempt, refused ones included, leaves an `update_pull_request` receipt. The same credentials as opening the pull request are needed.',
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: "UpdatePullRequestRequest",
    requestExample: { title: "Add retry to the sync job" },
    success: {
      status: 200,
      schema: "UpdatePullRequestResponse",
      description: "The pull request as this call left it.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        body_source: null,
        state: "open",
        changed: false,
        receipt_id: "c9d0e1f2-a3b4-4c5d-8e6f-7a8b9c0d1e2f",
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "PULL_REQUEST_MISSING",
        "PULL_REQUEST_MERGED",
        "CATALOG_MISMATCH",
        "GITHUB_REFUSED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, or the repository has no GitHub credential.",
      PULL_REQUEST_MISSING:
        "Here: the session has no pull request of that number in the repository.",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/pull-requests/{number}/comments",
    operationId: "commentPullRequest",
    tag: "Pushes & pull requests",
    summary: "Comment on a pull request of the session",
    description:
      "Posts a comment on a pull request the session opened or took over. With a `marker` it edits the comment the session posted before with the same one, so a progress note is updated in place instead of piling up: such a comment carries a hidden line `<!-- werft:<session-id>:<marker> -->` that finds it again. `body` is cleaned the same way as a pull request body.\n\nEvery attempt, refused ones included, leaves a `comment_pull_request` receipt with the actor, the pull request, the comment id and `created`. The same credentials as opening the pull request are needed.",
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: "CommentPullRequestRequest",
    requestExample: {
      body: "Tests pass on the pushed commit.",
      marker: "status",
    },
    success: {
      status: 201,
      schema: "CommentPullRequestResponse",
      description:
        "The comment: 201 when this call posted it, 200 with `created: false` when it edited the marked one.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        comment: {
          id: 2401,
          url: "https://github.com/acme/sample-app/pull/42#issuecomment-2401",
          marker: "status",
          created: true,
        },
        receipt_id: "b8c9d0e1-f2a3-4b4c-9d5e-6f7a8b9c0d1e",
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["PULL_REQUEST_MISSING", "CATALOG_MISMATCH", "GITHUB_REFUSED"],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, the deployment does not authenticate callers, or the repository has no GitHub credential.",
      PULL_REQUEST_MISSING:
        "Here: the session has no pull request of that number in the repository.",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/github/workflow-dispatches",
    operationId: "dispatchWorkflow",
    tag: "GitHub work",
    summary: "Start a workflow the agent's settings allow",
    description:
      "Starts a GitHub Actions run of `workflow` (a file under `.github/workflows/`) on `ref` in the session's repository. The agent's settings must turn on `actions` under the workspace ceiling and list the pair in its allowlist: `ref` matches an entry's `ref` glob (`*` does not cross `/`), or is the catalog entry's `branch` when the entry has no `ref`. A ref under `agent/` is refused (`agent_ref_refused`) whatever the allowlist says, and so is a branch an agent has ever pushed to or, the default branch aside, merged into (`pushed_ref_refused`); a person can start that run on GitHub. With `actions` off for the agent the call is refused `actions_off` (403), never passed to a person to approve. A call the session's GitHub policy refuses never reaches GitHub and leaves a `dispatch_workflow` receipt with the `reason_code`; GitHub refusing the `actions: write` token is `app_permission_missing` (409).\n\n`inputs` go to GitHub as given and are never stored: the receipt keeps the workflow, the ref and the input names only. A run GitHub reports back is recorded with the session, so a later rerun can prove the platform started it; `run` is null when GitHub did not name it.",
    scope: "write",
    auth: "session",
    body: "DispatchWorkflowRequest",
    requestExample: {
      workflow: "deploy-preview.yml",
      ref: "main",
      inputs: { environment: "preview" },
    },
    success: {
      status: 201,
      schema: "DispatchWorkflowResponse",
      description: "Started; the receipt and the run GitHub named.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        run: {
          id: 9012345678,
          html_url:
            "https://github.com/acme/sample-app/actions/runs/9012345678",
        },
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED"],
    },
    errorNotes: {
      FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY,
      BACKEND_UNAVAILABLE:
        "Here: GitHub refused or failed the dispatch; the message never repeats the inputs.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/github/workflow-runs/{run_id}",
    operationId: "getWorkflowRun",
    tag: "GitHub work",
    summary: "Read a workflow run in the session's repository",
    description:
      "Reads one Actions run: its status, conclusion, workflow file and branch. Needs `workflows` (workflow files and CI results) on for the agent under the workspace ceiling; any run in the repository can be read, not only ones the platform started.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "GitHubWorkflowRun",
      description: "The run.",
      example: {
        id: 9012345678,
        status: "completed",
        conclusion: "failure",
        path: ".github/workflows/deploy-preview.yml",
        head_branch: "main",
        html_url: "https://github.com/acme/sample-app/actions/runs/9012345678",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED"],
    },
    errorNotes: {
      NOT_FOUND: "Also when GitHub has no such run in the repository.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/github/workflow-runs/{run_id}/rerun",
    operationId: "rerunWorkflow",
    tag: "GitHub work",
    summary: "Rerun a workflow run the platform started",
    description:
      "Reruns a run this platform dispatched, all jobs or only the failed ones (`failed_only`). A run the platform has no dispatch record of is refused (`run_ref_unprovable`), and so is one whose workflow and ref the settings' current allowlist no longer names (`workflow_not_allowed`) or whose branch an agent has pushed to or merged into since (`pushed_ref_refused`). Leaves a `rerun_workflow` receipt either way.",
    scope: "write",
    auth: "session",
    body: "RerunWorkflowRequest",
    requestExample: { failed_only: true },
    success: {
      status: 201,
      schema: "RerunWorkflowResponse",
      description: "Rerun requested; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED"],
    },
    errorNotes: { FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/github/attribution",
    operationId: "getSessionGitHubAttribution",
    tag: "GitHub work",
    summary: "Read whose name the session's commits carry",
    description:
      "How the session started (`trigger`: web, Slack, a personal key, an agent key or the operator) and what its commits carry. `co_author`: the person who started it linked a GitHub account, and commits end with `Co-authored-by` naming them. `unlinked`: a person started it but has no GitHub account linked. `app_only`: nobody started it (an agent key or the operator); commits carry only the App and the `Agent-Session` trailer. Read at the time asked: linking or unlinking later changes the answer, not commits already made.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "SessionGitHubAttribution",
      description: "The attribution.",
      example: { trigger: "web", attribution: "co_author", login: "octocat" },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/github/refusals",
    operationId: "listSessionGitHubRefusals",
    tag: "GitHub work",
    summary: "Read why GitHub work of the session was refused lately",
    description:
      "The session's latest refusals by the GitHub gate, newest first, at most 10: each refused clone, push, pull request, Actions call, review or merge leaves a failed receipt (`mint_github_token`, `dispatch_workflow`, `rerun_workflow`, `review_pull_request` or `merge_pull_request`), and this lists its `receipt_id`, `operation`, `purpose` and `reason_code` (a `GITHUB_REFUSED` reason such as `github_disabled` or `repository_not_allowed`). GitHub's own refusals of a call it received are not listed: they are the work's own receipt. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListSessionGitHubRefusalsResponse",
      description: "The refusals, newest first.",
      example: {
        items: [
          {
            receipt_id: EXAMPLE_RECEIPT_ID,
            operation: "mint_github_token",
            purpose: "push",
            reason_code: "github_disabled",
            created_at: "2026-10-30T09:12:44.000Z",
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/egress-accesses",
    operationId: "listSessionEgressAccesses",
    tag: "Sessions",
    summary: "Read the addresses the session's engine reached outside",
    description: `Each address the session's engine was allowed to reach, one line per turn, route and address, oldest first (ties by id). \`turn_id\` is null for a way out outside a turn, such as the clone a session starts with. ${EGRESS_ACCESS_ROUTES_NOTE} The lines stay after the attempt ends. A session the caller may not read is 404; one they may read is 403 unless they are an admin or an admin of the session's agent (\`egress_access.read\`). API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressAccessesQuery",
    success: {
      status: 200,
      schema: "ListSessionEgressAccessesResponse",
      description: "A page of the addresses the session reached.",
      example: {
        items: [
          {
            ...EXAMPLE_EGRESS_ACCESS_LINE,
            first_allowed_at: "2026-12-08T09:12:44.000Z",
            turn_id: "2",
            last_at: "2026-12-11T02:40:05.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/launch-records",
    operationId: "listSessionLaunchRecords",
    tag: "Sessions",
    summary: "Read how the session's workers were launched",
    description:
      "One record for each worker that took up the session, newest first. Each says which isolation level the worker ran at and why, which image it ran, what its working folder came from, and which skills and MCP servers it was given. A launch from a server older than this route has no record. A session the caller may not read is 404. One they may read is 403 unless they are an admin of the workspace or of the session's agent (`launch_record.read`). API keys are refused. Reading changes nothing.",
    auth: "session",
    query: "ListLaunchRecordsQuery",
    success: {
      status: 200,
      schema: "ListLaunchRecordsResponse",
      description: "A page of the session's launch records.",
      example: {
        items: [
          {
            execution_id: "exec-0b8f6c1e-7f0b-4a3e-9d58-2f3c1a9e4b10",
            generation: 2,
            launched_at: "2026-10-30T09:12:44.000Z",
            level: "standard",
            decided_by: "agent_setting",
            deviation: null,
            image_digest: `sha256:${"4f".repeat(32)}`,
            disk: "restored",
            skills: [{ name: "release-notes", digest: "9a".repeat(32) }],
            mcp_servers: ["github"],
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/egress-denials",
    operationId: "listSessionEgressDenials",
    tag: "Sessions",
    summary: "Read the destinations the egress proxy refused the session",
    description:
      "Each host and port the egress proxy refused the session's engine, oldest first (ties by id), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. One item per turn and destination however often it was refused, with the first refusal's `reason`: `not_listed` for an address no allowed address covers, else why a request to an allowed address was refused, with its `method` and, for a git clone or fetch, the `hint` `git_fetch`. `turn_id` is null for a refusal outside a turn. The host and port are kept, never a path. The items stay after the attempt ends, and after the workspace's audit retention (`audit_retention_days`) passes. A session the caller may not read is 404; one they may read is 403 unless they are an admin or an admin of the session's agent (`egress_denial.read`). API keys are refused. Reading changes nothing.",
    auth: "session",
    query: "ListSessionEgressDenialsQuery",
    success: {
      status: 200,
      schema: "ListSessionEgressDenialsResponse",
      description: "A page of the session's refused destinations.",
      example: {
        items: [
          {
            turn_id: "2",
            host: "api.example.com",
            port: 443,
            created_at: "2026-12-08T09:12:44.000Z",
            reason: "method",
            method: "POST",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/outcomes",
    operationId: "listSessionOutcomes",
    tag: "Sessions",
    summary:
      "What the session made: the pull requests it opened and the reviews it submitted",
    description:
      "The session's outcomes, oldest first. Each pull request the platform's pull request opening recorded is one `github_pull_request` outcome, written in the same transaction as its `open_pull_request` receipt (`receipt_id`); opening it again after a later push of the session answers the same pull request and adds none. Each review the session submitted is one `github_review` outcome, written in the same transaction as its `review_pull_request` receipt: `url` is the review's, `external_id` the review id, `state` always `submitted`, and `metadata` the pull request `number`, the `event`, the `commit_id` reviewed and `opened_by_session_id` (null for a pull request the platform did not open); never the review's body. Only the server writes outcomes.\n\nA pull request's `state` is `open`, `merged` or `closed` as GitHub last answered, at `state_checked_at` (null until the first answer): GitHub tells the platform nothing, so the platform reads each pull request again on an interval (every 5 minutes in its first day, hourly to 30 days, then daily; a closed one daily for 30 days; a merged one never). A failed read keeps the state and sets `check_error` (`not_found`, `forge_failed`, `github_refused`). `metadata.adopted` is true when the platform answered a pull request it did not create, already open for the session's branch, and null when unknown. `metadata.title` is the pull request's title cut to 200 characters, as the platform sent it or GitHub last answered; null until the first read of one the platform did not create, and on a row written before titles were kept until its next read, so a pull request already merged then keeps null. `metadata.file_changes` counts the files the merge `added` (GitHub's `added` and `copied`), `modified` (`modified`, `renamed` and `changed`) and `removed`, read once when the platform first saw the merge; it is null before the merge, and for one merged before they were recorded or whose files GitHub could not list whole (over 3,000 files, or a failed read). It is absent from a server older than the field. A review is never read again. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListSessionOutcomesResponse",
      description: "The outcomes, oldest first.",
      example: {
        items: [
          {
            id: "6c1f5b0e-2d7a-4e8b-9f3c-1a2b3c4d5e6f",
            type: "github_pull_request",
            url: "https://github.com/acme/sample-app/pull/12",
            repository_id: "sample-app",
            external_id: "12",
            state: "merged",
            state_changed_at: "2026-10-30T10:02:11.000Z",
            merged_at: "2026-10-30T10:01:58.000Z",
            closed_at: "2026-10-30T10:01:58.000Z",
            state_checked_at: "2026-10-30T10:02:11.000Z",
            check_error: null,
            metadata: {
              title: "Retry failed payment webhooks",
              head: `agent/${EXAMPLE_SESSION_ID}`,
              base: "main",
              adopted: false,
              merge_commit_sha: "9f2c1e0b7a6d5c4b3a2918f7e6d5c4b3a2918f7e",
              additions: 42,
              deletions: 7,
              changed_files: 3,
              commits: 2,
              file_changes: { added: 1, modified: 2, removed: 0 },
            },
            created_at: "2026-10-30T09:40:03.000Z",
          },
          {
            id: "6c1f5b0e-2d7a-4e8b-9f3c-1a2b3c4d5e70",
            type: "github_review",
            url: "https://github.com/acme/sample-app/pull/9#pullrequestreview-2104",
            repository_id: "sample-app",
            external_id: "2104",
            state: "submitted",
            state_changed_at: "2026-10-30T10:20:00.000Z",
            merged_at: null,
            closed_at: null,
            state_checked_at: null,
            check_error: null,
            metadata: {
              number: 9,
              event: "APPROVE",
              commit_id: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
              opened_by_session_id: null,
            },
            created_at: "2026-10-30T10:20:00.000Z",
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/achievements",
    operationId: "listSessionAchievements",
    tag: "Sessions",
    summary: "What the workspace's achievement rules counted in the session",
    description:
      "The session's achievements in force, oldest first, and its latest judgment. Only the platform's judge writes achievements: when the session's evidence appears or changes (a pull request opened, merged or closed, a review submitted, a checkpoint whose `out/` files differ from its parent's) a judgment is queued in the same transaction, one queued per session, while the installation has a decision model (an enabled `openai_decisions` connection); without one nothing is queued, and a judgment already queued ends `skipped` with `judge_unavailable` and counts nothing, `always` rules included. The judge takes a queued judgment once two minutes have passed since the last such change. It pairs each rule in use with the session's evidence of its type's `evidence_kind`. An `always` rule counts every pair at no cost; one rule family counts a piece of evidence of a session once (`evidence_id`: the outcome id, the `out/` path, or null for the conversation). `title` and `link` are the pull request or review as `owner/repo#number` and its URL, the file's path and the session's console path, or the session's title and console path. `payload` is set only for the built-in types (`pull_request`, `code_review`, `document`). `review_state` is `auto` for pull request and review evidence, counted at once, and `needs_review` for `out/` files and the conversation, counted once a person confirms them; `confirmed` and `rejected` are a person's decision (`POST /v1/achievements/{id}/review`), which a later judgment never changes. `agent_id` and `agent_settings_id` are null for an agent the caller is not told of. `rule_title`, `rule_version` and `type_key` name the rule version that counted it and its type. `threshold` is the workspace threshold its judgment held a `luna` rule's `probability` against, kept with that judgment; null when that judgment asked the judge nothing. `rejudged_after_merge` is true for pull request evidence counted by a judgment made after the pull request merged, in a session with a judgment made before the merge.\n\n`judgment_count` is the session's finished judgments and `judge_cost_usd` what their judge calls cost, apart from the session's own cost; it is absent, with `judge_estimated_call_count`, for a reader who is not told the session's `cost_usd`. `judge_estimated_call_count` counts those calls whose usage never came back, counted from an estimate (the request's bytes over four as input tokens, no output tokens); it is absent from a server older than the field.\n\n`judgment` is null before the session's first. Its `trigger` is `evidence`, `turns` (every `every_n_turns` turns, with a rule of `conversation` evidence in use), `idle` (the session's run ended idle, paused or closed, with `on_idle` on) or `manual`; `evidence_change` is `pr_merged` for an `evidence` judgment when one of the session's pull requests merged after the judgment before it was made and by the time this one was, and null otherwise. Its `status` is `queued`, `running`, `succeeded` (with `error_code: judge_refused` when the judge refused a pair, which then is no achievement and is not asked again), `failed`, `deferred` (the workspace's judgment calls spent `daily_budget_usd` for the UTC day; taken again after the next UTC midnight, or two minutes after a new trigger, when `always` rules count the new evidence and `luna` pairs wait again) or `skipped` (`error_code: judge_unavailable`: a `luna` rule had evidence and the workspace's connection does not reach a judge; `session_limit`: the session's other judgments that called the judge reached `max_per_session`). A try that fails is queued again 1, 5 and 30 minutes later, then ends `failed`, with the `error_code` of its last failure: `judge_timeout` (no answer within 10 seconds), `judge_http_error` (an error status, or the judge was not reached), `judge_bad_response` (an answer of another shape); `error_code: outputs_unavailable` says the checkpoint's `out/` list could not be read, and the achievements that need no `out/` list are written all the same. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListSessionAchievementsResponse",
      description: "The achievements, oldest first, and the latest judgment.",
      example: {
        items: [
          {
            id: "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
            session_id: EXAMPLE_SESSION_ID,
            agent_id: null,
            agent_settings_id: null,
            rule_id: "7d3a4e5f-6b7c-4d8e-8f9a-1b2c3d4e5f60",
            rule_family_id: "8e4b5f6a-7c8d-4e9f-9a0b-2c3d4e5f6a71",
            type_id: "9f5c6a7b-8d9e-4f0a-8b1c-3d4e5f6a7b82",
            title: "acme/sample-app#12",
            link: "https://github.com/acme/sample-app/pull/12",
            evidence_kind: "github_pull_request",
            evidence_id: "6c1f5b0e-2d7a-4e8b-9f3c-1a2b3c4d5e6f",
            payload: {
              repository: "acme/sample-app",
              number: 12,
              url: "https://github.com/acme/sample-app/pull/12",
              state: "open",
              merged_at: null,
              additions: 42,
              deletions: 7,
            },
            judge: "always",
            rule_title: "Merged pull request",
            rule_version: 2,
            type_key: "pull_request",
            probability: null,
            threshold: null,
            rejudged_after_merge: false,
            judgment_id: "1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f",
            review_state: "auto",
            reviewed_by: null,
            reviewed_at: null,
            review_note: null,
            created_at: "2026-10-30T09:42:10.000Z",
          },
        ],
        judgment: {
          id: "1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f",
          trigger: "evidence",
          status: "succeeded",
          error_code: null,
          evidence_change: null,
          created_at: "2026-10-30T09:40:03.000Z",
          finished_at: "2026-10-30T09:42:10.000Z",
        },
        judgment_count: 1,
        judge_cost_usd: 0,
        judge_estimated_call_count: 0,
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/achievement-judgments",
    operationId: "rejudgeSession",
    tag: "Sessions",
    summary: "Judge the session again against the achievement rules",
    description: `${ACHIEVEMENT_MANAGERS} The caller must also be able to read the session. Queues a \`manual\` judgment of the session, or, when one is already pending (queued, or \`deferred\` to the next UTC day's budget), merges into it, makes its trigger \`manual\` and answers its id; the judge takes it once two minutes have passed since the session's last trigger. Rules changed since are applied as they are now; nothing else is rejudged. Writes a \`rejudge_session\` receipt naming the judgment. Another owner's session is 404.`,
    auth: "session",
    success: {
      status: 202,
      schema: "RejudgeSessionResponse",
      description: "The pending judgment, and the receipt.",
      example: {
        judgment_id: "1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievements/{id}/review",
    operationId: "reviewAchievement",
    tag: "Sessions",
    summary: "Confirm or reject one of a session's achievements",
    description:
      "Admins and the admins of the achievement's agent (`achievement.review`), signed in, who can also read its session; API keys are refused. Until the installation has a decision model (an enabled `openai_decisions` connection) this is 409 DECISION_MODEL_REQUIRED. `confirm` counts a `needs_review` achievement (`review_state: confirmed`); `reject` drops an `auto` or `needs_review` one from the count (`rejected`). A review is final: a later judgment never changes it, and a second review, or confirming an `auto` one, is 409 REVISION_CONFLICT with `details.reason_code: not_reviewable`. `note` is kept on the achievement as `review_note`, not in the receipt. Writes a `review_achievement` receipt naming the achievement and its new state. An achievement of another owner, or one a later judgment replaced, is 404.",
    auth: "session",
    body: "ReviewAchievementRequest",
    requestExample: { action: "confirm" },
    success: {
      status: 200,
      schema: "ReviewAchievementResponse",
      description: "The achievement as reviewed, and the receipt.",
      example: {
        achievement: {
          id: "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
          session_id: EXAMPLE_SESSION_ID,
          agent_id: null,
          agent_settings_id: null,
          rule_id: "7d3a4e5f-6b7c-4d8e-8f9a-1b2c3d4e5f60",
          rule_family_id: "8e4b5f6a-7c8d-4e9f-9a0b-2c3d4e5f6a71",
          type_id: "9f5c6a7b-8d9e-4f0a-8b1c-3d4e5f6a7b82",
          title: "out/payment-retry.md",
          link: `/sessions/${EXAMPLE_SESSION_ID}`,
          evidence_kind: "out_file",
          evidence_id: "out/payment-retry.md",
          payload: { path: "out/payment-retry.md", size: 4198 },
          judge: "always",
          rule_title: "Design document",
          rule_version: 3,
          type_key: "document",
          probability: null,
          threshold: null,
          rejudged_after_merge: false,
          judgment_id: "1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f",
          review_state: "confirmed",
          reviewed_by: EXAMPLE_USER_ID,
          reviewed_at: "2026-10-30T10:02:00.000Z",
          review_note: null,
          created_at: "2026-10-30T09:42:10.000Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/github/pull-requests/{number}/reviews",
    operationId: "submitPullRequestReview",
    tag: "GitHub work",
    summary: "Review a pull request in the session's repository",
    description:
      "Submits a review (`APPROVE`, `REQUEST_CHANGES` or `COMMENT`) on pull request `number` of the session's repository with the workspace's reviewer App, a second App apart from the one that opens pull requests, since GitHub refuses an approval from a pull request's own author. Any open pull request in the repository can be reviewed, whoever opened it. The agent's GitHub settings must have `review` on under the workspace ceiling: with it off the call is refused (403 `GITHUB_REFUSED` `review_off`) and no token is asked for; without a reviewer App the call is refused (409 `GITHUB_REFUSED` `no_reviewer_app`). The token is the reviewer App's, scoped to this repository with `contents: read` and `pull_requests: write`.\n\n`commit_id` is the head the caller read and is required: GitHub files the review on that commit, so nothing pushed after the read is approved. The platform also reads the pull request first, and when its head is not `commit_id` it submits nothing and refuses with 409 `GITHUB_REFUSED` `stale_commit` (`error.details.head_sha` is the head it read). `body` (required unless `APPROVE`) goes to GitHub only, with mentions and cross-references neutralized and secret-shaped values replaced by `[REDACTED]`. Whether an approval satisfies the repository's required reviews is GitHub's rule, as are branch protection and CODEOWNERS. Leaves a `review_pull_request` receipt either way, naming the commit, the event and, when the platform opened the pull request, the session and agent that opened it; never the body.",
    scope: "write",
    auth: "session",
    body: "SubmitPullRequestReviewRequest",
    requestExample: {
      event: "APPROVE",
      commit_id: "9f2c1e0b7a6d5c4b3a2918f7e6d5c4b3a2918f7e",
    },
    success: {
      status: 201,
      schema: "SubmitPullRequestReviewResponse",
      description: "Submitted; the receipt and the review GitHub made.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        review: {
          id: 2345678901,
          html_url:
            "https://github.com/acme/sample-app/pull/12#pullrequestreview-2345678901",
        },
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED"],
    },
    errorNotes: {
      FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY,
      BACKEND_UNAVAILABLE:
        "Here: no token for the reviewer App (not installed on the repository; the receipt names the App), or GitHub refused or failed the review (a commit not in the pull request, an approval of the App's own pull request; the receipt has GitHub's status).",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/interrupt",
    operationId: "interruptSession",
    tag: "Session control",
    summary: "Interrupt the targeted turn only",
    description:
      "Asks the worker to stop turn `target_turn_id` while it runs; the session's admission state and its other turns are left alone. Whoever may send the session a message may ask it, though they may not control the session (`controllable` false on its detail). The event stream shows a `status` event with phase `interrupting` when the worker takes the request and `engine_stopped` when the engine has stopped the turn; the turn reads `interrupted` once its checkpoint commits. If the turn has not ended 60 seconds after acceptance, its execution is killed.\n\nAccepted while the turn runs: the receipt settles when the turn ends, with a result of `{turn_id, terminal, no_op}`. A new request for a turn that has already ended answers `receipt_status: succeeded` at once, and its receipt says `no_op: true` with the terminal the turn reached on its own: the interrupt did nothing. An interrupt accepted while the turn ran is `no_op: true` too when the turn got to another terminal first; when the turn's outcome is unknown, so is the receipt (`status: unknown`, `no_op: false`). A replayed Idempotency-Key answers the receipt's current status instead.",
    scope: "control",
    body: "InterruptSessionRequest",
    requestExample: { target_turn_id: "2" },
    success: {
      status: 202,
      schema: "ReceiptAcceptedResponse",
      description:
        "The interrupt is stored (`accepted`), or the turn had already ended (`succeeded`, `no_op: true` on the receipt).",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a turn running on the legacy pod binding, which no worker polls
    // control for.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: ["IDEMPOTENCY_CONFLICT", "TURN_NOT_STARTED"],
    },
    errorNotes: {
      NOT_FOUND: "Also when `target_turn_id` names no turn of the session.",
      UNSUPPORTED_CAPABILITY:
        "The turn runs on a legacy pod binding, which no worker polls for control.",
      BACKEND_UNAVAILABLE:
        "Also for a parked turn while the session's workspace is being reclaimed: nothing is recorded, and the same request goes through once the reclaim settles; `Retry-After` is 10.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/pause",
    operationId: "pauseSession",
    tag: "Session control",
    summary: "Drain the current turn, checkpoint, stop the execution",
    description:
      "Pauses an `active` session so it holds no worker: the running turn, if any, is drained, its checkpoint commits and the execution stops. Queued input is kept and runs after a resume. The session goes `pausing` and the receipt stays `accepted` until the execution is observed gone; then the session is `paused` and the receipt `succeeded` with result `{resulting_admission_state, checkpoint_revision, queued_turn_count}`. A session with no execution goes `paused` at once. A drain that takes over 60 seconds shows `attention.code: PAUSE_BLOCKED` with the reason; nothing is killed for it, and terminating is the caller's choice. The receipt fails if the pause cannot commit, a resume cancels it, or a terminate overtakes it. Each step is a `status` event with `admission_state` on the stream.",
    scope: "control",
    body: "PauseSessionRequest",
    requestExample: { expected_revision: 7, reason: "Done for the day" },
    success: {
      status: 202,
      schema: "ReceiptAcceptedResponse",
      description:
        "The pause is stored (`accepted`), or the session had no execution and is `paused` already (`succeeded`).",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a legacy pod binding, as for terminate.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Checked before the admission state, so a stale revision answers this even on a session that is already paused.",
      UNSUPPORTED_CAPABILITY: "The session runs on a legacy pod binding.",
      CHECKPOINT_UNAVAILABLE:
        "No live worker can drain the turn and no committed checkpoint covers the last turn; terminate instead.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/close",
    operationId: "closeSession",
    tag: "Session control",
    summary: "Finish the session: drain, checkpoint, close for good",
    description:
      "Ends a session whose work is done. Unlike terminate, nothing is killed: the running turn finishes, its checkpoint commits, and the session ends `closed`, which nothing reopens. Unlike a recovery close (`POST /v1/sessions/{id}/recovery-decisions`, `decision: close`), it is the owner's call on a healthy session, needs `sessions:control` rather than `sessions:recover`, and its receipt operation is `close` rather than `recovery_decision`. [The API guide](https://jeongjaesoon.github.io/werft/en/reference/api-guide/#ending-a-session-close-terminate-and-recovery-close) compares the three.\n\n- **`active` with a live worker:** the worker drains as for a pause and the session goes `closing`. The receipt stays `accepted` until the execution is observed gone; then the session is `closed` and the receipt `succeeded`, however the execution went: a turn it was lost in ends `outcome_unknown` and is not run again. A drain over 60 seconds shows `attention.code: CLOSE_BLOCKED` with the reason; nothing is killed for it. An open question or approval holds the close until it is answered or the turn interrupted. A terminate overtakes it (`CONTROL_SUPERSEDED`).\n- **`active` with no live worker, `paused`, or a `stopped` session that can be resumed:** closed in this request. With an execution still bound the receipt is `accepted` until it is observed gone; otherwise `succeeded` in the response.\n\nQueued input is cancelled in the transaction that closes the session (each input's receipt fails with `SESSION_CLOSED`). What the session pushed and its pull requests stay as they are. The receipt result is `{resulting_admission_state, checkpoint_revision, cancelled_turn_count}`. The stream carries a `status` event for `closing` and for `closed`, and a `system` event `{subtype: session_closed, closed_by: close, close_receipt_id, checkpoint_revision, cancelled_turn_count}`. A caller closing its own session from inside a turn must not wait on the receipt: the drain waits for that turn to end. After the close, messages and controls answer `409 SESSION_CLOSED`.",
    scope: "control",
    body: "CloseSessionRequest",
    requestExample: { expected_revision: 7, reason: "Work is done" },
    success: {
      status: 202,
      schema: "ReceiptAcceptedResponse",
      description:
        "The close is stored (`accepted`), or the session had nothing to wait on and is `closed` already (`succeeded`).",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a legacy pod binding, as for terminate.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Checked before the admission state, but after `closed`: a closed session answers `SESSION_CLOSED` whatever the revision.",
      SESSION_PAUSED: "The session is pausing; close it once it is paused.",
      SESSION_STOPPED:
        "The platform is stopping the session; close it once it is `stopped`.",
      RECOVERY_REQUIRED:
        "The session is `recovery_required`, or `stopped` and cannot be resumed; end it with a recovery close instead.",
      CHECKPOINT_UNAVAILABLE:
        "No live worker can drain and no trusted checkpoint covers the last turn that ran; terminate instead.",
      UNSUPPORTED_CAPABILITY: "The session runs on a legacy pod binding.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/terminate",
    operationId: "terminateSession",
    tag: "Session control",
    summary: "End the session for good and force the execution down",
    description:
      "Ends the session by force and for good, in any admission state but `closed`: it is `closed` in this request, and nothing reopens it. To go on with the session later, pause it instead (`POST /v1/sessions/{id}/pause`). Queued input is cancelled (each input's receipt fails with `SESSION_CLOSED`), open requests close, a running execution is killed, and the stream carries a `session_closed` event whose `closed_by` is `terminate`. With nothing to kill the receipt is `succeeded` in the response. Otherwise it stays `accepted`, and `ending` on `GET /v1/sessions/{id}` is true, until the execution is observed gone; one that is never observed gone settles the receipt `unknown`. A session an earlier release left `stopped` can still be resumed, until it is terminated again. Send `expected_admission_state` with the admission the decision rests on: not every move into `recovery_required` moves the revision, so a new request that gets past the checks before it and finds the session in another admission is refused with 409 `REVISION_CONFLICT` (the message names the current admission) and the session is left as it is. The checks go in this order: an Idempotency-Key already used replays its receipt, with the receipt's current status, when the body is the same, and is `IDEMPOTENCY_CONFLICT` when the body differs; then a `closed` session answers the receipt of the terminate or close that ended it while that is still `accepted`, and `SESSION_CLOSED` after; then a stale `expected_revision` is `REVISION_CONFLICT` about the revision; then a differing `expected_admission_state` is `REVISION_CONFLICT` about the admission. A turn the kill cut short may end `outcome_unknown`; it is not run again and no recovery decision waits on it. The kill reverts nothing the execution already did outside (commits, pushes, API calls): the response and the receipt say `external_effects_reverted: false`, and `unconfirmed_work` on `GET /v1/sessions/{id}` lists what nobody could confirm. The receipt result is `{execution_gone, checkpoint_revision, unconfirmed_turn_id, external_effects_reverted}`. Files no checkpoint covers stay on the workspace volume for 14 days. A pause or close still draining is overtaken: its receipt fails with `CONTROL_SUPERSEDED`. To end a session whose work is done, close it instead (`POST /v1/sessions/{id}/close`).",
    scope: "control",
    body: "TerminateSessionRequest",
    requestExample: { expected_revision: 7, reason: "Runaway tool loop" },
    success: {
      status: 202,
      schema: "TerminateSessionResponse",
      description:
        "The session is `closed`: `accepted` while its execution is still going down, `succeeded` when there was nothing to kill.",
      example: { ...ACCEPTED_RECEIPT, external_effects_reverted: false },
    },
    // Served: an oversized body, a legacy binding with no kill path, and a
    // database outage are real answers.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSED",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Here it is also the answer when the revision matches but `expected_admission_state` is not the session's admission (the message names the current one): rereading for a new revision is not enough, decide again on the admission the session is in now. When both differ, the message is about the revision.",
      SESSION_PAUSED: RESERVED_HERE,
      SESSION_RESUMING: RESERVED_HERE,
      SESSION_STOPPED: RESERVED_HERE,
      RECOVERY_REQUIRED: RESERVED_HERE,
      UNSUPPORTED_CAPABILITY:
        "The session runs on a legacy pod binding with no kill path.",
    },
  },

  {
    method: "post",
    path: "/v1/sessions/{id}/restart",
    operationId: "restartSession",
    tag: "Session control",
    summary: "Start a new context on the same session",
    description:
      "Stops the session's work and has its next turn start with no memory of the conversation so far. The workspace stays as it is, uncommitted files included, and so do the session's thread, title, sharing and budget. Nothing is run again: send the next input when you want work done. First the queued input is cancelled (each input's receipt fails with `CONTROL_SUPERSEDED`) and the running turn, if any, is asked to stop, as an interrupt does; open questions and approvals of a parked turn are cancelled. What the session waited for ends with it (`end_reason` `restarted`): GET /v1/sessions/{id}/restarts lists it, to be armed again one by one. Then the session is marked: its worker leaves once the turn has ended and its last checkpoint is committed, and the next worker starts a new engine session without restoring the conversation. It keeps the checkout it finds on the workspace volume, and where the volume is gone it brings back the workspace of the last checkpoint, its untracked files included. A turn cut off before the restart can no longer be continued. The session's admission state does not change: a `paused` session stays paused and starts the new context when it is resumed. A request with an Idempotency-Key already used for a restart of this session answers what the first one did and marks nothing again. Unlike a recovery decision's `start_fresh`, this is the call of whoever may control the session, on a session that takes work.",
    scope: "control",
    success: {
      status: 200,
      schema: "RestartSessionResponse",
      description:
        "The work was stopped and the session marked. `closed: true` means the session was a task whose first turn had not started and was closed instead.",
      example: { interrupted: true, cancelled_turn_count: 2, closed: false },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      409: ["SESSION_CLOSED", "RECOVERY_REQUIRED", "IDEMPOTENCY_CONFLICT"],
    },
    errorNotes: {
      RECOVERY_REQUIRED:
        "The session waits on a recovery decision, or is stopped with no checkpoint to resume from: `POST /v1/sessions/{id}/recovery-decisions` with `start_fresh` is the way on.",
      IDEMPOTENCY_CONFLICT:
        "Here: the key was used for a stop of this session, not a restart. Nothing was stopped or marked; send the restart under a new key.",
    },
  },
  {
    method: "get",
    path: "/v1/sessions/{id}/restarts",
    operationId: "listSessionRestarts",
    tag: "Session control",
    summary: "Where the session was started over, and what each restart ended",
    description:
      "The session's restarts, newest first. `at` is when, `by` who asked (null for an API key), and `through_turn_id` the last turn before it: the agent remembers nothing up to there. `closed` is whether it closed the session, as no turn had started; its `items` may be armed again all the same. `stopped_turn` is whether a turn was running, and `requests_cancelled` how many open questions and approvals were cancelled. `items` is what it ended that a signed-in person may arm again with POST /v1/sessions/{id}/rearm: a `wait` for a pull request, or a `follow_up`, a time the agent set to look at the session's Slack thread. `until` is the wait's end or that time. `block` is null while it may be armed, else why not: `rearmed` (someone did already), `past` (`until` has come), `pull_request_closed`, `taken` (the same thing is waited for already) or `note_deleted` (what the agent wrote down for it was deleted); take any other as unknown. `can_rearm` is whether there is something to arm and the caller may write in the session. Whoever may read the session may read this. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListSessionRestartsResponse",
      description: "The restarts, newest first; empty when there was none.",
      example: {
        can_rearm: true,
        items: [
          {
            at: "2026-12-14T06:00:00.000Z",
            by: { user_id: EXAMPLE_USER_ID, name: "Ada" },
            through_turn_id: "4",
            closed: false,
            stopped_turn: true,
            requests_cancelled: 0,
            items: [
              {
                type: "wait",
                id: "019a0000-0000-7000-8000-0000000000e1",
                until: "2026-12-21T05:02:00.000Z",
                block: null,
                target: {
                  kind: "pr_checks",
                  repository: "acme/api",
                  pull_request_number: 491,
                  branch: null,
                },
              },
            ],
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/rearm",
    operationId: "rearmSessionWait",
    tag: "Session control",
    summary: "Arm again one thing a restart ended",
    description:
      "Arms one of the `items` of GET /v1/sessions/{id}/restarts again, named by its `type` and `id`. What it waited for and when it ends stay as they were, so a thing that happened in between starts the session's next turn at once. From then on it is the caller's: the turn it starts is judged as asked by them. Whoever may write in the session may press it. Pressed twice, it is armed once: when nothing was armed the answer is still 200, with the item's `block` and no receipt. It writes a `rearm_wait` receipt on the session. An id no restart of this session ended answers 404. Signed in; API keys are refused.",
    auth: "session",
    body: "RearmSessionWaitRequest",
    requestExample: {
      type: "wait",
      id: "019a0000-0000-7000-8000-0000000000e1",
    },
    success: {
      status: 200,
      schema: "RearmSessionWaitResponse",
      description: "Armed, or why it was not.",
      example: { block: null, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SESSION_CLOSED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/resume",
    operationId: "resumeSession",
    tag: "Session control",
    summary: "Restore from the last committed checkpoint or cancel a pause",
    description:
      "Brings a `stopped` or `paused` session back to `active`, or cancels a pause that is still draining. The receipt result is `{resulting_admission_state, checkpoint_revision, queued_turn_count}`.\n\n- **From `stopped`:** the session is `active` at once, the next worker restores the last committed checkpoint, queued input is dispatched, and the receipt is `succeeded` in the response.\n- **From `paused`:** the session goes `resuming` and a new worker restores the pause's checkpoint. The receipt stays `accepted` until that worker reports ready; then the session is `active` and the receipt `succeeded`. If the restore keeps failing, the receipt fails and the session goes `recovery_required`.\n- **From `pausing`, before the stop is committed:** the pause is cancelled (its receipt fails), the session is `active` again, and this receipt is `succeeded`. Once the stop is committed the answer is `409 PAUSE_COMMITTING`.\n\nEach change is a `status` event with `admission_state` on the stream.",
    scope: "control",
    body: "ResumeSessionRequest",
    requestExample: { expected_revision: 8 },
    success: {
      status: 202,
      schema: "ResumeSessionResponse",
      description:
        "The resume is stored: `accepted` while a worker restores a paused session, `succeeded` when it took effect in the request.",
      example: ACCEPTED_RECEIPT,
    },
    // 409 PAUSE_COMMITTING once a pause can no longer be cancelled, 409
    // SESSION_RESUMING while a resume is restoring; 422: a legacy pod
    // binding; 413/503 as for every mutation.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
        "SESSION_RESUMING",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
        "PAUSE_COMMITTING",
        "PENDING_REQUESTS_OPEN",
        "SOURCE_DELETED",
        "AGENT_NOT_RUNNABLE",
      ],
    },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `agent_budget_zero`: the agent's monthly budget is 0. The session stays as it is; resume it once a workspace admin sets a budget.",
      SOURCE_DELETED:
        "A Slack message among the sources of one of the session's turns was deleted. The session cannot resume; close it.",
      PENDING_REQUESTS_OPEN:
        "The session's parked turn still has a request that is neither answered nor expired: answer it, or wait for its `expires_at`. Its answer then resumes the session.",
      FORBIDDEN:
        "Also when an operator revoked the session's execution authority, and when an admin terminated the session (`details.reason_code` `admin_terminated`; its `admin_termination` says when and why): start a new session instead.",
      RECOVERY_REQUIRED:
        "The session is stopping or needs recovery, or a turn's outcome is unknown.",
      REQUEST_STALE: "The session is already active.",
      CHECKPOINT_UNAVAILABLE:
        "The stopped or paused session has no restore point it can resume from.",
      UNSUPPORTED_CAPABILITY:
        "The session runs on a legacy pod binding, or has no runtime spec pinned on its own model, which a session needs to run once specs are authoritative.",
      BACKEND_UNAVAILABLE:
        "Also while the stopped or paused session's workspace is being reclaimed; `Retry-After` is 10.",
    },
  },
  {
    method: "post",
    path: "/v1/sessions/{id}/recovery-decisions",
    operationId: "decideSessionRecovery",
    tag: "Recovery",
    summary:
      "Operator decision for an unknown outcome or a context no checkpoint covers",
    description:
      "Records an operator's decision where the platform will not guess: a turn whose outcome is unknown, or context no checkpoint covers. Nothing the execution did outside is reverted.\n\n- `abandon`: the `outcome_unknown` turn `target_turn_id` becomes `cancelled` and its input receipt fails; the session is `stopped`.\n- `confirm_completed`: with `evidence_ref`, the turn becomes `completed` and its input receipt succeeds; it needs a committed checkpoint that reaches the turn. The session is `stopped`.\n- `close`: ends the session for good.\n- `start_fresh`: continues on a new engine session that does not remember the turns before; the checkpoints so far are retired and queued input runs. On a session with no committed checkpoint (a worker that died during the first turn, say), a turn whose outcome is unknown does not have to be settled first: it ends `cancelled` with `terminal_reason` `operator_start_fresh`, its input receipt fails with `CONTROL_SUPERSEDED`, and it is not run again: send the request as a new message. `target_turn_id`, when sent, must name that turn. `start_fresh_available` on `GET /v1/sessions/{id}` says whether this decision would be taken now.\n- `retry_restore`: restores the same checkpoint again after what made the restores fail is fixed; queued input runs.\n\nThe decision takes effect in the request: the receipt is `succeeded` in the response, with result `{resulting_admission_state, checkpoint_revision, resumable}`. After `abandon` or `confirm_completed`, resume the session; `resumable: false` means a resume would answer `CHECKPOINT_UNAVAILABLE`. The decision is also recorded as a `system` event on the stream.\n\n`abandon` and `start_fresh` are also open to whoever may control the session: `sessions:write` on a session whose detail says `controllable`, which writing to it does not take. A private channel's session is controlled only while the credential's person is a member of the channel. `confirm_completed`, `close` and `retry_restore` need `sessions:recover`.",
    scope: "recover",
    // abandon and start_fresh also take sessions:write, which only the body
    // says: the policy judges the scope there.
    scopeCheckedBy: "service",
    body: "RecoveryDecisionRequest",
    requestExample: {
      decision: "abandon",
      expected_revision: 9,
      target_turn_id: "3",
      reason: "The call had no external effect.",
    },
    success: {
      status: 202,
      schema: "RecoveryDecisionResponse",
      description: "The decision is applied; the receipt is `succeeded`.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID, receipt_status: "succeeded" },
    },
    // 422: a legacy pod binding, as for terminate.
    errors: [...CONFLICTS, 413, 422, 503],
    errorNotes: {
      SOURCE_DELETED:
        "`start_fresh` or `retry_restore` on a session stopped because a source of one of its turns was deleted in Slack; `close` is the decision left.",
      FORBIDDEN:
        "The credential holds neither `sessions:recover` nor, for `abandon` and `start_fresh`, `sessions:write`. Also when an operator revoked the session's execution authority, and `start_fresh` on a session an admin terminated (`details.reason_code` `admin_terminated`).",
      NOT_FOUND: "Also when `target_turn_id` names no turn of the session.",
      REQUEST_STALE:
        "The decision does not apply to the session now: `close` or `start_fresh` on a session not awaiting recovery, `confirm_completed`, `abandon` or `start_fresh` with a `target_turn_id` naming a turn whose outcome is not unknown, or `retry_restore` on a session a failed restore did not stop.",
      RECOVERY_REQUIRED:
        "The execution is not yet confirmed gone, or `start_fresh` while a turn's outcome is still unknown on a session with a committed checkpoint.",
      CHECKPOINT_UNAVAILABLE:
        "`confirm_completed` with no committed checkpoint that reaches the target turn.",
      SESSION_PAUSED: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      SESSION_RESUMING: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      SESSION_STOPPED: `${RESERVED_HERE} A decision that does not apply to the session answers \`REQUEST_STALE\`.`,
      UNSUPPORTED_CAPABILITY:
        "The session runs on a legacy pod binding, or has no runtime spec pinned on its own model, which a session needs to run once specs are authoritative.",
      BACKEND_UNAVAILABLE:
        "Also while the stopped session's workspace is being reclaimed; `Retry-After` is 10.",
    },
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "REQUEST_STALE",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "RECOVERY_REQUIRED",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
        "SOURCE_DELETED",
      ],
    },
  },
  {
    method: "post",
    path: "/v1/invites",
    operationId: "createInvite",
    tag: "Members",
    summary: "Invite a person to the workspace",
    description:
      "The token is returned once and expires in seven days; only its sha256 is stored. Addresses are compared trimmed and lower-cased. Inviting an address that already has a live invite revokes that invite. An address whose membership in the workspace is on, even while its account is suspended, answers 409 ALREADY_EXISTS; a member whose membership is disabled may be invited again, and accepting turns the membership back on. Every invite writes an `invite_member` receipt.",
    auth: "session",
    body: "CreateInviteRequest",
    success: { status: 201, schema: "CreateInviteResponse" },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: ["ALREADY_EXISTS"],
    },
    errorNotes: {
      ALREADY_EXISTS:
        'The address belongs to a member of the workspace; `details` is `{ field: "email", reason_code: "already_member" }`.',
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/invites",
    operationId: "listInvites",
    tag: "Members",
    summary: "Invites of the workspace, newest first",
    description:
      "Each invite's status is pending, accepted, revoked or expired. Tokens are never returned.",
    auth: "session",
    success: { status: 200, schema: "ListInvitesResponse" },
    errors: [401, 403, 503],
  },
  {
    method: "delete",
    path: "/v1/invites/{id}",
    operationId: "revokeInvite",
    tag: "Members",
    summary: "Revoke an invite",
    description:
      "Writes a `revoke_invite` receipt. Revoking an invite that was already revoked does nothing; an accepted one answers 409.",
    auth: "session",
    success: { status: 204 },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["INVITE_USED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/invites/accept",
    operationId: "acceptInvite",
    tag: "Auth",
    summary: "Redeem an invite; sets the session cookie",
    description:
      "An address with no account gets one with this password. An existing account joins with its current password, which is never changed. The token is spent once; a revoked, replaced or expired token answers 410, an accepted one 409. Writes an `accept_invite` receipt.",
    auth: "public",
    csrf: "always",
    body: "AcceptInviteRequest",
    success: { status: 200, schema: "AcceptInviteResponse" },
    errors: [400, 401, 403, 409, 410, 413, 429, 503],
    errorCodes: {
      409: ["INVITE_USED", "REVISION_CONFLICT"],
      410: ["INVITE_EXPIRED"],
    },
    errorNotes: {
      FORBIDDEN:
        "Also while password sign-in is closed (`details.reason_code: password_login_closed`): the invite is not spent, and is accepted through a sign-in provider instead (POST /v1/auth/providers/{id}/invite/start). The answer is the same whoever the invite is for, the emergency admin included, and whatever password was sent.",
      REVISION_CONFLICT:
        "The account is the emergency admin and the invite would turn back on a membership older than the one they sign in through as an admin, in a role other than admin (`details.reason_code: emergency_admin`). The invite is not spent.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} An existing account's password is also counted against its login failure window and the network's (see POST /v1/auth/login).`,
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/members",
    operationId: "listMembers",
    tag: "Members",
    summary: "Members of the workspace, oldest first",
    description:
      "Lists the workspace's members, disabled ones included, oldest membership first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. `q` keeps the members whose display name or email contains it, ignoring case. `user_ids` (comma-separated, at most 100) keeps the members among those users, as one page of a screen that already holds the ids and needs their names or roles. Each row names the member's teams in `teams`, so a list needs no read per team. Each row's `actions` says, for the caller as the list was read, whether each role change, disable and enable would be accepted, and if not, why: the reason is the lower-cased error code the write answers with, or `unchanged` when it would answer 200 and change nothing. The write checks again when it runs. A client that validates responses strictly needs this version's schema to read the field.",
    auth: "session",
    query: "ListMembersQuery",
    success: { status: 200, schema: "ListMembersResponse" },
    errors: [400, 401, 403, 503],
  },
  {
    method: "patch",
    path: "/v1/members/{user_id}",
    operationId: "updateMember",
    tag: "Members",
    summary: "Change a member's role",
    description:
      "When several apply, the first answers: no `member.manage` (403 FORBIDDEN), your own role (403 SELF_PROTECTED), no such member (404), a suspended account (409 ACCOUNT_DISABLED), a disabled membership (409 MEMBER_DISABLED), the role it already has (200, nothing written), demoting the workspace's last live admin (409 LAST_ADMIN), demoting the emergency admin (409 REVISION_CONFLICT), demoting the primary owner (409 REVISION_CONFLICT, `details.reason_code: primary_owner`). Writes a `change_member_role` receipt when the role changes.",
    auth: "session",
    body: "UpdateMemberRequest",
    success: { status: 200, schema: "MemberView" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: [
        "ACCOUNT_DISABLED",
        "MEMBER_DISABLED",
        "LAST_ADMIN",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/members/{user_id}/photo",
    operationId: "getMemberPhoto",
    tag: "Members",
    summary: "A member's photo",
    description:
      "Any signed-in person of the same workspace. The photo the member's Google account gave when they last signed in with it, as Werft stored it: a browser is never sent to Google. Read the path from a member's `photo_url`, which changes when the photo does. Only the reader's own browser may keep it, and it asks again before each use (`Cache-Control: private, no-cache` with an `ETag`; 304 when it is unchanged). A member without a photo, an unknown person and a member of another workspace all answer the same 404.",
    auth: "session",
    query: "MemberPhotoQuery",
    success: {
      status: 200,
      image: PHOTO_CONTENT_TYPE_VALUES,
      description: "The photo's bytes.",
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  {
    method: "get",
    path: "/v1/members/{user_id}/api-keys",
    operationId: "listMemberApiKeys",
    tag: "Members",
    summary: "A member's personal keys",
    description:
      "Signed-in workspace admins (`member.manage`). The member's personal keys that still work, newest first: name and times only, never the secret or any part of it. Paged as GET /v1/api-keys is. A user who is no member of the workspace answers 404.",
    auth: "session",
    query: "ListApiKeysQuery",
    success: { status: 200, schema: "ListMemberApiKeysResponse" },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/members/{user_id}/api-keys/{key_id}/revoke",
    operationId: "revokeMemberApiKey",
    tag: "Members",
    summary: "Revoke a member's personal key",
    description:
      "Signed-in workspace admins (`member.manage`). Revokes the one key: the member's web sessions and other keys go on. The reason (1-1000 characters once trimmed) is required; the key's owner sees it on their own keys (GET /v1/api-keys), without who revoked it, and the audit log shows it with the admin, to that owner and to those who manage members only. A key that is not this member's personal key answers 404. Revoking a key already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_api_key` receipt.",
    auth: "session",
    body: "RevokeMemberApiKeyRequest",
    success: { status: 200, schema: "RevokeMemberApiKeyResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/members/{user_id}/disable",
    operationId: "disableMember",
    tag: "Members",
    summary: "Disable a member of the workspace",
    description:
      "In the same transaction: the membership is disabled, every web session of the person is revoked (open event streams end), their personal keys in the workspace are revoked, and the turns they asked for stop: queued ones are cancelled, running ones interrupted and parked ones given up, while other people's turns go on. Their open private sessions freeze: they take no input, answers or resume until the person is enabled again. Admins may end them from `GET /v1/admin/frozen-sessions`. Sessions shared with anyone else stay open to their other writers. Agent keys are untouched. Disabling yourself answers 403 SELF_PROTECTED, the last live admin 409 LAST_ADMIN. When several apply, the first answers: no `member.manage` (403 FORBIDDEN), no such member (404), yourself (403 SELF_PROTECTED), already disabled (200, nothing written), the last live admin (409), the emergency admin (409 REVISION_CONFLICT), the primary owner (409 REVISION_CONFLICT, `details.reason_code: primary_owner`). Writes a `disable_member` receipt unless the membership was already disabled (`receipt_id` null). Never refused for the agents it leaves with no admin: `agents_left_without_admin` names them, and their approval requests answer as no one can approve until their managing team has an active member again.",
    auth: "session",
    body: "SetAccessRequest",
    success: { status: 200, schema: "SetAccessResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["LAST_ADMIN", "REVISION_CONFLICT"],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/members/{user_id}/enable",
    operationId: "enableMember",
    tag: "Members",
    summary: "Enable a disabled member again",
    description:
      "Revoked web sessions and personal keys stay revoked: the person signs in again. Frozen sessions no admin took over open again; stopped turns do not run again. When several apply, the first answers: no `member.manage` (403 FORBIDDEN), no such member (404), yourself (403 SELF_PROTECTED), a suspended account (409 ACCOUNT_DISABLED: the membership alone would not bring them back, lift the suspension), already live (200, nothing written). Writes an `enable_member` receipt unless the membership was already live (`receipt_id` null).",
    auth: "session",
    body: "SetAccessRequest",
    success: { status: 200, schema: "SetAccessResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["ACCOUNT_DISABLED"],
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/users/{user_id}/disable",
    operationId: "disableUser",
    tag: "Members",
    summary: "Suspend an account",
    description:
      "Allowed only when every live membership of the account is in a workspace the caller administers; otherwise 403 FORBIDDEN. The account cannot sign in anywhere, and the same cut-off as disabling a member applies in each of its workspaces. Suspending yourself answers 403 SELF_PROTECTED. Suspending the emergency admin or the primary owner of any workspace answers 409 (`details.reason_code` names which). Writes a `disable_user` receipt unless the account was already suspended (`receipt_id` null). Never refused for the agents it leaves with no admin: `agents_left_without_admin` names those of the caller's workspace.",
    auth: "session",
    body: "SetAccessRequest",
    success: { status: 200, schema: "SetAccessResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["REVISION_CONFLICT"],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/users/{user_id}/enable",
    operationId: "enableUser",
    tag: "Members",
    summary: "Lift an account suspension",
    description:
      "The same rules as suspending. Revoked web sessions and personal keys stay revoked. Writes an `enable_user` receipt unless the account was not suspended (`receipt_id` null).",
    auth: "session",
    body: "SetAccessRequest",
    success: { status: 200, schema: "SetAccessResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    errorCodes: { 403: ["FORBIDDEN"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/admin/frozen-sessions",
    operationId: "listFrozenSessions",
    tag: "Admin",
    summary: "List the sessions frozen because their requester was disabled",
    description:
      "Private sessions that take no further input because the person who asked for them was disabled, longest frozen first, at most 200. `total` counts them all. A row has identifiers, state, times and the open pull requests by number and link, never a title or other text of the session. Owners and admins. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListFrozenSessionsResponse",
      description: "The frozen sessions, longest frozen first.",
      example: {
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            agent_id: null,
            departed_user_id: EXAMPLE_USER_ID,
            status: "idle",
            admission_state: "active",
            revision: 4,
            created_at: "2026-10-11T00:00:00.000Z",
            frozen_at: "2026-10-12T00:00:00.000Z",
            open_pull_requests: [
              { number: 7, url: "https://github.com/acme/app/pull/7" },
            ],
          },
        ],
        total: 1,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/departed-requester-sessions",
    operationId: "listDepartedRequesterSessions",
    tag: "Agents",
    summary: "Sessions that go on without the person who asked for them",
    description:
      "The agent's open sessions whose requester is no longer a live member of the workspace, newest first, at most 200; `total` counts them all. Only sessions the caller may read are listed, so a private session of a departed member is not. Owners, admins and the agent's admins (`agent.manage` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListDepartedRequesterSessionsResponse",
      example: {
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            created_at: "2026-10-11T00:00:00.000Z",
            departed_user: { id: EXAMPLE_USER_ID, display_name: "Dana" },
          },
        ],
        total: 1,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/linked-accounts/slack/start",
    operationId: "startSlackLink",
    tag: "Linked accounts",
    summary: "Start linking the caller's Slack account",
    description:
      "Returns Slack's consent URL and sets a one-time state cookie for the callback, valid ten minutes. Scopes are `openid profile`; no email is requested. The consent is for the workspace's link app; a workspace without one gets it made now with its App Configuration Token (once: concurrent starts share it), unless the installation names a fallback OIDC app. Refused with 409 when the workspace has no verified Slack install, or nothing to link with. API keys are refused.",
    auth: "session",
    success: { status: 200, schema: "StartSlackLinkResponse" },
    errors: [401, 403, 409, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "SLACK_LINK_NOT_CONFIGURED",
        "SLACK_APP_CREATING",
        "REVISION_CONFLICT",
      ],
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/slack/callback",
    operationId: "slackLinkCallback",
    tag: "Linked accounts",
    summary: "Finish linking with the code Slack returned",
    description:
      "Spends the state cookie, exchanges the code and verifies the id_token, then links the Slack account to the caller and writes a `link_account` receipt. Refused when the account's Slack team is not installed for the workspace, when the account is linked to someone else (never overwritten), or when the caller already linked another account in that team. API keys are refused.",
    auth: "session",
    body: "SlackLinkCallbackRequest",
    success: { status: 201, schema: "SlackLinkCallbackResponse" },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "LINK_TEAM_MISMATCH",
        "LINK_TAKEN",
        "LINK_EXISTS",
      ],
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/github/start",
    operationId: "startGitHubLink",
    tag: "Linked accounts",
    summary: "Start linking the caller's GitHub account",
    description:
      "Returns GitHub's consent URL for the workspace's author GitHub App (its user authorization, not a separate OAuth App) and sets a one-time state cookie for the callback, valid ten minutes. Refused with 409 `GITHUB_LINK_NOT_CONFIGURED` (`reason_code` `github_oauth_unset`) until an admin has registered the author App, GitHub has given its client id, its client secret is set and the console has an origin to be called back on. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "StartGitHubLinkResponse",
      description:
        "Where to send the browser; the state cookie is set on this answer.",
      example: {
        authorize_url:
          "https://github.com/login/oauth/authorize?client_id=Iv23liExampleClientId&redirect_uri=https%3A%2F%2Fconsole.example.com%2Fsettings%2Flinked-accounts%2Fgithub&state=3q2-7wE&allow_signup=false",
        expires_at: "2026-10-30T09:10:00Z",
      },
    },
    errors: [401, 403, 409, 503],
    errorCodes: { 409: ["GITHUB_LINK_NOT_CONFIGURED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/github/callback",
    operationId: "githubLinkCallback",
    tag: "Linked accounts",
    summary: "Finish linking with the code GitHub returned",
    description:
      "Spends the state cookie, exchanges the code for a user token, reads `GET /user` once for the account's numeric id and login, and drops the token: nothing of it is kept. Links that account to the caller (`external_tenant` `github.com`) and writes a `link_account` receipt. From then on the commits of sessions the caller starts name them as co-author, `Co-authored-by: <login> <id+login@users.noreply.github.com>`. A spent, expired or someone else's state, or a code GitHub refuses, is 400. Refused when the GitHub account is linked to someone else (never overwritten) or the caller already linked a GitHub account. API keys are refused.",
    auth: "session",
    body: "GitHubLinkCallbackRequest",
    requestExample: { code: "<code-from-github>", state: "3q2-7wE" },
    success: {
      status: 201,
      schema: "GitHubLinkCallbackResponse",
      description: "Linked; the account and the receipt.",
      example: {
        linked_account: {
          id: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
          user_id: EXAMPLE_USER_ID,
          provider: "github",
          external_tenant: "github.com",
          external_user_id: "583231",
          external_tenant_name: "GitHub",
          external_user_name: "octocat",
          status: "active",
          verified_at: "2026-10-30T09:01:00Z",
          revision: 1,
          expires_at: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      409: ["GITHUB_LINK_NOT_CONFIGURED", "LINK_TAKEN", "LINK_EXISTS"],
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/linked-accounts",
    operationId: "listLinkedAccounts",
    tag: "Linked accounts",
    summary: "The caller's linked accounts that are active or stale",
    description:
      "Each item's `expires_at` is its provider token's expiry, null when no token is kept (every Slack link). `notice_team` is the Slack team whose linked accounts also get security notices by direct message, absent while the workspace's own Slack app is not installed. `linkable_providers` names the services this workspace is set up to link, so a client can offer only those. API keys are refused.",
    auth: "session",
    success: { status: 200, schema: "ListLinkedAccountsResponse" },
    errors: [401, 403, 503],
  },
  {
    method: "delete",
    path: "/v1/linked-accounts/{id}",
    operationId: "unlinkAccount",
    tag: "Linked accounts",
    summary: "Unlink one of the caller's accounts",
    description:
      "Revokes the link and writes an `unlink_account` receipt. Input from that Slack account is refused from then on, including input that was already waiting to be processed. API keys are refused.",
    auth: "session",
    success: { status: 200, schema: "ReceiptAcceptedResponse" },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents",
    operationId: "listAgents",
    tag: "Agents",
    summary: "The workspace's agents",
    description:
      "Lists the workspace's agents newest `created_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. A member lists only the agents they are inside (admins every agent, anyone else the agents they administer or whose managing team they are a live member of), and of those not a private agent they may not use, as if it did not exist (the same rule as `GET /v1/usable-agents` and a session start), each agent's row being its information (name, slug, description, managing team id and name, status, active settings id) and its `activation`. `status` is the record's state, as before (a draft never switched on is `active` too), and does not say whether the agent is switched on: `activation` does, `active` for the agents `GET /v1/agents/counts` counts in `active` and `draft` for those it counts in `draft`. `include=summary` adds to each item a `summary` of what a card shows (the version people talk to, its connection, admins, and how many of the agent's sessions the caller can see are `needs_input` and `running`, as `GET /v1/sessions` shows them, and `pending_channel_count`: how many of its private channels wait for approval while its Slack app is installed, counted only for a caller who may approve them and 0 for anyone else, `session_count`: all of the agent's sessions the caller can see, `connection_counts`: its Slack channels in use and the repositories its GitHub settings name while the switch is on, and `routine_count`: its routines not deleted), read for the whole page at once, only on the agents whose settings the caller reads (`GET /v1/agents/{id}`); the other items come without it. Without `include` the items are as before. `q` keeps the agents whose name or slug contains it, ignoring case, `ids` the agents named (at most 100; an id of no agent in the workspace is left out), `ownerless=true` the agents no one live administers now (`ownerless` true: no admin of its own, no live member of an admin team and no lead of its live managing team; workspace admins do not count), `awaiting_budget=true` the agents whose monthly budget is 0; each narrows the same order, so the cursor works as before. API keys are refused.",
    scope: "write",
    auth: "session",
    query: "ListAgentsQuery",
    success: {
      status: 200,
      schema: "ListAgentsResponse",
      description: "One page of agents.",
      example: {
        items: [{ ...EXAMPLE_AGENT, activation: "draft" }],
        next_cursor:
          "eyJjcmVhdGVkX2F0IjoiMjAyNi0xMC0xMSAwODowMDowMCswMCIsImlkIjoiOGQyYzRmMWEtNmIzZS00YTlkLWI3YzUtMmUxZjBhOWI4YzdkIn0",
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/shadow-day-results",
    operationId: "listShadowDayResults",
    tag: "Agents",
    summary: "What new agents heard in their first day",
    description:
      "Up to three agents the caller may turn speaking first off for (`binding.manage`: every agent for a workspace admin, only their own for an agent's admin; a plain member of a managing team gets none), whose first day ended less than 7 days ago and that speak first now, the latest end first. The first day is the one the agent listened in before it turned itself on: it is kept only when that pass ended it, never when a person chose the conversation switch meanwhile. For each, `judged` is the messages its judgments read from `started_at` up to, not including, `ended_at` (a judgment can read several), `would_speak` how many it would have answered and `quiet` the rest, so `judged` is always their sum. A judgment a deleted message voided is not counted. `examples` are the latest two messages it would have answered, as links with no text. Counts and examples are of the conversations the caller may view: a private channel's only while the caller is in it now. Answered for a web session only; an API key is refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ShadowDayResults",
      description: "The agents' first days, possibly none.",
      example: SHADOW_DAY_RESULTS_EXAMPLE,
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/counts",
    operationId: "countAgents",
    tag: "Agents",
    summary:
      "How many agents the workspace has, by state, and how many the caller administers",
    description:
      "`all` is how many agents GET /v1/agents lists read to the last page; `administered` is how many of them the caller administers now, directly or through a team they are a live member of; `active` is how many are `active` with an `active_settings_id`, and `draft` how many are not `archived` and have none yet; `ownerless` how many no one live administers now, the rows `ownerless=true` lists; `awaiting_budget` how many have a monthly budget of 0, the rows `awaiting_budget=true` lists; `slack_installed` how many, archived ones aside, have their Slack app installed now, a hand-made app included. Answered for the same callers as the list, over the same agents: every member counts what the list shows them, so a private agent the caller may not use is in no count. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "CountAgentsResponse",
      description: "The counts.",
      example: {
        counts: {
          all: 128,
          administered: 3,
          active: 97,
          draft: 24,
          inactive: 7,
          ownerless: 1,
          awaiting_budget: 2,
          slack_installed: 12,
        },
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/agents",
    operationId: "createAgent",
    tag: "Agents",
    summary: "Create an agent and its first card version",
    description:
      "Without `connection_id` no settings are made or activated. With it the save makes the first settings on that connection and activates them, as `PATCH /v1/agents/{id}` does; the card's `model` must be one the connection offers (`GET /v1/connections`). The agent and its card are kept when the settings are refused: `settings_save.status` is then `failed` with the reason, and the agent's `draft` holds the request until a new save. The creator administers the agent. `monthly_budget_usd` sets its monthly budget with it: only a workspace admin may send it, and from anyone else the request is 403 and no agent is made. Left out, the budget is 0 and the agent runs for no one until an admin sets one (`PUT /v1/agents/{id}/budget-limit`). `managing_team_id` is required (400 BAD_REQUEST with a `details.issues` entry at `managing_team_id` when absent): an admin names any live team (404 when there is none by that id), anyone else only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`). A slug already used in the workspace answers 409 ALREADY_EXISTS. A team with no active member answers 409 LAST_AGENT_ADMIN (`details.agent_ids` empty): its members would be the agent's admins, and there would be none. API keys are refused. The body is at most 320 KiB for a console session of a workspace admin, so `card.agents_md` can reach its 256 KiB, and the usual 64 KiB for a member's console session (413 beyond it). An API key gets 403 `web_session_required` whatever the size.",
    auth: "session",
    body: "CreateAgentRequest",
    success: { status: 201, schema: "SaveAgentResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS", "LAST_AGENT_ADMIN"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}",
    operationId: "getAgent",
    tag: "Agents",
    summary: "An agent with its versions, settings history and active settings",
    description:
      "The agent's settings: its card versions, settings history and active settings. Read by the workspace's admins and by those inside the agent: its admins and the live members of its managing team. A member outside it gets 404, the answer of an id of no agent in the workspace: the agent is hidden from them. A private agent the caller may not use is 404 too, with the body of an id of no agent, whatever the caller's other rights outside it. Stored settings this build cannot read (ones a newer build stored, which the insert-only table keeps) are left out of `settings_history` and named in `unreadable_settings` by their id and `reason_code` alone (`policy_pins_unreadable` or `row_unreadable`), never their values; while they are the active settings, `active_settings` is null and `agent.active_settings_id` still names it. `standard_runtime_available` is false where the installation prepared no gVisor runtime: a worker at the `standard` isolation level then runs in the default runtime, as one at `reduced` does. `people` names those who made `settings_history`. It changes nothing.",
    auth: "session",
    success: { status: 200, schema: "AgentDetail" },
    errors: [401, 403, 404, 503],
  },
  {
    method: "patch",
    path: "/v1/agents/{id}",
    operationId: "updateAgent",
    tag: "Agents",
    summary: "Rename or describe an agent, or save its card and connection",
    description:
      "`name` and `description` change the agent itself: no version is made, and `description: null` clears it. Neither reaches a run. A `card` becomes a new version; existing versions never change, and a card equal to one the agent already has reuses it. A card or `connection_id` changes what the agent does: unless it equals what the agent runs (`settings_save.status: unchanged`, no new settings), the save makes new settings of it and activates them (`applied`). `connection_id` alone saves the card the agent runs now on that connection; without a card or connection the agent's current ones are used. Refused settings (`failed`, with their `reason`) keeps the card version and leaves the request as the agent's `draft`; a save a newer one replaced answers `superseded` and changes nothing. `security_level` (`reduced`, `standard` or `highest`) sets how strong a fence the agent's workers run inside: it changes the row only, makes no new settings version, leaves the settings id and `activation_revision` as they are, and applies from the next worker that starts, not to one already running. `reduced` and `standard` are accepted unless below the installation's lowest worker level, which is refused first with 400 and `details.reason_code` `isolation_level_below_lowest`; where the installation has prepared no standard runtime, workers start at `reduced` instead once launches read the level. `highest`, where the installation has prepared no runtime for it, is refused with 400 and `details.reason_code` `isolation_level_unavailable`; asking for the level the agent already has is never refused. A change writes an `update_agent` receipt with `security_level` and `security_level_before` in its result; saving the value already stored writes none. The body is at most 320 KiB for a console session of a workspace admin, so `card.agents_md` can reach its 256 KiB, and the usual 64 KiB for a member's console session (413 beyond it). An API key gets 403 `web_session_required` whatever the size. `docker_policy` (`repository` or `blocked`) says whether the agent's workers may be given Docker: `repository`, the default, leaves it to the attached repository's file, and `blocked` is the admin's refusal, which always wins; no value turns Docker on by itself. Nothing reads the value yet when a worker starts, so for now it changes no behavior. It changes the row only, makes no new settings version, and a change writes an `update_agent` receipt with `docker_policy` and `docker_policy_before` in its result; saving the value already stored writes none. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    body: "UpdateAgentRequest",
    success: { status: 200, schema: "SaveAgentResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/agents/{id}",
    operationId: "deleteAgent",
    tag: "Agents",
    summary: "Delete an agent",
    description:
      "The agent starts no new session from then on, on the web, the API or Slack. In the same transaction its Slack app identities, its channel bindings and the API keys made for it are revoked, and its sessions are stopped: a running turn ends `failed` and a queued one `cancelled`, both with `terminal_reason` `agent_deleted`, and open approvals and questions are cancelled with that `closed_reason`. Its Slack app stays in Slack, cut off from Werft: call `deleteSlackApp` before this to delete the app too, along with what came from Slack through it. Its sessions stay readable, with the agent's name, and take no message, continued turn, resume, `start_fresh`, `retry_restore` or fork: 403 with `details.reason_code` `agent_deleted`. Writing to GitHub from them (a push, a pull request, a comment, a review, a merge or a workflow run) is refused the same way, a push approved before the deletion included. Their title and sharing can still change. From then on every `/v1/agents/{id}` route answers 404 for it, a second delete included, and lists and counts leave it out; its slug is free for a new agent. The row is kept. Admins and the agent's admins; API keys are refused. Writes a `delete_agent` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteAgentResponse",
      description: "`receipt_id` names its `delete_agent` receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/settings",
    operationId: "saveAgentSettings",
    tag: "Agents",
    summary: "Save a version's settings on a provider connection",
    description:
      "The settings id is a hash of the card, the connection and the resolved runtime settings; saving the same content again returns the stored settings with `created: false`. A model the connection does not offer, or a connection that is not enabled, answers 422. `repository_id` names the catalog repository the settings pin, optional: 422 when the catalog has no such repository. Slack sessions and API sessions that send no `repository_id` start on it only while the agent has no GitHub settings; an agent with settings starts them without a repository. A request carrying `github` for an agent that already has GitHub settings answers 409 ALREADY_EXISTS with `reason_code: github_settings_exist`: those are saved with `PUT /v1/agents/{id}/github/settings`. A request without `github` for an agent without GitHub settings carries the active settings' pin; while the active settings are ones this build cannot read, it answers 409 RELEASE_SPEC_UNAVAILABLE with `details.reason_code` `release_unreadable` and the active `release_id`. This call approves and activates nothing.",
    auth: "session",
    body: "SaveAgentSettingsRequest",
    success: { status: 200, schema: "SaveAgentSettingsResponse" },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: { 409: ["ALREADY_EXISTS", "RELEASE_SPEC_UNAVAILABLE"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/activate",
    operationId: "activateAgent",
    tag: "Agents",
    summary: "Point the agent at saved settings (compare-and-swap)",
    description:
      "`expected_revision` is the agent's current `activation_revision` (-1 before the first activation); a stale one answers 409 REVISION_CONFLICT. Sending the same activation again is a no-op with a null `receipt_id`. Settings whose connection is disabled or whose model left the connection's list answer 409 RELEASE_SPEC_UNAVAILABLE and have to be saved again, and so do ones made by a runtime this release no longer runs (`details.reason_code` `connection_missing`, even when a connection of a current kind took its id since); stored settings of this agent that this build cannot read answer it with `details.reason_code` `release_unreadable` (such settings of another agent answer 404). Sessions already pinned keep their settings.",
    auth: "session",
    body: "ActivateAgentRequest",
    success: { status: 200, schema: "ActivateAgentResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT", "RELEASE_SPEC_UNAVAILABLE"],
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/mcp-servers",
    operationId: "listWorkspaceMcpServers",
    tag: "Workspace settings",
    summary: "The workspace's own remote MCP servers",
    description:
      "Admins signed in to the console; never an API key. Each server's agents call it under one external account: `connection.connected_by` is the console user who connected it, and the remote service records the calls under the account they signed in with (or the token they put in). No token or client secret is ever returned; `bearer.last4` is the end of a static token.",
    auth: "session",
    success: {
      status: 200,
      schema: "WorkspaceMcpServerList",
      description: "The servers, by name.",
      example: {
        items: [
          {
            ...EXAMPLE_WORKSPACE_MCP_SERVER,
            agents: [{ id: EXAMPLE_AGENT_ID, name: "Release helper" }],
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/discover",
    operationId: "discoverWorkspaceMcpServer",
    tag: "Workspace settings",
    summary: "Read what a remote MCP server asks for before registering it",
    description: `${WORKSPACE_MCP_MANAGERS} Sends the server an unauthenticated \`initialize\` and follows its protected resource metadata to the authorization server's. \`oauth\` null: the server asks for no OAuth, register it with a static token. \`acknowledge_private\` and the address rules are registration's: nothing is sent to a server on the internal network before a manager acknowledges it. A name that does not resolve or a server that does not answer is 503 \`mcp_unreachable\`. Writes nothing.`,
    auth: "session",
    body: "DiscoverWorkspaceMcpServerRequest",
    requestExample: { url: "https://mcp.example.com/v1/mcp" },
    success: {
      status: 200,
      schema: "DiscoverWorkspaceMcpServerResponse",
      description:
        "The URL as it would be registered, and the OAuth the server asks for.",
      example: {
        url: "https://mcp.example.com/v1/mcp",
        oauth: {
          issuer: "https://auth.example.com",
          scopes_supported: ["read:issues", "write:issues", "offline_access"],
          default_scope: "read:issues write:issues offline_access",
          dcr_supported: true,
        },
      },
    },
    errors: [400, 401, 403, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers",
    operationId: "createWorkspaceMcpServer",
    tag: "Workspace settings",
    summary: "Register a remote MCP server for the workspace",
    description: `${WORKSPACE_MCP_MANAGERS} \`auth_kind: oauth\` pins what discovery finds; connect it with the OAuth start and callback. \`auth_kind: bearer\` stores the token, connects it under the caller and reads the server's tools. \`auth_kind: none\` stores nothing, connects it under no one and reads the tools without a credential; its calls carry no credential, and a token, OAuth client, sign-in or disconnect asked of it answers 400 \`no_credential\`. \`accepted_auth_kinds\`, with \`bearer\` or \`oauth\`, names the kinds a connection to the server may sign in with: it must name \`auth_kind\` (400 \`accepted_auth_kinds_invalid\`), and with \`oauth\` beside a token the server's OAuth metadata is read and pinned at its default scope (400 \`oauth_unavailable\` when it publishes none). Left out, the server takes \`auth_kind\` alone. The name is the tool prefix \`mcp__<name>__\`: one taken by the installation catalog or by another server of this workspace answers 409 ALREADY_EXISTS, and \`github\` and \`browser\` are reserved. Before anything is sent to it, whatever it signs in with, the URL's name is resolved and every address judged as a model connection's endpoint is: https with a named host, not an address (400 \`url_insecure\`, \`url_invalid\`); metadata, loopback, link-local, multicast, reserved and unspecified addresses, the installation's own hosts, and public and private answers mixed are 400 \`address_not_allowed\`. A server on the internal network (every address private) is registered as \`private\` only with \`acknowledge_private: true\`, else 400 \`private_address_unacknowledged\`; only it may be plain http. For a public server, metadata or an authorization server it names at another origin is reached only over https at public addresses. 503 \`installation_hosts_unavailable\` for a private server, and \`installation_hosts_pending\` for a public one, when the installation's own addresses cannot be told just then: a public address may be one of them. Writes a \`create_workspace_mcp_server\` receipt with the \`network\` (and \`acknowledged_private\` for a private one), never the token.`,
    auth: "session",
    body: "CreateWorkspaceMcpServerRequest",
    requestExample: {
      name: "tracker",
      url: "https://mcp.example.com/v1/mcp",
      auth_kind: "oauth",
    },
    success: {
      status: 201,
      schema: "WorkspaceMcpServer",
      description:
        "The registered server: an OAuth one not yet connected, a static-token one connected under the caller.",
      example: {
        ...EXAMPLE_WORKSPACE_MCP_SERVER,
        connection: {
          state: "none",
          reauth_reason: null,
          connected_by: null,
          connected_at: null,
          granted_scope: null,
          access_expires_at: null,
        },
        tools: [],
        tools_read_at: null,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspace/mcp-servers/{id}",
    operationId: "deleteWorkspaceMcpServer",
    tag: "Workspace settings",
    summary: "Delete a workspace MCP server",
    description: `${WORKSPACE_MCP_MANAGERS} Drops the server, its connection and every secret of it, then asks the authorization server to revoke the token (best effort). Writes a \`delete_workspace_mcp_server\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteWorkspaceMcpServerResponse",
      description: "The id of the server that is gone.",
      example: { id: EXAMPLE_WORKSPACE_MCP_SERVER_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/api-connections",
    operationId: "createApiConnection",
    tag: "Workspace settings",
    summary: "Register an API connection",
    description:
      "Workspace administrators can register exact HTTPS hosts and a port for each host. The port defaults to 443. Register each field as a Bearer credential or a named request header. Any specified stand-in length must leave at least 14 characters after its prefix. Every agent uses the connection once it has a key, and its hosts are open to requests that carry that key. The key goes with the `methods` and `path_patterns` named. With neither, it goes with requests that read (GET, HEAD, OPTIONS) and with whatever else an allowed address opens at the same host and port. With a `value` for every field the key is saved along with it, or nothing is. A host Werft attaches its own credentials to (a model connection not allowed apart, a repository's Git host, a GitHub Enterprise Server's API, the object store, an MCP server or a package registry) is refused with `credential_route_host`. This writes a create_api_connection receipt, and a set_api_connection_key one with a key.",
    auth: "session",
    body: "CreateApiConnectionRequest",
    requestExample: {
      name: "Metrics API",
      hosts: [{ host: "metrics.example.com" }],
      fields: [{ field_no: 1, env_name: "METRICS_TOKEN", placement: "bearer" }],
    },
    success: {
      status: 201,
      schema: "CreateApiConnectionResponse",
      description: "The ID of the registered connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/api-connections/{id}/key",
    operationId: "putApiConnectionKey",
    tag: "Workspace settings",
    summary: "Set or replace a connection's key",
    description:
      "Workspace administrators can set the workspace connection's key. Supply a printable ASCII value of at least eight bytes for every registered field. A saved value is never returned, not even in part. Each successful save creates a new version and writes a set_api_connection_key receipt.",
    auth: "session",
    body: "PutApiConnectionKeyRequest",
    requestExample: {
      fields: [{ field_no: 1, value: "example-value-0000" }],
    },
    success: {
      status: 200,
      schema: "PutApiConnectionKeyResponse",
      description: "The saved version.",
      example: { version: 1 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/workspace/api-connections/{id}",
    operationId: "updateApiConnection",
    tag: "Workspace settings",
    summary: "Change which requests an API connection's key goes with",
    description:
      "Workspace administrators can change which requests the workspace connection's key goes with, without saving the key again. `methods` and `path_patterns` replace both saved values and mean what they mean for a new connection: `path_patterns` left out removes the saved ones. The change applies from the next request. This writes an update_api_connection receipt with the values before and after, unless nothing changes.",
    auth: "session",
    body: "UpdateApiConnectionRequest",
    requestExample: { methods: ["GET", "HEAD", "OPTIONS", "POST"] },
    success: {
      status: 200,
      schema: "UpdateApiConnectionResponse",
      description: "The ID of the connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspace/api-connections/{id}",
    operationId: "deleteApiConnection",
    tag: "Workspace settings",
    summary: "Delete an API connection",
    description:
      "Workspace administrators can delete a workspace connection with its key. No agent's session gets it from its next request, and its hosts close unless they are allowed apart. This writes a delete_api_connection receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteApiConnectionResponse",
      description: "The ID of the connection that is gone.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/api-connections",
    operationId: "listApiConnections",
    tag: "Workspace settings",
    summary: "List API connections",
    description:
      "Workspace administrators can list the workspace's connections: their hosts, their fields, which requests the key goes with (`methods`, `path_patterns` and `follows_allowed`), whether a key is saved (`has_key`), who last changed them, the UTC date a key last went out, the agents it went out for in the last 7 days (`used_by`) and the agents that use their own connection in its place (`replaced_by`). `closes_on_delete` says which addresses a delete would close. On a host, it is true when the address closes for every agent there is now, or, while there is none, for agents made later. When it closes for some agents only, `stays_open_to` names those it stays open to. When it closes for none there is now but for those made later, `closes_to_new_agents` is true. Agents made later are judged by the defaults they are made with (GitHub on, public web read off). On an agent of `replaced_by`, `closes_on_delete` lists the addresses where only this connection opens some of the requests the agent's own key goes with. An address marked `unused` takes no key of a connection, since Werft attaches its own credentials there; when that holds for some agents only, `unused_for` names them. No key or part of a key is returned.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListApiConnectionsResponse",
      description: "The connections, by name.",
      example: {
        connections: [
          {
            id: "019a0000-0000-7000-8000-0000000000c1",
            name: "METRICS_TOKEN",
            hosts: [
              {
                host: "metrics.example.com",
                port: 443,
                closes_on_delete: true,
              },
            ],
            fields: [
              {
                field_no: 1,
                env_name: "METRICS_TOKEN",
                env_name_usable: true,
                placement: "bearer",
                param_name: null,
              },
            ],
            opens_hosts: true,
            methods: ["GET", "HEAD", "OPTIONS"],
            path_patterns: [],
            follows_allowed: true,
            has_key: true,
            updated_at: "2026-01-01T00:00:00.000Z",
            updated_by: "019a0000-0000-7000-8000-0000000000a1",
            updated_by_name: "Kim Minji",
            last_used_on: "2026-12-20",
            used_by: [{ agent_id: EXAMPLE_AGENT_ID, name: "Release helper" }],
            replaced_by: [],
          },
        ],
      },
    },
    errors: [401, 403, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/api-connections",
    operationId: "listAgentApiConnections",
    tag: "Agents",
    summary: "List an agent's API connections",
    description:
      "Agent administrators can list the agent's own connections and the workspace's. A workspace connection that shares a variable name with one of the agent's is marked overridden: the agent's sessions do not use it. Each address says in `open` whether the agent's requests can carry the connection's key to it as the settings stand, never without a saved key (`has_key`), and in `closes_on_delete` whether deleting the connection would close it to the agent. `last_used_on` is the UTC date the key last went out for this agent. An address marked `unused` takes no key of a connection, since Werft attaches its own credentials there. No key or part of a key is returned.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAgentApiConnectionsResponse",
      description: "The connections, by name.",
      example: {
        connections: [
          {
            id: "019a0000-0000-7000-8000-0000000000c2",
            name: "METRICS_TOKEN",
            hosts: [
              {
                host: "metrics.example.com",
                port: 443,
                closes_on_delete: false,
                open: false,
              },
            ],
            fields: [
              {
                field_no: 1,
                env_name: "METRICS_TOKEN",
                env_name_usable: true,
                placement: "bearer",
                param_name: null,
              },
            ],
            opens_hosts: false,
            methods: ["GET", "HEAD", "OPTIONS"],
            path_patterns: [],
            follows_allowed: true,
            has_key: true,
            updated_at: "2026-01-01T00:00:00.000Z",
            updated_by: "019a0000-0000-7000-8000-0000000000a1",
            updated_by_name: "Kim Minji",
            last_used_on: null,
            level: "agent",
            overridden: false,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/api-connections",
    operationId: "createAgentApiConnection",
    tag: "Agents",
    summary: "Register an API connection for an agent",
    description:
      "Agent administrators can register a connection only this agent uses. It replaces a workspace connection of the same variable name, with its own key, hosts and placement. When an agent administrator registers it, it opens no address: the key goes only with requests that an allowed address, or the workspace connection it replaces, opens at the same host and port. `methods` and `path_patterns` can limit it further. With a `value` for every field the key is saved along with it, or nothing is. A host Werft attaches its own credentials to (a model connection not allowed apart, a repository's Git host, a GitHub Enterprise Server's API, the object store, an MCP server or a package registry) is refused with `credential_route_host`. This writes a create_api_connection receipt, and a set_api_connection_key one with a key.",
    auth: "session",
    body: "CreateApiConnectionRequest",
    requestExample: {
      name: "METRICS_TOKEN",
      hosts: [{ host: "metrics.example.com" }],
      fields: [{ field_no: 1, env_name: "METRICS_TOKEN", placement: "bearer" }],
    },
    success: {
      status: 201,
      schema: "CreateApiConnectionResponse",
      description: "The ID of the registered connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c2" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/api-connections/{connection_id}/key",
    operationId: "putAgentApiConnectionKey",
    tag: "Agents",
    summary: "Set or replace the key of an agent's connection",
    description:
      "Agent administrators can set the key of the agent's own connection. The connection's hosts stay as they were registered. This writes a set_api_connection_key receipt.",
    auth: "session",
    body: "PutApiConnectionKeyRequest",
    requestExample: {
      fields: [{ field_no: 1, value: "example-value-0000" }],
    },
    success: {
      status: 200,
      schema: "PutApiConnectionKeyResponse",
      description: "The saved version.",
      example: { version: 1 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/agents/{id}/api-connections/{connection_id}",
    operationId: "deleteAgentApiConnection",
    tag: "Agents",
    summary: "Delete an agent's API connection",
    description:
      "Agent administrators can delete the agent's own connection with its key. A workspace connection of the same variable name applies again from the next request. This writes a delete_api_connection receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteApiConnectionResponse",
      description: "The ID of the connection that is gone.",
      example: { id: "019a0000-0000-7000-8000-0000000000c2" },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/egress-destinations",
    operationId: "listEgressDestinations",
    tag: "Workspace settings",
    summary: "Network access: the workspace's allowed addresses",
    description: `${EGRESS_DESTINATION_MANAGERS} The host:port addresses the workspace's agents may reach without a credential, for the whole workspace (\`agent_id\` null) or one agent. \`source\` \`env_import\` marks one an earlier release carried once from the installation's old forward allow lists, which nothing reads now: removing it here closes it. A row allowed for some requests only names them in \`methods\` (null: every method) and \`path_patterns\` (none: every path); a host:port may have several rows, and a request passes when one of them allows it.`,
    auth: "session",
    success: {
      status: 200,
      schema: "EgressDestinationList",
      description:
        "The allowed addresses: the whole workspace's first, then by agent, host and port, the rows of one host:port in the order they were added.",
      example: { items: [EXAMPLE_EGRESS_DESTINATION] },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-destinations",
    operationId: "listAgentEgressDestinations",
    tag: "Agents",
    summary: "Network access: the allowed addresses that apply to the agent",
    description:
      "The allowed addresses the agent may reach without a credential: the whole workspace's (`agent_id` null) and the agent's own, in the order the workspace's list uses. Read only; owners and admins change them on the workspace's list. Owners, admins and the agent's admins (`egress_destination.read`) signed in to the console as a person; anyone else, and any API key, is 403. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "EgressDestinationList",
      description: "The addresses that apply to the agent.",
      example: { items: [EXAMPLE_EGRESS_DESTINATION] },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspace/egress-accesses",
    operationId: "listWorkspaceEgressAccesses",
    tag: "Workspace settings",
    summary: "Network access: the addresses the workspace's sessions reached",
    description: `The addresses the workspace's sessions' engines were allowed to reach, one line per agent, route, route reference, host, port and network: \`agent_id\` (null for sessions without an agent), \`first_on\` and \`last_on\` (the UTC dates it was first and last reached), \`turns\` (the turns that reached it; a way out outside a turn counts none) and the \`connections\` and byte totals. The latest date first, then by host and port. ${EGRESS_ACCESS_ROUTES_NOTE} Owners and admins (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressAccessesQuery",
    success: {
      status: 200,
      schema: "ListEgressAccessSummariesResponse",
      description: "A page of the addresses the workspace's sessions reached.",
      example: { items: [EXAMPLE_EGRESS_ACCESS_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-accesses",
    operationId: "listAgentEgressAccesses",
    tag: "Agents",
    summary: "Network access: the addresses the agent's sessions reached",
    description: `The addresses the agent's sessions' engines were allowed to reach, as GET /v1/workspace/egress-accesses lists them for this agent. ${SINCE_PRESENT_TEAM} ${EGRESS_ACCESS_ROUTES_NOTE} Owners, admins and the agent's admins (\`egress_access.read\` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressAccessesQuery",
    success: {
      status: 200,
      schema: "ListEgressAccessSummariesResponse",
      description: "A page of the addresses the agent's sessions reached.",
      example: { items: [EXAMPLE_EGRESS_ACCESS_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspace/egress-requests",
    operationId: "listWorkspaceEgressRequests",
    tag: "Workspace settings",
    summary: "Network access: the requests sent to API connections' addresses",
    description: `One line per request the egress proxy sent to an API connection's address, the latest first: who asked for the turn, whose key went out (\`key_level\`), the method, host and path (every query value masked), and, once the proxy tells it, the status, byte counts and \`end_reason\`. A session's own requests to GitHub's API are listed too, with no connection and, where the GitHub App's token went out, \`identity\` \`github_app\`. No line holds a key, a header or a body. A line is listed only to someone who may view its session; the requests of the other sessions are told on the first page as \`unseen\`, one total per connection and address (\`requests\`, \`failed\`, and \`last_used_on\`, a UTC date). Filter by \`connection_id\`, \`key_level\` or \`requester_id\`; with \`requester_id\` there is no \`unseen\`. The first page also names in \`requesters\` the people behind the lines the caller may view. Owners and admins (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressRequestsQuery",
    success: {
      status: 200,
      schema: "ListEgressRequestsResponse",
      description: "A page of the workspace's requests.",
      example: { items: [EXAMPLE_EGRESS_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-requests",
    operationId: "listAgentEgressRequests",
    tag: "Agents",
    summary:
      "Network access: the agent's requests to API connections' addresses",
    description: `The agent's requests, as GET /v1/workspace/egress-requests lists them. ${SINCE_PRESENT_TEAM} Owners, admins and the agent's admins (\`egress_access.read\` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressRequestsQuery",
    success: {
      status: 200,
      schema: "ListEgressRequestsResponse",
      description: "A page of the agent's requests.",
      example: { items: [EXAMPLE_EGRESS_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspace/egress-requests/file",
    operationId: "downloadWorkspaceEgressRequests",
    tag: "Workspace settings",
    summary: "Network access: download the requests to API connections as CSV",
    description: `Every line \`GET /v1/workspace/egress-requests\` lists for the same filters, the latest first. ${EGRESS_REQUEST_FILE} Owners and admins (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. It changes nothing.`,
    auth: "session",
    query: "EgressRequestFileQuery",
    success: { status: 200, download: "text/csv", description: "The file." },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-requests/file",
    operationId: "downloadAgentEgressRequests",
    tag: "Agents",
    summary:
      "Network access: download the agent's requests to API connections as CSV",
    description: `Every line \`GET /v1/agents/{id}/egress-requests\` lists for the same filters, the latest first. ${EGRESS_REQUEST_FILE} Owners, admins and the agent's admins (\`egress_access.read\` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. It changes nothing.`,
    auth: "session",
    query: "EgressRequestFileQuery",
    success: { status: 200, download: "text/csv", description: "The file." },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspace/egress-denials",
    operationId: "listWorkspaceEgressDenials",
    tag: "Workspace settings",
    summary: "Network access: the destinations the egress proxy refused",
    description: `The host and port the egress proxy refused the workspace's sessions because they are not allowed, one line per agent, host and port: \`agent_id\` (null for sessions without an agent), \`first_denied_at\`, \`last_denied_at\` and \`denied_turns\`, the recorded turns it was refused in (each turn and destination counts once, however often within it; the same attempt refused the same destination again within 5 seconds of the proxy's earlier answer is recorded once, so \`denied_turns\` and \`last_denied_at\` go by what was recorded). ${EGRESS_DENIAL_LINES} Owners and admins (\`egress_denial.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressDenialSummariesQuery",
    success: {
      status: 200,
      schema: "ListEgressDenialSummariesResponse",
      description: "A page of the workspace's refused destinations.",
      example: { items: [EXAMPLE_EGRESS_DENIAL_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-denials",
    operationId: "listAgentEgressDenials",
    tag: "Agents",
    summary:
      "Network access: the destinations the egress proxy refused the agent",
    description: `The host and port the egress proxy refused the agent's sessions because they are not allowed, one line per host and port, as GET /v1/workspace/egress-denials lists them for this agent. ${SINCE_PRESENT_TEAM} ${EGRESS_DENIAL_LINES} Owners, admins and the agent's admins (\`egress_denial.read\` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: "ListEgressDenialSummariesQuery",
    success: {
      status: 200,
      schema: "ListEgressDenialSummariesResponse",
      description: "A page of the agent's refused destinations.",
      example: { items: [EXAMPLE_EGRESS_DENIAL_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/egress-destinations",
    operationId: "createEgressDestination",
    tag: "Workspace settings",
    summary: "Network access: add an allowed address",
    description: `${EGRESS_DESTINATION_MANAGERS} \`host\` is one exact name or IP address, or \`*.\` and a name of two labels or more (\`*.example.com\`): every name under that name at any depth, not the name itself. \`*\` alone, a name of one label after \`*.\` (\`*.com\`), a \`*\` anywhere else (\`docs.*.com\`, \`cdn*.example.com\`, \`*.*.example.com\`), a scheme, path, port or zone id is 400 \`host_invalid\`. A wildcard is saved as \`public\` without a lookup: the egress proxy resolves each name it opens and refuses a non-public answer, and a credential route or package download host under it keeps taking its own requests first. A request is allowed when a row for its exact host or a wildcard above it allows it, and the access record names the wildcard in \`allowed_by\`. \`port\` defaults to 443. \`agent_id\` left out or null allows the address for the whole workspace, otherwise for that agent only; an id that is no agent of this workspace is 404 \`agent_not_found\`. An address a credential is carried to for the workspace (a model connection's endpoint, a repository's Git host, a workspace MCP server, a public package registry, GitHub Packages, the object store) is saved with \`notice\` \`credential_route\`: the credential route keeps serving it, with its checks. Only a model connection's endpoint that no other route holds also opens directly for the session's own calls with its own key, and is listed with \`direct_calls\`; those calls are not counted in the session's usage or cost. A row for that exact host opens it beside a wildcard above it, only as far as the exact host's rows allow. One of the installation's package download hosts (\`packages_redirect_hosts\`; the same host at the same port, case, a trailing dot and IPv6 brackets aside) is 400 \`packages_redirect_host\`: only the packages route follows a redirect there. An address allowed before it became one stays. The trace collector's host, on any port, is 400 \`trace_collector_host\`: workers send spans through the installation. The name is resolved and every address judged as a model connection's endpoint is: metadata, loopback, link-local, multicast, reserved and unspecified addresses, the installation's own hosts, and public and private answers mixed are 400 \`address_not_allowed\`, whatever is acknowledged. An IP address on the internal network is added as \`private\` only with \`acknowledge_private: true\`, else 400 \`private_address_unacknowledged\`; \`acknowledge_private\` applies to IP addresses alone. A name that resolves to a private address is 400 \`resolves_to_private\`, acknowledged or not: write a private destination as its IP address. A name that does not resolve is 503 \`unreachable\`; 503 \`installation_hosts_unavailable\` or \`installation_hosts_pending\` when the installation's own addresses cannot be told just then. \`methods\` (one or more of GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS; left out or null: read only, GET, HEAD and OPTIONS; all seven: every method, stored as null) and \`path_patterns\` (regular expressions matched anywhere in the path, so anchor with \`^\`; none: every path) allow the address for those requests only, as its own row beside any other row of the same host:port: a request passes when one row allows it, and a method override header counts as a method of its own. The egress proxy reads the HTTPS of such an address request by request, under a certificate of the workspace's certificate authority for inspected HTTPS, and refuses a websocket or any other connection upgrade there; an address written as an IP address cannot be read that way, so its HTTPS is refused. A pattern is of the kind the proxy runs in one pass: no lookaround, backreference, lazy quantifier or named group, at most 512 characters, a repeat count of 100 and 1,000 compiled states, else 400 \`path_pattern_invalid\` with \`index\`, \`problem\` (\`syntax\`, \`too_long\`, \`repeat_too_large\`, \`too_complex\`) and \`at\` in \`details\`. One row's patterns take 2,000 bytes together at most, each counted as its UTF-8 bytes and 4 more, else 400 \`path_patterns_too_long\`; split them over more rows. On an address with a pattern, a path holding a dot segment, an empty segment, a backslash or an encoded dot or separator is refused. A workspace may allow any number of addresses. A plain-text port such as 80 is not encrypted: what agents send there crosses the network as written. \`kind\` \`block\` shuts host:port instead, over every allow for it, for the workspace or for the agent named; the host is checked for spelling only and nothing is resolved, and \`methods\`, \`path_patterns\` or \`preset\` with it is 400 \`block_narrowed\`. A block is listed with \`kind\` \`block\` and a null \`network\`. It does not apply to requests a credential route carries (model, Git, MCP): remove that connection to stop them. An added address opens from the next new connection, at most 5 s later; connections already open are asked about again every 30 s, and one whose address's rows name other methods or paths than when it opened is closed then. Writes an \`allow_egress_destination\` receipt with the host:port, scope, network, \`private_acknowledged\`, \`methods\` and \`path_patterns\`, and \`preset\` when the body names one: the address set (\`npm\`, \`pypi\`, \`go\`, \`crates\`, \`maven\`, \`github_content\`) the console brought the row in from. It is written on the receipt only; the row is saved as any other console row, and a later release's change to the set never reaches it.`,
    auth: "session",
    body: "CreateEgressDestinationRequest",
    requestExample: { host: "api.example.com" },
    success: {
      status: 201,
      schema: "EgressDestination",
      description:
        "The allowed address: 201 when this call added it, 200 with the row as it is when the workspace already allowed that host:port for that scope with the same methods and path patterns (no receipt).",
      example: EXAMPLE_EGRESS_DESTINATION,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspace/egress-destinations/{id}",
    operationId: "deleteEgressDestination",
    tag: "Workspace settings",
    summary: "Network access: remove an allowed address",
    description: `${EGRESS_DESTINATION_MANAGERS} Deletes the row; another workspace's id is 404. It applies from the next new connection, at most 5 s later; connections already open are asked about again every 30 s. Writes a \`remove_egress_destination\` receipt with what the row was.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteEgressDestinationResponse",
      description: "The id of the allowed address that is gone.",
      example: { id: EXAMPLE_EGRESS_DESTINATION_ID, deleted: true },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/egress-ca",
    operationId: "getEgressCa",
    tag: "Workspace settings",
    summary: "Network access: the certificate authority of inspected HTTPS",
    description: `${EGRESS_DESTINATION_MANAGERS} The installation's certificate authority for inspected HTTPS: one for the whole installation, whichever workspace asks. \`items\` lists the \`current\` authority (the one that signs), then \`next\` (made by a staged rotation, signing nothing yet), then each \`retired\` one, which signs nothing and whose certificate stays among those new sessions trust until \`trusted_until\`, 24 hours after it was retired. \`items\` is empty until the first authority is made, which happens when one is first needed and never on this read. A staged rotation that has become due takes over at this read, as it does whenever a certificate is asked for; \`waiting\` is true while \`next\` is still held back by a run that started before it was made. ${EGRESS_CA_KEY_NOTE}`,
    auth: "session",
    success: {
      status: 200,
      schema: "EgressCaStatus",
      description: "The authorities and whether a rotation is waiting.",
      example: EXAMPLE_EGRESS_CA_STATUS,
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/egress-ca/rotate",
    operationId: "rotateEgressCa",
    tag: "Workspace settings",
    summary: "Network access: rotate the certificate authority",
    description: `${EGRESS_DESTINATION_MANAGERS} \`mode\` \`staged\` makes a \`next\` authority. Sessions started from then on trust both; \`next\` takes over signing once no run that started before it is still open, and the old authority's private key is deleted in the same step. While such a run stays open the rotation waits (\`waiting\`), with no time limit; a second \`staged\` call then is 409 \`rotation_pending\`. \`mode\` \`now\` puts a new authority in place at once (\`next\`, when one is waiting): the old key is deleted, and sessions already running, which do not trust the new authority, get certificate errors on inspected addresses until they are started again. Either way the old authority's public certificate stays trusted by new sessions for 24 hours, as long as a certificate it signed can live. With no authority yet, either mode makes the first. ${EGRESS_CA_KEY_NOTE} Writes a \`rotate_egress_ca\` receipt (\`create_egress_ca\` for the first) holding the ids and fingerprints of the authorities it touched and nothing else.`,
    auth: "session",
    body: "RotateEgressCaRequest",
    requestExample: { mode: "staged" },
    success: {
      status: 200,
      schema: "RotateEgressCaResponse",
      description: "The authorities as they are now, and the receipt.",
      example: { ...EXAMPLE_EGRESS_CA_STATUS, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `rotation_pending`: a staged rotation is already waiting to take over; send `mode` `now` to put it in place at once.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/image-packages",
    operationId: "listImagePackages",
    tag: "Workspace settings",
    summary: "Runtime packages: what the worker images can run",
    description:
      "The package lists this installation's worker images announced, one per list digest: the Python packages and system packages by name and version, and the commands. A worker announces its image's list digest when it claims a session, and the server keeps the list the first time it sees that digest; `reported_at` is that first time. The images serve the whole installation, so every workspace reads the same lists. Newest first; `items` is empty until a worker has handed a list in. Every member of the workspace reads it.",
    auth: "session",
    success: {
      status: 200,
      schema: "ImagePackageList",
      description: "The lists, newest first.",
      example: {
        items: [
          {
            digest: "4e6a".repeat(16),
            reported_at: "2026-12-15T09:00:00.000Z",
            packages: {
              python: { pypdf: "6.1.3", reportlab: "4.4.4" },
              system: { "poppler-utils": "25.03.0-5" },
              commands: ["git", "pdftotext"],
            },
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/egress-allow-requests",
    operationId: "createEgressAllowRequest",
    tag: "Agents",
    summary: "Network access: ask to allow an address the agent was refused",
    description: `Asks the workspace's owners and admins to allow a host:port the egress proxy refused this agent's sessions. Only an address the agent has a recorded refusal of (as GET /v1/agents/{id}/egress-denials lists it) may be asked for; else 400 \`not_denied\`. An address an allowed address of the whole workspace or of this agent already covers is 409 \`already_allowed\`. One request is open per host:port in the workspace: an ask for an address another agent asked for joins it (200, \`outcome\` \`joined\`), and the agent asking again changes nothing (200, \`already_requested\`). \`note\` is one line for the admins. ${EGRESS_RECORDED_DENIED_TURNS} Owners, admins and the agent's admins (\`egress_request.create\`) signed in to the console as a person; anyone else, and any API key, is 403. An id that is no agent of this workspace, or a deleted one, is 404. Writes a \`request_egress_destination\` receipt when it adds the agent's ask.`,
    auth: "session",
    body: "CreateEgressAllowRequest",
    requestExample: { host: "api.example.com", port: 443 },
    success: {
      status: 201,
      schema: "CreateEgressAllowRequestResponse",
      description:
        "201 with a new request; 200 when the ask joined the open one or was there already. The request carries only this agent's ask.",
      example: { outcome: "created", request: EXAMPLE_EGRESS_ALLOW_REQUEST },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `already_allowed`: an allowed address already covers it. `address_blocked`: a block row covers it, so no allow would open it until an admin removes the block.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/egress-allow-requests",
    operationId: "listAgentEgressAllowRequests",
    tag: "Agents",
    summary: "Network access: the agent's requests to allow an address",
    description: `The requests the agent asked, open, allowed, returned and cancelled (\`cancelled\`: its managing team changed while it was open), each with only this agent's ask. ${SINCE_PRESENT_TEAM} ${EGRESS_ALLOW_REQUEST_PAGE} Owners, admins and the agent's admins (\`egress_denial.read\` on the agent) signed in to the console as a person; anyone else, and any API key, is 403. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: "ListAgentEgressAllowRequestsQuery",
    success: {
      status: 200,
      schema: "ListAgentEgressAllowRequestsResponse",
      description: "A page of the agent's requests.",
      example: { items: [EXAMPLE_EGRESS_ALLOW_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/workspace/egress-allow-requests",
    operationId: "listEgressAllowRequests",
    tag: "Workspace settings",
    summary: "Network access: the requests to allow an address",
    description: `${EGRESS_DESTINATION_MANAGERS} The workspace's open requests (\`state\` \`open\`, the default) or its allowed, returned and cancelled ones (\`closed\`), with every agent's ask and \`last_returned\`, the latest earlier request for the same host:port that was returned. \`open_count\` is how many are open, whatever the page. ${EGRESS_RECORDED_DENIED_TURNS} ${EGRESS_ALLOW_REQUEST_PAGE} Reading changes nothing.`,
    auth: "session",
    query: "ListEgressAllowRequestsQuery",
    success: {
      status: 200,
      schema: "ListEgressAllowRequestsResponse",
      description: "A page of the workspace's requests.",
      example: {
        items: [EXAMPLE_EGRESS_ALLOW_REQUEST],
        next_cursor: null,
        open_count: 1,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/egress-allow-requests/{id}/decision",
    operationId: "decideEgressAllowRequest",
    tag: "Workspace settings",
    summary: "Network access: allow or return a request",
    description: `${EGRESS_DESTINATION_MANAGERS} \`allow\` with \`scope\` \`workspace\` adds one allowed address for the whole workspace; \`agent\` adds one for each agent that asked and is not archived, and is 409 \`requesters_archived\` with the request left open when every one is. \`methods\` allows it for those methods only, as POST /v1/workspace/egress-destinations does (left out or null: read only, GET, HEAD and OPTIONS; all seven: every method); a path pattern is not taken here. The address is judged now exactly as POST /v1/workspace/egress-destinations judges it, with the same 400 and 503 answers (\`packages_redirect_host\`, \`trace_collector_host\`, \`resolves_to_private\`, \`address_not_allowed\`, \`private_address_unacknowledged\` without \`acknowledge_private: true\`, \`unreachable\`, …), and a refused one leaves the request open. The allowed addresses, the request's close and its receipt commit together or not at all. \`return\` closes it with \`reason\`; the agents' admins may ask again, as a new request. Another workspace's id is 404, a request already decided 409 \`request_closed\`. Writes a \`decide_egress_request\` receipt, and an \`allow_egress_destination\` one for each address added.`,
    auth: "session",
    body: "DecideEgressAllowRequest",
    requestExample: { decision: "allow", scope: "workspace" },
    success: {
      status: 200,
      schema: "EgressAllowRequest",
      description: "The request as decided.",
      example: {
        ...EXAMPLE_EGRESS_ALLOW_REQUEST,
        state: "allowed",
        decided_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
        decided_at: "2026-12-11T04:00:00.000Z",
        scope: "workspace",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `request_closed`: it was already allowed, returned or cancelled. `requesters_archived`: `scope` `agent`, and every agent that asked is archived; allow it for the workspace or return it. `address_blocked`: a block row covers the address; remove the block first. The request stays open.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/egress-allow-requests/return-open",
    operationId: "returnOpenEgressAllowRequests",
    tag: "Workspace settings",
    summary: "Network access: return every open request",
    description: `${EGRESS_DESTINATION_MANAGERS} Returns every open request of the workspace with one \`reason\`, and no other workspace's. Writes a \`decide_egress_request\` receipt for each, marked \`all_open\`.`,
    auth: "session",
    body: "ReturnOpenEgressAllowRequests",
    requestExample: { reason: "Not needed for this release" },
    success: {
      status: 200,
      schema: "ReturnOpenEgressAllowRequestsResponse",
      description: "How many requests were returned.",
      example: { returned: 2 },
    },
    errors: [400, 401, 403, 413, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/token",
    operationId: "putWorkspaceMcpBearerToken",
    tag: "Workspace settings",
    summary: "Replace a workspace MCP server's static token",
    description: `${WORKSPACE_MCP_MANAGERS} A server that takes \`bearer\` (\`accepted_auth_kinds\`); another answers 400 \`not_bearer\`. The connection moves to the caller: agents' calls now go out under the account the new token belongs to. On a server the workspace signed in to with OAuth, that sign-in is deleted and revoked at the authorization server (best effort; the change stands when the revocation fails) and \`auth_kind\` becomes \`bearer\`. Writes a \`set_workspace_mcp_credential\` receipt, never the token.`,
    auth: "session",
    body: "PutWorkspaceMcpBearerTokenRequest",
    requestExample: { token: "example-token-not-real" },
    success: {
      status: 200,
      schema: "WorkspaceMcpServer",
      description:
        "The server, connected under the caller with the new token, its tools read again.",
      example: {
        ...EXAMPLE_WORKSPACE_MCP_SERVER,
        auth_kind: "bearer",
        accepted_auth_kinds: ["bearer"],
        redirect_uri: null,
        oauth: null,
        bearer: { last4: "real" },
        connection: {
          ...EXAMPLE_WORKSPACE_MCP_SERVER.connection,
          granted_scope: null,
          access_expires_at: null,
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/oauth-client",
    operationId: "putWorkspaceMcpOAuthClient",
    tag: "Workspace settings",
    summary: "Set the OAuth client registered by hand for a server",
    description: `${WORKSPACE_MCP_MANAGERS} For an authorization server without dynamic client registration: register a client for the server's \`redirect_uri\` there, then put its id (and secret, if it has one) here. The tokens issued to the old client go and the server needs a new sign-in; a workspace that signs in with a static token keeps its connection. Writes a \`set_workspace_mcp_credential\` receipt naming the client id, never the secret.`,
    auth: "session",
    body: "PutWorkspaceMcpOAuthClientRequest",
    requestExample: { client_id: "werft-example-client" },
    success: {
      status: 200,
      schema: "WorkspaceMcpServer",
      description: "The server with the new client, waiting for a sign-in.",
      example: {
        ...EXAMPLE_WORKSPACE_MCP_SERVER,
        oauth: {
          ...EXAMPLE_WORKSPACE_MCP_SERVER.oauth,
          client_registration: "manual",
        },
        connection: {
          state: "none",
          reauth_reason: null,
          connected_by: null,
          connected_at: null,
          granted_scope: null,
          access_expires_at: null,
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/{id}/oauth/start",
    operationId: "startWorkspaceMcpOAuth",
    tag: "Workspace settings",
    summary: "Start connecting a server with OAuth",
    description: `${WORKSPACE_MCP_MANAGERS} Registers a client by DCR when the server has none, then answers the authorization URL (PKCE S256, RFC 8707 \`resource\`) for the browser. The sign-in is bound to the caller and expires in 10 minutes; the console's callback page finishes it. Needs \`CONSOLE_ORIGIN\`. A server that does not take \`oauth\` (\`accepted_auth_kinds\`) answers 400 \`not_oauth\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartWorkspaceMcpOAuthResponse",
      description:
        "Where to send the browser, and when the sign-in stops being accepted.",
      example: {
        authorization_url:
          "https://auth.example.com/authorize?response_type=code&client_id=werft-example-client",
        expires_at: "2026-11-15T01:10:00.000Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/{id}/oauth/complete",
    operationId: "completeWorkspaceMcpOAuth",
    tag: "Workspace settings",
    summary: "Finish connecting a server with OAuth",
    description: `${WORKSPACE_MCP_MANAGERS} The console's callback page posts what the authorization server sent back. Only the person who started the sign-in may finish it, before it expires and while they still manage the workspace; \`iss\`, when sent, must be the pinned issuer. The tokens are stored, the server's tools read, and a \`connect_workspace_mcp_server\` receipt written. On a server the workspace had a static token for, the token is deleted and \`auth_kind\` becomes \`oauth\`.`,
    auth: "session",
    body: "CompleteWorkspaceMcpOAuthRequest",
    requestExample: { code: "example-code", state: "example-state" },
    success: {
      status: 200,
      schema: "WorkspaceMcpServer",
      description:
        "The server, connected under the caller's external account, with its tools.",
      example: EXAMPLE_WORKSPACE_MCP_SERVER,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/{id}/disconnect",
    operationId: "disconnectWorkspaceMcpServer",
    tag: "Workspace settings",
    summary: "Disconnect a workspace MCP server",
    description: `${WORKSPACE_MCP_MANAGERS} Deletes the stored tokens (a static token too) and asks the authorization server to revoke them (best effort; \`revoked\` null when there was nothing to revoke or no endpoint). Agents' next calls to the server are refused. Disabling the member who connected a server disconnects it too, without the revocation request. A server that takes no credential has nothing to disconnect and answers 400 \`no_credential\`. A server of an \`auth_kind\` this release does not know is left as it is and answers 400 \`auth_kind_unsupported\`. Writes a \`disconnect_workspace_mcp_server\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DisconnectWorkspaceMcpServerResponse",
      description:
        "The disconnected server, and whether the authorization server accepted the revocation.",
      example: {
        server: {
          ...EXAMPLE_WORKSPACE_MCP_SERVER,
          connection: {
            state: "none",
            reauth_reason: null,
            connected_by: null,
            connected_at: null,
            granted_scope: null,
            access_expires_at: null,
          },
        },
        revoked: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/linked-accounts/mcp-servers",
    operationId: "listPersonalMcpConnections",
    tag: "Linked accounts",
    summary: "The workspace's MCP servers with the caller's own connection",
    description: `${PERSONAL_MCP_CALLERS} The servers of the workspace that take people's own connections and that an agent the caller may use has on, with the caller's connection to each: never another person's, nor the workspace's. An admin is judged the same way. A server the caller connected stays listed when that is no longer so, with \`unusable\` saying why: its connection can then only be disconnected. \`accepted_auth_kinds\` names the ways in it takes (\`oauth\`, \`bearer\` or both) and \`connection.auth_kind\` the one the caller used. A server whose calls go without a credential, or whose \`connection_layers\` leave out \`user\`, is not listed. A connection is used in the caller's direct messages with an agent and in the sessions only they see, and nowhere else.`,
    auth: "session",
    success: {
      status: 200,
      schema: "PersonalMcpConnectionList",
      description: "The servers, each with the caller's connection.",
      example: { items: [EXAMPLE_PERSONAL_MCP_CONNECTION] },
    },
    errors: [401, 403],
  },
  {
    method: "put",
    path: "/v1/linked-accounts/mcp-servers/{id}/token",
    operationId: "putPersonalMcpBearerToken",
    tag: "Linked accounts",
    summary: "Put in the caller's own static token for a server",
    description: `${PERSONAL_MCP_SERVER} For a server whose \`accepted_auth_kinds\` names \`bearer\`; another answers 400 \`not_bearer\`, and one that takes no person's connection 400 \`layer_off\`. Replaces the caller's own token or sign-in, and no one else's, then reads the server's tools with it. Writes a \`set_workspace_mcp_credential\` receipt with \`subject\` \`user:<id>\`, never the token.`,
    auth: "session",
    body: "PutWorkspaceMcpBearerTokenRequest",
    requestExample: { token: "example-static-credential" },
    success: {
      status: 200,
      schema: "PersonalMcpConnection",
      description: "The server with the caller's connection.",
      example: {
        ...EXAMPLE_PERSONAL_MCP_CONNECTION,
        connection: {
          ...EXAMPLE_PERSONAL_MCP_CONNECTION.connection,
          auth_kind: "bearer",
          granted_scope: null,
          access_expires_at: null,
        },
        bearer_last4: "tial",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/oauth/start",
    operationId: "startPersonalMcpOAuth",
    tag: "Linked accounts",
    summary: "Start connecting the caller's own account to a server",
    description: `${PERSONAL_MCP_SERVER} As the workspace's sign-in, with the same client and \`redirect_uri\`, but for the caller's own connection: the console's callback page finishes it with POST /v1/linked-accounts/mcp-servers/{id}/oauth/complete. Bound to the caller, it expires in 10 minutes. A server that takes no OAuth answers 400 \`not_oauth\`, one that takes no person's connection 400 \`layer_off\`. Needs \`CONSOLE_ORIGIN\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartWorkspaceMcpOAuthResponse",
      description:
        "Where to send the browser, and when the sign-in stops being accepted.",
      example: {
        authorization_url:
          "https://auth.example.com/authorize?response_type=code&client_id=werft-example-client",
        expires_at: "2026-11-15T01:10:00.000Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/oauth/complete",
    operationId: "completePersonalMcpOAuth",
    tag: "Linked accounts",
    summary: "Finish connecting the caller's own account to a server",
    description: `${PERSONAL_MCP_SERVER} Only the caller's own sign-in in progress is finished, before it expires and while they are still a member; another person's, or the workspace's, answers 400 \`oauth_state_invalid\`. The tokens are stored for the caller alone and a \`connect_workspace_mcp_server\` receipt with \`subject\` \`user:<id>\` written.`,
    auth: "session",
    body: "CompleteWorkspaceMcpOAuthRequest",
    requestExample: { code: "example-code", state: "example-state" },
    success: {
      status: 200,
      schema: "PersonalMcpConnection",
      description: "The server with the caller's connection.",
      example: EXAMPLE_PERSONAL_MCP_CONNECTION,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/tools/refresh",
    operationId: "refreshPersonalMcpTools",
    tag: "Linked accounts",
    summary: "Read a server's tools again with the caller's own connection",
    description: `${PERSONAL_MCP_SERVER} Lists the server's tools with the caller's stored credential, as connecting does. The list is the caller's alone: \`tool_count\` is all of it any answer gives. A server the caller has not connected answers 400.`,
    auth: "session",
    success: {
      status: 200,
      schema: "PersonalMcpConnection",
      description: "The server with the caller's connection.",
      example: EXAMPLE_PERSONAL_MCP_CONNECTION,
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/disconnect",
    operationId: "disconnectPersonalMcpConnection",
    tag: "Linked accounts",
    summary: "Disconnect the caller's own account from a server",
    description: `${PERSONAL_MCP_SERVER} Deletes the caller's own stored tokens (a static token too) and asks the authorization server to revoke them (best effort; \`revoked\` null when there was nothing to revoke or no endpoint). No one else's connection is touched; an admin has no way to disconnect a member's, which goes when the member leaves the workspace. Writes a \`disconnect_workspace_mcp_server\` receipt with \`subject\` \`user:<id>\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DisconnectPersonalMcpConnectionResponse",
      description:
        "The server with the caller's connection gone, and whether the revocation was accepted.",
      example: {
        connection: {
          ...EXAMPLE_PERSONAL_MCP_CONNECTION,
          connection: {
            state: "none",
            auth_kind: null,
            reauth_reason: null,
            connected_at: null,
            granted_scope: null,
            access_expires_at: null,
          },
        },
        revoked: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/{id}/connect",
    operationId: "connectWorkspaceMcpServer",
    tag: "Workspace settings",
    summary: "Connect an imported MCP server",
    description: `${WORKSPACE_MCP_MANAGERS} For a server with \`unchecked: true\`, which an import made and nothing uses yet. It takes the steps of registering: the URL is judged, a private address needs \`acknowledge_private: true\` (400 \`private_address_unacknowledged\`), OAuth metadata is discovered, and the tools are read. A settings file carries no part of an address after \`?\`: a server whose \`url\` ends with a bare \`?\` needs that part as \`url_query\`, empty when there is none (400 \`address_unfinished\`), and keeps the whole address once this answers 200. With \`token\` (a server that takes \`bearer\`), or for a server with no credential, the check ends here. A server the workspace signs in to with OAuth comes back still \`unchecked\` with \`oauth\` set: continue with \`oauth/start\` and \`oauth/complete\`, which read the tools and end the check (\`oauth-client\` first without dynamic registration). One that takes a token only and got none answers 400 \`token_required\`. A server that takes no workspace connection ends the check once judged. A failure leaves the server unchecked. A server connected already answers 400 \`already_checked\`. The first tool reading drops tool choices naming tools the server does not list. Writes a \`connect_workspace_mcp_server\` receipt, never the token.`,
    auth: "session",
    body: "ConnectWorkspaceMcpServerRequest",
    requestExample: { acknowledge_private: true },
    success: {
      status: 200,
      schema: "WorkspaceMcpServer",
      description:
        "The server, connected; still `unchecked` while a sign-in is needed.",
      example: EXAMPLE_WORKSPACE_MCP_SERVER,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/mcp-servers/{id}/tools/refresh",
    operationId: "refreshWorkspaceMcpTools",
    tag: "Workspace settings",
    summary: "Read a workspace MCP server's tools again",
    description: `${WORKSPACE_MCP_MANAGERS} Lists the server's tools with its stored credential. Tools are not counted. A tool whose name cannot be an MCP tool name, or that repeats one already listed, is left out and counted in \`tools_skipped\`. A list whose names and descriptions come to more than a session carries (2 MiB) stops there, no description is dropped, and the server gets \`session_left_out: "server_too_large"\`: sessions do not get it at all. A read is given 20 seconds for every page together; one that has not reached the list's end by then stops the same way, keeps what it read, and the server gets \`session_left_out: "tools_unfinished"\` until a read ends in time. \`tools_unlistable\` names the first listed tool, left out or not, with a \`readOnlyHint\`, \`destructiveHint\`, \`idempotentHint\` or \`openWorldHint\` that is not a boolean, or with \`annotations\` that is present and not an object (\`hint\` is then \`annotations\`): a session's MCP client refuses the whole list over it, so sessions get none of the server's tools. Its name and its value as JSON are cut at 200 characters; it is null for a list sessions can read. A server not connected answers 400.`,
    auth: "session",
    success: {
      status: 200,
      schema: "WorkspaceMcpServer",
      description: "The server with the tools just read.",
      example: EXAMPLE_WORKSPACE_MCP_SERVER,
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/tools",
    operationId: "putWorkspaceMcpTools",
    tag: "Workspace settings",
    summary: "Set which of a workspace MCP server's tools agents may call",
    description: `${WORKSPACE_MCP_MANAGERS} \`tool_default\` is what a tool no admin chose for gets: \`read_only\` lets only the tools the server marks \`readOnlyHint: true\` (a tool that says nothing counts as one that writes), \`allow_all\` every tool. A server registered from this release starts \`read_only\`; one registered before keeps \`allow_all\`. \`tool_choices\` replaces every admin word for the tools last read, \`allow\` or \`block\` by tool name, and a word wins over the default; a tool the server lists later follows the default. Every name must be one of the tools last read (400 \`tool_unknown\`); of the words for tools the server no longer lists, a \`block\` stays and an \`allow\` goes, unless the workspace is not connected to the server or its list was not read to the end. ${savedSince("expected_tool_default", "expected_tool_choices")} A tool blocked now is refused at a running session's next \`tools/call\` (\`tool_not_allowed\`); a tool allowed now reaches a session that starts after the save at once and a session already running from its next turn. Writes a \`set_workspace_mcp_tools\` receipt with the default and the words before and after, and in \`dropped_allows\` the tools whose \`allow\` went that way, which the server's \`tool_allows_dropped\` names before the save; \`receipt_id\` is null when nothing changed.`,
    auth: "session",
    body: "PutWorkspaceMcpToolsRequest",
    requestExample: {
      tool_default: "read_only",
      tool_choices: { close_issue: "allow" },
      expected_tool_default: "read_only",
      expected_tool_choices: {},
    },
    success: {
      status: 200,
      schema: "PutWorkspaceMcpToolsResponse",
      description: "Saved; the server as it is now.",
      example: {
        server: EXAMPLE_WORKSPACE_MCP_SERVER,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/default-install",
    operationId: "putWorkspaceMcpDefaultInstall",
    screenPending: true,
    tag: "Workspace settings",
    summary: "Set whether new agents start with a workspace MCP server on",
    description: `${WORKSPACE_MCP_MANAGERS} \`default_install: true\` (every server's value until changed) gives an agent created from now on the server on; \`false\` creates it with the server off. An agent created while the server's connection is not active also starts with it off, whatever this says. Agents that exist keep their own choice: nothing here turns the server on or off for them. There is no limit on how many servers are on by default. Writes a \`set_workspace_mcp_default_install\` receipt with the value before and after; \`receipt_id\` is null when nothing changed.`,
    auth: "session",
    body: "PutWorkspaceMcpDefaultInstallRequest",
    requestExample: { default_install: false },
    success: {
      status: 200,
      schema: "PutWorkspaceMcpDefaultInstallResponse",
      description: "Saved; the server as it is now.",
      example: {
        server: { ...EXAMPLE_WORKSPACE_MCP_SERVER, default_install: false },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/connection-layers",
    operationId: "putWorkspaceMcpConnectionLayers",
    tag: "Workspace settings",
    summary: "Set whose connections a workspace MCP server takes",
    description: `${WORKSPACE_MCP_MANAGERS} \`connection_layers\` names \`workspace\`, \`agent\`, \`user\` (a person's own) or several of them, and replaces what the server took; a server takes all three until this is set, whatever kinds of sign-in it takes. ${savedSince("expected_connection_layers")} A layer turned off keeps no connection: its connections and their secrets are deleted, and an OAuth sign-in is revoked at the authorization server (best effort). A request that would disconnect someone answers 400 \`connections_would_disconnect\` with their number in \`details.connections\` and changes nothing until it is sent again with \`acknowledge_disconnects: true\`. With the \`workspace\` layer off, putting a token in for the workspace and starting its sign-in answer 400 \`layer_off\`. A server that takes no credential answers 400 \`no_credential\`, one of an \`auth_kind\` this release does not know 400 \`auth_kind_unsupported\`. Writes a \`set_workspace_mcp_connection_layers\` receipt with the layers before and after and the number disconnected; \`receipt_id\` is null when nothing changed.`,
    auth: "session",
    body: "PutWorkspaceMcpConnectionLayersRequest",
    requestExample: {
      connection_layers: ["workspace", "agent"],
      expected_connection_layers: ["workspace", "agent", "user"],
    },
    success: {
      status: 200,
      schema: "PutWorkspaceMcpAcceptedAuthKindsResponse",
      description: "Saved; the server as it is now.",
      example: {
        server: {
          ...EXAMPLE_WORKSPACE_MCP_SERVER,
          connection_layers: ["workspace", "agent"],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        disconnected: 0,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/mcp-servers/{id}/accepted-auth-kinds",
    operationId: "putWorkspaceMcpAcceptedAuthKinds",
    tag: "Workspace settings",
    summary: "Set the kinds of sign-in a workspace MCP server takes",
    description: `${WORKSPACE_MCP_MANAGERS} \`accepted_auth_kinds\` names \`bearer\` (a static token), \`oauth\` (a sign-in) or both, and replaces what the server took. ${savedSince("expected_accepted_auth_kinds")} Whose connection it is and how it signs in are apart: a connection signs in with one of these kinds, chosen when it is made, and one subject has one connection to a server. The server's \`auth_kind\` stays the kind of the workspace's own connection, and moves when the workspace puts in a token on a server it signed in to, or signs in to one it had a token for; the other credential is deleted then, and a replaced sign-in is revoked at the authorization server (best effort). Adding \`oauth\` to a server registered with a token reads its OAuth metadata as registration does and pins it; when that cannot be read the request is refused and the server takes what it took. Taking a kind out disconnects every connection made with it, the workspace's and any other: such a request answers 400 \`connections_would_disconnect\` with their number in \`details.connections\` and changes nothing until it is sent again with \`acknowledge_disconnects: true\`. Where the kind taken out was the workspace's, \`auth_kind\` moves to the kind that stays and the server waits for a connection. A server that takes no credential answers 400 \`no_credential\`, one of an \`auth_kind\` this release does not know 400 \`auth_kind_unsupported\`. Writes a \`set_workspace_mcp_accepted_auth_kinds\` receipt with the kinds before and after and the number disconnected; \`receipt_id\` is null when nothing changed.`,
    auth: "session",
    body: "PutWorkspaceMcpAcceptedAuthKindsRequest",
    requestExample: {
      accepted_auth_kinds: ["bearer", "oauth"],
      expected_accepted_auth_kinds: ["bearer"],
    },
    success: {
      status: 200,
      schema: "PutWorkspaceMcpAcceptedAuthKindsResponse",
      description: "Saved; the server as it is now.",
      example: {
        server: {
          ...EXAMPLE_WORKSPACE_MCP_SERVER,
          accepted_auth_kinds: ["bearer", "oauth"],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        disconnected: 0,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/skills",
    operationId: "listSkills",
    tag: "Workspace settings",
    summary: "List the workspace's skills and their versions",
    description:
      "Every skill name with all its versions, oldest first, and the version and mode the workspace scope names. A bundle registered before skills shows with `version: null`. `source` is the skill's one source (`upload` or `github`); a GitHub skill carries `git`: where it syncs from, whether sync is on, whether this installation can take its push webhook (`webhook`: `ready`, `no_public_url`, or `no_secret` when the App's webhook secret is not stored; a public repository the App is not installed on (`access` `public`) takes no push and is `no_public_url`), and its last check. `pending_count` is how many of its versions wait for review. Every member of the workspace reads it.",
    auth: "session",
    success: {
      status: 200,
      schema: "SkillList",
      description: "The skills by name.",
      example: {
        items: [
          {
            name: "release-notes",
            source: "upload",
            git: null,
            pending_count: 0,
            versions: [EXAMPLE_SKILL_VERSION],
            attachable_version_ids: [EXAMPLE_SKILL_VERSION_ID],
            workspace_attachment: null,
            default_install: false,
            agents: [{ id: EXAMPLE_AGENT_ID, name: "Release helper" }],
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/skills",
    operationId: "registerSkill",
    tag: "Workspace settings",
    summary: "Upload a skill as its next version",
    description: `${SKILL_MANAGERS} \`files\` is one skill directory: \`SKILL.md\` at its root and the files beside it, each as base64, up to 255 files (the stored tree adds a manifest of its own and holds at most 256). The body is at most 128 KiB for a console session of an admin and the usual 64 KiB for anyone else; past 128 KiB the server refuses it with 413 before any check. A stored tree may hold up to 8 MiB; larger trees will arrive through an upload path of their own. The platform keeps only what its checker allows, rebuilt into a tree of its own, and that tree's digest names the version. Refused with 400 \`reason_code\` \`skill_invalid\` and \`details.issues\` (each with the uploaded \`path\` and a \`code\`): a second \`SKILL.md\` (\`multiple_skills\`), an engine manifest such as \`.claude-plugin/plugin.json\` (\`engine_manifest\`), a frontmatter \`name\` other than the request's \`name\` (\`bad_frontmatter\`), \`allowed-tools\` or any key outside \`name\`, \`description\`, \`license\`, \`compatibility\`, \`metadata\`, \`disable-model-invocation\` and \`user-invocable\`, or both \`disable-model-invocation: true\` and \`user-invocable: false\`, which leave a skill no one can call (\`bad_frontmatter\`). \`metadata\` is a one-level map of one-line strings, up to 32 keys. Before anything is stored, the upload passes the automatic check a registered repository's version passes, the same rules and secret scan: a file of a type it refuses (\`file_type\`), a hidden direction override (\`hidden_override\`) or a value shaped like a secret (\`secret\`) is the same 400 \`skill_invalid\`, each issue with the message \`The automatic check refused this file.\`; while other checks run, this one waits its turn inside the request, ahead of the daily repository check; a check that gives no answer (it ran out of time or failed) is 503 \`BACKEND_UNAVAILABLE\` \`gate_unavailable\`. Either way nothing is stored. Content the workspace already has under this name answers 200 with \`already_registered\` and that version, archived or not; the same content under another name, a skill from GitHub of this name, or the name the engine calls a repository skill \`<name>:<name>\` by is 409 \`ALREADY_EXISTS\` \`source_mismatch\`; the name of a GitHub skill registered by path, which was removed with its versions kept archived, is 409 \`ALREADY_EXISTS\` \`name_retired\`; a name an older multi-skill bundle holds is 409 \`ALREADY_EXISTS\`. A new version is \`pending\` until another manager reviews it, and writes a \`register_extension\` receipt.`,
    auth: "session",
    body: "RegisterSkillRequest",
    requestExample: {
      name: "release-notes",
      files: [
        {
          path: "SKILL.md",
          content_base64:
            "LS0tCm5hbWU6IHJlbGVhc2Utbm90ZXMKZGVzY3JpcHRpb246IFdyaXRlIHJlbGVhc2Ugbm90ZXMKLS0tCg==",
        },
      ],
    },
    success: {
      status: 201,
      schema: "RegisterSkillResponse",
      description:
        "201 with the new version; 200 with `already_registered` when the workspace has that content under this name.",
      example: {
        outcome: "registered",
        version: {
          ...EXAMPLE_SKILL_VERSION,
          review: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/skill-repositories",
    operationId: "listSkillRepositories",
    tag: "Workspace settings",
    summary: "List the workspace's skill repositories",
    description:
      "Every GitHub repository the workspace registered for its skills, oldest first, removed ones too (`state` `removed`). Each carries the ref it follows, the commit and result of its last listing (`last_sync`) and how many skill directories that listing found. Admins read it.",
    auth: "session",
    success: {
      status: 200,
      schema: "SkillRepositoryList",
      description: "The repositories.",
      example: { items: [EXAMPLE_SKILL_REPOSITORY] },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/skill-repositories",
    operationId: "registerSkillRepository",
    tag: "Workspace settings",
    summary: "Register a public GitHub repository for its skills",
    description: `${SKILL_MANAGERS} Registering is the approval: no review follows. \`url\` is \`https://github.com/<owner>/<name>\`; \`ref\` is a branch, a tag or a commit SHA, and left out it is the repository's default branch as it is named now, kept by that name. An installation of the workspace's author Apps that covers the repository, is not suspended and grants contents reads it (\`access\` \`installation\`), public or private: the oldest such App's. With none covering it, the repository must be public (GitHub's \`visibility\` \`public\`; private and internal are refused) and is read with an installation of the workspace's oldest author App that has one (\`access\` \`public\`); an installation that covers it but is suspended or lacks contents is not passed over for that path. ${SKILL_REPOSITORY_LISTING} Every skill is listed switched off, so registering makes no skill version; a skill is switched on by its own call. The repository takes a source name for good (\`source_name\`): its name, lowered with dots and underscores as hyphens, or \`<owner>-<name>\` when another repository of the workspace holds that; each of its skills is named \`<source>:<SKILL.md name>\` in the workspace and in sessions, and the engine calls a version written under that name by it too. Registering a repository that was removed brings the same row back (\`outcome\` \`restored\`), at the ref given, with every switch off. Refused with 400 \`reason_code\` \`no_installation\`, \`repository_not_reachable\` (GitHub answers no repository there that the App may read: one that is not there and a private one the App is not installed on look the same), \`repository_not_public\`, \`ref_not_found\` or \`listing_refused\` (with \`details.issues\`); a repository the workspace already follows is 409 \`ALREADY_EXISTS\` \`repository_already_registered\`, and one whose two source names other repositories of the workspace hold, removed ones too, is 409 \`ALREADY_EXISTS\` \`source_name_taken\` with \`details.holders\` naming each of them once (\`skill_repository_id\`, \`repository\`, \`source_name\`). Two source names are the same when they match after Unicode NFC, lowering, turning each run of characters other than \`a-z0-9\` into one hyphen, dropping hyphens at either end and cutting to 63; GitHub unreachable or refusing the App is 502 \`GITHUB_UNAVAILABLE\`. Writes a \`register_skill_repository\` receipt with the address, the repository's and its owner's GitHub ids, the ref, the commit and the license GitHub names.`,
    auth: "session",
    body: "RegisterSkillRepositoryRequest",
    requestExample: { url: "https://github.com/acme/skills" },
    success: {
      status: 201,
      schema: "RegisterSkillRepositoryResponse",
      description: "The repository and its listing.",
      example: {
        outcome: "registered",
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 502, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"], 502: ["GITHUB_UNAVAILABLE"] },
    errorNotes: { GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/skill-repositories/{id}",
    operationId: "getSkillRepository",
    tag: "Workspace settings",
    summary: "One skill repository and the skills it lists",
    description:
      "The repository and every skill directory its listings found, by path. A directory gone from the repository stays with `present: false`. `status` is `off`, `unavailable` (with `issues`) or `conflict` (`name_owner` is the source of the workspace skill that holds the name); `name_shared` says another listed directory, here or in another registered repository, reads the same name. Admins read it.",
    auth: "session",
    success: {
      status: 200,
      schema: "SkillRepositoryDetail",
      description: "The repository and its skills.",
      example: EXAMPLE_SKILL_REPOSITORY_DETAIL,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "delete",
    path: "/v1/workspace/skill-repositories/{id}",
    operationId: "removeSkillRepository",
    tag: "Workspace settings",
    summary: "Remove a skill repository",
    description: `${SKILL_MANAGERS} The repository becomes \`removed\` and a check that was running writes nothing: no listing, no skill version. Its skills are withdrawn: a new session leaves them out, even where an agent requires one, and a session that runs keeps the version it started with. No row and no version is deleted: registering the same repository again brings it back, every switch off. Writes a \`remove_skill_repository\` receipt; one already removed answers \`receipt_id: null\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "RemoveSkillRepositoryResponse",
      description: "The repository, removed.",
      example: {
        repository: {
          ...EXAMPLE_SKILL_REPOSITORY,
          state: "removed",
          removed_by: EXAMPLE_USER_ID,
          removed_at: "2026-11-29T09:00:00.000Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/skill-repositories/{id}/check",
    operationId: "checkSkillRepository",
    tag: "Workspace settings",
    summary: "Read a skill repository's listing again now",
    description: `${SKILL_MANAGERS} Resolves the ref to a commit again and reads the listing there. ${SKILL_REPOSITORY_LISTING} One listing holds a repository at a time; while it does this answers \`queued\` and the process that runs it reads once more when it ends. A read that outlasts its hold may overlap the next and writes nothing. Should the process that holds the repository stop first, or fail to start the queued read, that request may be lost; checks answer \`queued\` until its hold (5 minutes) has passed, and one made after that reads the listing. A listing that reads GitHub for longer than the request's 30 seconds answers 503 and goes on: what it read is recorded unless the repository was removed, restored or pointed elsewhere meanwhile or another check took it over, and a check queued behind it is then read. GitHub is asked whether the repository is public before any file is read and again after. \`last_sync\` records the time, who asked, the commit and the result: \`listed\`, \`source_missing\` (the ref or the repository is gone, or it is no longer public), \`rejected\` with \`issues\`, or \`github_unavailable\`. Only \`listed\` changes the skills shown. ${SKILL_REPOSITORY_CHECK} The answer is \`lease_lost\`, never \`checked\`, when another process took the repository over before this check had written everything. A removed repository is 400 \`repository_removed\`. One sent with an \`If-Match\` the repository's \`generation\` has moved past is 412 \`VERSION_MISMATCH\` and reads nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: "CheckSkillRepositoryResponse",
      description: "The listing ran, or was queued behind one that runs.",
      example: { outcome: "checked", ...EXAMPLE_SKILL_REPOSITORY_DETAIL },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 412, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    errorNotes: { VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/skill-repositories/{id}/ref",
    operationId: "putSkillRepositoryRef",
    tag: "Workspace settings",
    summary: "Point a skill repository at another ref",
    description: `${SKILL_MANAGERS} The repository must still read as its \`access\` says, asked as a check asks before the ref is resolved: read as \`public\`, still public (400 \`repository_not_public\`) and covered by no installation of its App (400 \`access_changed\`); read through \`installation\`, still covered by an installation of its App that may read it (400 \`repository_not_reachable\`); and under the account that owned it when it was registered (400 \`owner_changed\`). GitHub must then resolve \`ref\` to a commit first (400 \`ref_not_found\`; GitHub not answering is 502 \`GITHUB_UNAVAILABLE\`). The repository then follows it, a listing that was running at the old ref writes nothing, and the listing is read at the new one, with every skill switched on checked there: \`check\` says whether it ended (\`checked\`), waits behind a running one (\`queued\`) or was taken over (\`lease_lost\`). Writes an \`update_skill_repository_ref\` receipt with the ref before and after; the ref it already follows answers \`receipt_id: null\` and reads nothing. The listing starts even when the request's 30 seconds end just after the change commits; should the process stop between the two, or the deadline cut off the answer of the commit itself, \`last_sync\` is left as it was, and sending the same ref again reads nothing, so run a check. The repository may change while this call checks its ref: removed since, it answers 404; already at \`ref\`, 200 with \`receipt_id: null\`; restored or pointed elsewhere, 409 \`REVISION_CONFLICT\` (\`repository_changed\`) and nothing is written. Sent with \`If-Match\`, a \`generation\` the repository has moved past is 412 \`VERSION_MISMATCH\` instead, before GitHub is asked when it had already moved and even when the repository already follows \`ref\`, and nothing is written. An \`Idempotency-Key\` is not read: sending the call again is a new change. A removed repository is 400 \`repository_removed\`.`,
    auth: "session",
    body: "PutSkillRepositoryRefRequest",
    requestExample: { ref: "v2" },
    success: {
      status: 200,
      schema: "PutSkillRepositoryRefResponse",
      description: "The repository at the new ref.",
      example: {
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        repository: { ...EXAMPLE_SKILL_REPOSITORY, ref: "v2" },
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 502, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      502: ["GITHUB_UNAVAILABLE"],
    },
    errorNotes: {
      GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT,
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REVISION_CONFLICT:
        "Here no revision is sent, and only a call without `If-Match` gets this (with one, a moved repository answers 412 first): the repository was restored or pointed at another ref while this call checked its ref (`reason_code` `repository_changed`). Read it again and send the change again.",
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if its ref is still not the one wanted.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/skill-repositories/{id}/access",
    operationId: "setSkillRepositoryAccess",
    tag: "Workspace settings",
    summary: "Read a skill repository with the App installation that covers it",
    description: `${SKILL_MANAGERS} For a repository read as \`public\` whose last check found an installation of the App covering it (\`last_sync.result\` \`access_changed\`): from now on it is read with the oldest author App's installation that covers it, is not suspended and grants contents (\`access\` \`installation\`), the repository and its skills' source rows together under a new \`generation\`, and it is checked with that installation at once (\`check\`). The versions its skills have stay; content the check reads is stored only after the gate passes it, and waits for an admin's approval as any new version does. No installation of the workspace's author Apps covers it, or none of them may read it, is 400 \`repository_not_reachable\`; another account owning it than when it was registered is 400 \`owner_changed\`; GitHub not answering is 502 \`GITHUB_UNAVAILABLE\`. Writes an \`update_skill_repository_access\` receipt with the access before and after and the installation; a repository already read with an installation answers \`receipt_id: null\` and reads nothing. Restored, pointed elsewhere or read another way while this call looked its installation up, it is 409 \`REVISION_CONFLICT\` (\`repository_changed\`) and nothing is written; sent with \`If-Match\`, a \`generation\` the repository has moved past is 412 \`VERSION_MISMATCH\`. A removed repository is 400 \`repository_removed\`.`,
    auth: "session",
    body: "SetSkillRepositoryAccessRequest",
    requestExample: { access: "installation" },
    success: {
      status: 200,
      schema: "SetSkillRepositoryAccessResponse",
      description: "The repository, read with the installation.",
      example: {
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        repository: { ...EXAMPLE_SKILL_REPOSITORY, access: "installation" },
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 502, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      502: ["GITHUB_UNAVAILABLE"],
    },
    errorNotes: {
      GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT,
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REVISION_CONFLICT:
        "Here no revision is sent, and only a call without `If-Match` gets this (with one, a moved repository answers 412 first): the repository was restored, pointed at another ref or read another way while this call looked its installation up (`reason_code` `repository_changed`). Read it again and send the change again.",
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if its `access` is still not `installation`.",
    },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/skill-repositories/{id}/skills/{skill_id}/switch",
    operationId: "putSkillRepositorySkillSwitch",
    tag: "Workspace settings",
    summary: "Switch a repository's skill on or off",
    description: `${SKILL_MANAGERS} On: the skill becomes one agents can be given: its current version if it has one, otherwise a version an admin approved over a check's pass, either an earlier one the repository goes back to or a waiting or new one that passes and is then approved. The call takes a new grant for the switch, then reads the listing again and checks this one skill: \`check\` says whether that ended (\`checked\`), waits behind a running check (\`queued\`) or was taken over (\`lease_lost\`), and the skill's \`status\` and \`last_check\` hold the result: \`on\` with a current version, \`awaiting_approval\` with none current and a version waiting for approval, \`failed\` with neither, \`checking\` before the first check has written. ${SKILL_REPOSITORY_CHECK} A check that fails leaves the switch on: the daily check and a check asked for try again. Refused with 400 \`skill_listing_refused\` (the listing's \`issues\`), \`skill_missing\` (the directory is gone from the repository) or \`repository_removed\`, and with 409 \`ALREADY_EXISTS\` \`skill_name_conflict\` when another skill of the workspace holds the name (\`details.name_owner\`): an upload, a GitHub skill added on its own, a directory of another repository, or a directory of this one not gone from it; and, when the one holding it is gone and switching this one on would move the skill here, when this directory is the source of a skill of another name. A name belongs to the first skill to have a version, so two directories of one name can both be switched on, and the later one to pass is switched off again (\`name_conflict\`). A directory gone from the repository lets go of its name: switching on another directory of the same repository under that name moves the skill there with its versions, switches the one it left off, and takes the skill from the agents it was required for (\`detached_agents\`, present only when there were any, and the receipt's \`detached\` beside \`moved_from\`); a forbidding attachment stays. Moved back, the name stays until the directory it came back to is switched on. A directory with no version yet whose \`SKILL.md\` is found to name another skill is switched off too: switch it on again under the name it shows. Off: the skill is hidden. A new session leaves it out, even where an agent requires it, and a session that runs keeps the version it started with; its versions and the agents' attachments stay, and a check that was reading it writes nothing. Switching it on again takes up where it was. A repository's skill takes no auto-approval, revert or sync setting of its own (its versions are approved through the review endpoint): those calls answer 400 \`repository_skill\`, and a workspace-wide attachment \`repository_skill_workspace\`. A manager can still reject its current version, and a rejected version stays out whatever the repository holds. Writes a \`set_skill_repository_switch\` receipt (\`action\` \`on\` or \`off\`) with the repository, the directory and its name and, on, the commit and the licenses; a switch already in that state answers \`receipt_id: null\` and checks nothing. A check that runs for longer than the request's 30 seconds answers 503 and goes on, as a listing does. One sent with an \`If-Match\` the repository's \`generation\` has moved past is 412 \`VERSION_MISMATCH\` and changes nothing, even a switch already in that state; so is turning on a directory a listing renamed after the call read it: read the listing again. An \`Idempotency-Key\` is not read.`,
    auth: "session",
    body: "PutSkillRepositorySkillSwitchRequest",
    requestExample: { enabled: true },
    success: {
      status: 200,
      schema: "PutSkillRepositorySkillSwitchResponse",
      description: "The repository and its skills after the change.",
      example: {
        repository: EXAMPLE_SKILL_REPOSITORY,
        skills: [
          {
            ...EXAMPLE_SKILL_REPOSITORY_DETAIL.skills[0],
            status: "on",
            name_owner: "github",
            enabled: true,
            current_version_id: EXAMPLE_SKILL_VERSION_ID,
            last_check: {
              at: "2026-11-28T09:05:00.000Z",
              trigger: { kind: "enable", user_id: EXAMPLE_USER_ID },
              commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
              result: "passed",
              version_id: EXAMPLE_SKILL_VERSION_ID,
              issues: [],
              blocks: [],
              warnings: [
                {
                  rule: "license_notice_missing",
                  paths: ["skills/release-notes/SKILL.md"],
                  samples: [],
                },
              ],
              notices: [],
            },
          },
        ],
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"], 412: ["VERSION_MISMATCH"] },
    errorNotes: {
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if the switch is still not as wanted.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/skill-repositories/{id}/usage",
    operationId: "getSkillRepositoryUsage",
    tag: "Workspace settings",
    summary: "Who uses a skill repository's skills",
    description:
      "The agents and the sessions not ended that use the repository's skills now, in total and for each listed directory: what removing the repository, or switching a skill off, takes from them. An agent counts where a skill is attached to it as `required` or `optional` and it is not archived. A session counts where it started with a version of the skill and has not ended; it keeps that version to its end. The totals count an agent or a session once, however many of the repository's skills it has. A removed repository answers too. Admins read it.",
    auth: "session",
    success: {
      status: 200,
      schema: "SkillRepositoryUsage",
      description: "Who uses the repository's skills.",
      example: {
        agents: 2,
        sessions: 1,
        skills: [
          {
            skill_id: EXAMPLE_SKILL_REPOSITORY_DETAIL.skills[0]?.id,
            agents: 2,
            sessions: 1,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/skills/{name}/revert",
    operationId: "revertSkill",
    tag: "Workspace settings",
    summary: "Move a skill's current version one step back",
    description: `${SKILL_MANAGERS} The current version moves to the highest approved version below it that is not archived; refused with 400 \`no_previous_version\` when there is none (or no current version). New sessions of a following attachment then take that version; running ones keep theirs. The reverted version stays approved and becomes current again only through a higher version's approval, so it never comes back by itself. Writes a \`revert_extension\` receipt with both versions.`,
    auth: "session",
    success: {
      status: 200,
      schema: "RevertSkillResponse",
      description: "The version it left and the one now current.",
      example: {
        name: "release-notes",
        from: { ...EXAMPLE_SKILL_VERSION, version: 3, current: false },
        to: EXAMPLE_SKILL_VERSION,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/skills/versions/{id}/files",
    operationId: "getSkillVersionFiles",
    tag: "Workspace settings",
    summary:
      "Read a skill version's files and its diff from the last approved one",
    description:
      "Every file of the stored tree with its text (null for a binary file), its hash, and how it differs from the previous approved version of the name: `added`, `changed` with a unified line diff, or `unchanged`; `removed` lists what that version had and this one drops. `checks` holds the fixed-rule checks the version fails against that same version, one per rule (the ones that hold back protected-branch auto-approve); they never approve or reject. Admins read it from a signed-in console session, where they review it.",
    auth: "session",
    success: {
      status: 200,
      schema: "SkillVersionFiles",
      description: "The files, in path order.",
      example: {
        version: {
          ...EXAMPLE_SKILL_VERSION,
          review: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
        previous_approved: null,
        files: [
          {
            path: "skills/release-notes/SKILL.md",
            executable: false,
            size_bytes: 61,
            sha256:
              "1d3f5b7a9c2e4f6a8b0d1c3e5f7a9b2d4c6e8f0a1b3d5c7e9f2a4b6c8d0e1f3a",
            text: "---\nname: release-notes\ndescription: Write release notes\n---\n",
            change: "added",
            diff: null,
          },
        ],
        removed: [],
        checks: [],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/skills/versions/{id}/review",
    operationId: "reviewSkillVersion",
    tag: "Workspace settings",
    summary: "Approve or reject a skill version",
    description: `${SKILL_MANAGERS} The one who registered the version may not review it while another live admin can (403 \`reason_code\` \`self_review\`); a workspace with one manager lets that person review, and the \`approve_extension\` receipt then says \`self_review: "sole_manager"\`. An archived version is not reviewed (400 \`version_archived\`). The same decision again changes nothing and answers \`receipt_id: null\`. Rejecting a version a scope attaches stays allowed, as a recall: a \`required\` attachment then refuses every session start it reaches and an \`optional\` one is left out, until the attachment is taken back. Approving a version whose number is higher than the skill's current version makes it current; rejecting the current version moves it back to the highest approved version below that is not archived, or to none; for a registered repository's skill, the highest of them that holds both a check's record and a person's approval. The receipt then records \`current\` with both version numbers. A registered repository's version is approved by any admin, the one who switched the skill on too, and only the one version of the skill waiting: the highest one a check stored since. It is approved only while its gate holds: the baseline it was measured against is still the last approved version below it, archived ones too, the repository's generation, grant and tree are the ones the check read, and GitHub still lets the repository be read; otherwise 409. Approved, it becomes the current version, whatever its number, and the receipt records the approver, the commit and the baseline. A version an upstream revert brings back becomes current again only if a person approved it over a check's pass; one a manager rejected or archived stays out. An uploaded version that waits is approved only after its tree passes the check an upload passes, run again as it is approved: what it refuses now is 400 \`skill_invalid\` with the issues an upload gets, and 503 \`BACKEND_UNAVAILABLE\` \`gate_unavailable\` when it gives no answer; the version keeps waiting. An approved upload is not checked again.`,
    auth: "session",
    body: "ReviewSkillVersionRequest",
    requestExample: { decision: "approved" },
    success: {
      status: 200,
      schema: "SkillVersionChangeResponse",
      description: "The version as it is now.",
      example: {
        version: EXAMPLE_SKILL_VERSION,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here no revision is sent: an approval of a registered repository's version that does not hold now (`reason_code` `baseline_changed`, `not_latest`, `repository_changed` or `repository_unreadable`). The `reason_code` explains this request. Read the repository again: `pending_version.refusal` tells whether the version waiting now can be approved, and that may be a newer version or the same one after a newer check; open the approval again to review what is waiting now.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/workspace/skills/versions/{id}/archive",
    operationId: "archiveSkillVersion",
    tag: "Workspace settings",
    summary: "Archive a skill version",
    description: `${SKILL_MANAGERS} An archived version is never attached again and is not reviewed; its tree stays, so a session that ran it can still be read. Refused with 400 while a workspace or agent scope names it (\`version_attached\`), while it is the skill's current version (\`version_current\`: revert or reject it first) or a session that has not ended runs it (\`version_in_use\`), and with 403 \`self_review\` for the one who registered it while another manager can. Writes an \`archive_extension\` receipt; an archived version again answers \`receipt_id: null\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SkillVersionChangeResponse",
      description: "The archived version.",
      example: {
        version: {
          ...EXAMPLE_SKILL_VERSION,
          archived_at: "2026-11-21T09:00:00.000Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/skills/{name}/attachment",
    operationId: "putWorkspaceSkillAttachment",
    tag: "Workspace settings",
    summary: "Name the skill version every agent of the workspace gets",
    description: `${SKILL_MANAGERS} \`version_id\` must be a version of \`name\` (400 \`version_name_mismatch\`), approved (\`version_not_approved\`) and not archived (\`version_archived\`); \`mode: forbidden\` takes any version that is not archived, approved or not, since it only keeps the name out. \`follow: true\` (with \`required\`) instead follows the skill's current version: each new session takes the version current when it starts, so approving a higher version or reverting moves what the next session gets and never a running one. Replaces what the scope named before. A session takes it when it starts. A skill of a registered skill repository is refused in every mode (400 \`repository_skill_workspace\`): it is attached to an agent only. A skill is on (\`required\`) or kept out (\`forbidden\`): \`mode: optional\` was removed and is 400 \`skill_mode_removed\`, whose message says to send \`required\`. Writes an \`attach_extension\` receipt.`,
    auth: "session",
    body: "PutSkillAttachmentRequest",
    requestExample: { version_id: EXAMPLE_SKILL_VERSION_ID, mode: "required" },
    success: {
      status: 200,
      schema: "SkillAttachmentResponse",
      description: "What the workspace scope names now.",
      example: EXAMPLE_SKILL_ATTACHMENT,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/workspace/skills/{name}/attachment",
    operationId: "deleteWorkspaceSkillAttachment",
    tag: "Workspace settings",
    summary: "Take a skill back from the workspace scope",
    description: `${SKILL_MANAGERS} Writes a \`detach_extension\` receipt; when the scope names nothing for \`name\`, nothing is written and \`receipt_id\` is null.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SkillAttachmentResponse",
      description: "The scope with nothing named.",
      example: { ...EXAMPLE_SKILL_ATTACHMENT, attachment: null },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/skills/{name}/default-install",
    operationId: "putSkillDefaultInstall",
    screenPending: true,
    tag: "Workspace settings",
    summary: "Set whether new agents start with a skill",
    description: `${SKILL_MANAGERS} \`default_install: true\` gives an agent created from now on the skill, attached to it and following the skill's current version (\`required\`). The agent is created without it while the skill has no current version (its versions are only pending, rejected or archived), while a repository's skill is switched off or its repository removed, and while the workspace attaches or forbids the name itself. Agents that exist keep their own attachments: nothing here adds or takes back one. There is no limit on how many skills are installed by default. \`name\` must be one a version was registered under (404 otherwise). Writes a \`set_skill_default_install\` receipt with the value before and after; \`receipt_id\` is null when nothing changed.`,
    auth: "session",
    body: "PutSkillDefaultInstallRequest",
    requestExample: { default_install: true },
    success: {
      status: 200,
      schema: "SkillDefaultInstallResponse",
      description: "Saved; the skill's value as it is now.",
      example: {
        name: "research",
        default_install: true,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/skills",
    operationId: "listAgentSkills",
    tag: "Agents",
    summary: "The skills the agent's sessions get",
    description:
      "The skills named for the agent and for the workspace, each with its scope, mode and version. Whoever manages the agent reads it, and so do the live members of its managing team.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentSkillList",
      description: "The skills by name and scope.",
      example: {
        items: [
          {
            name: "release-notes",
            scope: "workspace",
            mode: "required",
            follows: true,
            version: EXAMPLE_SKILL_VERSION,
            availability: "ok",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/skills/{name}",
    operationId: "putAgentSkillAttachment",
    tag: "Agents",
    summary: "Name the skill version the agent gets",
    description: `The agent's managers (admins, the agent's own admins, members of its admin teams and its managing team's lead) signed in to the console. The version and mode rules are the workspace scope's. A skill of a registered skill repository whose switch is off or whose repository was removed is refused (400 \`skill_unavailable\`, with its \`availability\`) unless the mode is \`forbidden\`. Writes an \`attach_extension\` receipt on the agent.`,
    auth: "session",
    body: "PutSkillAttachmentRequest",
    requestExample: { version_id: EXAMPLE_SKILL_VERSION_ID, mode: "required" },
    success: {
      status: 200,
      schema: "SkillAttachmentResponse",
      description: "What the agent scope names now.",
      example: {
        ...EXAMPLE_SKILL_ATTACHMENT,
        scope: "agent",
        agent_id: EXAMPLE_AGENT_ID,
        attachment: {
          version_id: EXAMPLE_SKILL_VERSION_ID,
          follows: false,
          mode: "required",
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/agents/{id}/skills/{name}",
    operationId: "deleteAgentSkillAttachment",
    tag: "Agents",
    summary: "Take a skill back from the agent",
    description: `The agent's managers signed in to the console. Writes a \`detach_extension\` receipt on the agent; when it names nothing for \`name\`, nothing is written and \`receipt_id\` is null. An agent that never existed holds nothing, so an admin gets the same answer; a deleted agent is 404, as on every agent route, and one deleted while the request runs gets the answer for nothing named.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SkillAttachmentResponse",
      description: "The agent scope with nothing named.",
      example: {
        ...EXAMPLE_SKILL_ATTACHMENT,
        scope: "agent",
        agent_id: EXAMPLE_AGENT_ID,
        attachment: null,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/identities",
    operationId: "linkAgentIdentity",
    tag: "Agents",
    summary: "Pin the agent to its Slack app's install in one team",
    description:
      "Slack events from that app and team then resolve to this agent and no other; events from another app, or after the identity or the install is revoked, are dropped. The install must be verified for the workspace (409 SLACK_NOT_INSTALLED); one already pinned to another agent answers 409 AGENT_IDENTITY_TAKEN, and to this agent 409 ALREADY_EXISTS. `credential_ref` names the bot token in the secret store, never its value, and is this identity's alone: a name another identity holds answers 409 CREDENTIAL_REF_IN_USE, and the name is freed when the identity is revoked. A name an earlier release connected to an agent is released from that agent, with an `unbind_credential` receipt. Admins and the agent's admins; API keys are refused. Writes a `link_agent_identity` receipt.",
    auth: "session",
    body: "LinkAgentIdentityRequest",
    success: { status: 201, schema: "LinkAgentIdentityResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "AGENT_IDENTITY_TAKEN",
        "ALREADY_EXISTS",
        "CREDENTIAL_REF_IN_USE",
      ],
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/identities",
    operationId: "listAgentIdentities",
    tag: "Agents",
    summary: "The agent's Slack app identities",
    description:
      "Active first, then revoked, newest first within each; up to 50. Admins, the agent's admins and the live members of its managing team.",
    auth: "session",
    success: { status: 200, schema: "ListAgentIdentitiesResponse" },
    errors: [401, 403, 404, 503],
  },
  {
    method: "delete",
    path: "/v1/agents/{id}/identities/{identity_id}",
    operationId: "revokeAgentIdentity",
    tag: "Agents",
    summary: "Revoke an agent identity",
    description:
      "Events from that app and team are dropped from then on, including events already waiting to be processed. Revoking one already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_agent_identity` receipt. The agent's Slack channel bindings in that install are revoked with it. Linking again makes a new identity.",
    auth: "session",
    success: { status: 200, schema: "RevokeAgentIdentityResponse" },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack-bindings",
    operationId: "listSlackBindings",
    tag: "Agents",
    summary: "The agent's Slack channel bindings",
    description:
      "Live bindings of the channels of the agent's Slack app, and its DM binding (`surface_kind: dm`, no `external_surface_id`): the home channel first, then oldest first; up to 500. Channel ids only; the console resolves names. A binding's `status` is `ready` (in use), `pending_approval` (a private channel waiting for one of the agent's admins) or `left` (the bot was removed from or left the private channel: inactive, no input is taken and nothing is sent there, `membership.state` is `awaiting_invite`, `approved_at` is null; its `mode` and `ceiling` are kept). Admins, the agent's admins and the live members of its managing team.",
    auth: "session",
    success: { status: 200, schema: "ListSlackBindingsResponse" },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/judgments",
    operationId: "getSlackJudgments",
    query: "GetSlackJudgmentsQuery",
    tag: "Agents",
    summary: "M1's judgments in the agent's Slack channels",
    description:
      "What the conversation layer's first judge (M1) decided in the agent's Slack channels in the last 7 days (`since`), judged records only. Per channel (`channels`, most judgments first): how many judgments had a result (`judgments`), how many of them were `speak`, how many had each reason code (`reasons`, most first; `rate_limited` and `budget_refused` among them), the kind the channel's live binding records and that binding's `m1_judgments_per_hour` (null without one). Then the newest 50 judgments (`recent`); when `reason` names a reason code, `answer` names an answer, or both, the newest 50 of the judgments that have them (an unknown, empty or repeated `reason` or `answer` is 400; the counts above stay whole). Each carries its reason code, its `answer` (what became of a judgment that spoke once the agent's rollout is on, as recorded when its unasked turn ended or when none was made: `replied` and `no_reply` are the turn's decision, not proof that a Slack message was delivered; `no_decision`, `budget_refused`, `source_deleted`, `channel_stopped` or `not_started` say why there was none; null while no result is recorded, including a turn still running) and `url`, the link to the newest message the judgment read, made from its channel and `ts`: the message's text is read in Slack, never here. Records and counts are of the channels the caller may see: a private channel's only while the caller is in it now. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackJudgmentsResponse",
      description:
        "The judged records of the last 7 days the caller may see, per channel and the newest 50.",
      example: {
        window_days: 7,
        since: "2026-11-18T00:00:00.000Z",
        channels: [
          {
            slack_team_id: "T0123456",
            channel_id: "C0123456",
            channel_kind: "public_channel",
            m1_judgments_per_hour: 12,
            judgments: 3,
            speak: 1,
            reasons: [
              { reason: "human_conversation", count: 2 },
              { reason: "needs_agent", count: 1 },
            ],
          },
        ],
        recent: [
          {
            id: "019a0000-0000-7000-8000-0000000000b1",
            grade: "buffer_m1",
            slack_team_id: "T0123456",
            channel_id: "C0123456",
            ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
            answer: "replied",
            judged_at: "2026-11-24T00:00:05.000Z",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/conversation-turns",
    operationId: "listConversationTurns",
    tag: "Agents",
    summary: "The agent's conversation turns, newest first",
    description:
      "The agent's conversation turns, newest `started_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. A turn that is still `running` shows with what it has so far. Each item says when the turn started and ended, its `state` (`running`, `decided`, `no_decision` or `voided_by_delete`: a message it read was deleted before its result was written), the `limit` that ended a `no_decision` turn and who held it there (`runner` or `server`), the `refusal` of a `no_decision` turn whose provider call was refused for its budget (`budget`: its budget account's limit; `unknown_price_tokens`: the call's model has no known price, or a call of its account, with none of its agent, was marked as of unknown price this month; null otherwise), the `end_reason` of a `no_decision` turn (its runtime's report: `completed_no_decision`, `engine_failed`, `runtime_failed`, `interrupted` or the limit it cut at; the queue's own end: `not_taken`, `stale`, `lease_expired`, `emergency_stopped`, `rollout_lowered` or `dm_turned_off`; `not_queued` when it was never queued; `budget` or `concurrency` when its permit refused a call; `gave_up_after_retries` on the last try of a message whose tries were all used, in place of why that try ended) and its `end_detail`, the engine's own word for it, or `provider_refused` when a person's message went unanswered because the model provider refused the connection's key or model, `requester_not_allowed` when the person who asked could not use the agent as their message was about to be tried again, or `requester_unconfirmed` when that could not be told (never a message body); both null for any other turn and for one that ended before they were kept, its `decision` (`reply`, `route_to_task`, `spawn_task` or `no_reply`; `propose_task` for the agent's own turn that proposed a task in its thread, which starts nothing until a person starts it; `introduce` for the agent's own turn that introduced it in a channel a person invited it to, which starts nothing; `propose_routine` for a person's turn in a Slack channel that drafted the routine they asked for, which runs nothing until someone starts it; null without one) and its `requester`: `kind` always (`user`, `slack_user`, `slack_bot`, `operator` or `agent`, or a kind a later release added, as stored and with nothing beside it), and `user_id` only for a Werft user; no Slack id is returned. `people` names those users of the page's own turns; a turn left out of the page adds no one, and a guest is told no names. `models` are its provider calls' models, first used first (a call whose token was released unused is not one); `input_tokens` and `output_tokens` (uncached input and output, cache reads and writes not included) sum its settled calls, `cost_usd` those and the late reports of calls closed with their end unknown (a report that came after the close, as the usage reads add it), and `unpriced_calls` counts the calls with no usage report yet (reserved, in flight, or closed with their end unknown and no report since), so the sums can still grow. `slack_thread` is the Slack thread the turn is in, with its `url`; null for a web topic. `thread_task_session_id` is, for a `route_to_task` turn whose message was handed on, the task session it went to; for any other turn, the task session open in that thread now (its open Slack link); null when there is none. `place` is `channel` or `dm`. `read_tools` are the read tools the turn was let use (such as `read_thread`, `read_turns`), each once, first used first: names alone, never what they read; null for a turn from before they were kept. `decision_reason` is the one line the agent wrote on its decision; null without a decision. `withheld` is always false. No message or reply is returned here; GET /v1/agents/{id}/conversation-turns/{turn_id} returns them. An unasked message the agent stepped in for and then left unanswered is not listed (the judgments' list links it); one it answered, or still running, is. `initiator` keeps the turns of one side of the usage split, by the budget root the turn is charged to: `person` is root `user` and `key` (a key a person made), `agent` is root `none` and `slack_bot` (no person asked); the two add up to every turn listed. Only the turns of conversations the caller may view are listed: a DM's to its person alone, a private channel's (or one no binding calls public) to its members now; the others are left out without a line or a count. Admins, the agent's admins and its managing team's members; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListConversationTurnsQuery",
    success: {
      status: 200,
      schema: "ListConversationTurnsResponse",
      description:
        "A page of the agent's conversation turns the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000c1",
            started_at: "2026-11-24T00:00:00.000Z",
            ended_at: "2026-11-24T00:00:09.000Z",
            state: "decided",
            limit: null,
            refusal: null,
            end_reason: null,
            end_detail: null,
            requester: {
              kind: "user",
              user_id: "019a0000-0000-7000-8000-0000000000a1",
            },
            decision: "reply",
            models: ["claude-sonnet-5-6"],
            input_tokens: 900,
            output_tokens: 40,
            cost_usd: "0.003300",
            unpriced_calls: 0,
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            thread_task_session_id: null,
            place: "channel",
            decision_reason: "Asked how staging deploys are configured",
            read_tools: ["read_thread"],
            withheld: false,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/conversation-turns/{turn_id}",
    operationId: "readConversationTurn",
    tag: "Agents",
    summary: "One conversation turn, with what was said",
    description:
      "One turn of the agent, as GET /v1/agents/{id}/conversation-turns lists it (`turn`), with the message it answered and its answer. A turn that list would not show (another agent's, one of a conversation the caller may not view, a web message's holder row, an unasked message left unanswered, or none) answers 404. `messages` holds the message the turn answered (none for a turn whose input was not a message): its `id`, `source` (`web`, written in the console, or `slack`), `sent_at`, and `body`. A web message's text is Werft's own and kept; a Slack message's is not stored, so it is read from Slack on each request and kept nowhere. With no `body`, `body_state` says why (`withheld` is no longer answered): `loading` (Slack's read still on its way; read again), `unavailable` (Slack could not be read, or a web message's kept text is gone) or `deleted` (gone from Slack). `slack` is its place in Slack with a `url` (a web message's once Slack mirrors it). A Slack message whose record Werft has let go since is not in `messages`: `slack_only` says the turn answered one, its text Slack's alone, with its `slack` place and `url` (null when the turn kept none); it is null for any other turn, and an older server leaves it out. `answer` is a `reply` decision's text (null for any other decision), with the same `body_state` when it has no `body`. `repository_reads` are the places in repositories the agent's own turn read, first read first, as the server saw them and never what was read: each with its `kind` (`tree`, `file`, `pull_request`, `ci_status` or `ci_log`, or a kind a later release added), the `repository` catalog id, and its `path`, `number` (a pull request's or a CI run's) and `commit` where the kind has one, and `read_at`; none for a turn that read no repository, and an older server leaves it out. `channel_reads` are the turn's reads of the chat's other channels, first read first and never what a post said: each of `items` with its `channel` (`id` and `name`; null when the read was refused without saying of which channel), `method` (`history` or `search`, or one a later release added), the period read (`since`, `until`; null for a search), how many `posts`, `refused` (why it was not read or not used; null for one that was) and `read_at`. A read of a channel the caller may not see is only counted, in `hidden`; an older server leaves it out. The turn is the conversation's: a DM's is its person's alone, a private channel's (or one no binding calls public) its members' now, as the conversation's own view is judged, and that decision is recorded. Admins, the agent's admins and its managing team's members; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ReadConversationTurnResponse",
      description: "The turn, its message and its answer.",
      example: {
        turn: {
          id: "019a0000-0000-7000-8000-0000000000c1",
          started_at: "2026-11-24T00:00:00.000Z",
          ended_at: "2026-11-24T00:00:09.000Z",
          state: "decided",
          limit: null,
          refusal: null,
          end_reason: null,
          end_detail: null,
          requester: {
            kind: "user",
            user_id: "019a0000-0000-7000-8000-0000000000a1",
          },
          decision: "reply",
          models: ["claude-sonnet-5-6"],
          input_tokens: 900,
          output_tokens: 40,
          cost_usd: "0.003300",
          unpriced_calls: 0,
          slack_thread: {
            team_id: "T0123456",
            channel_id: "C0123456",
            thread_ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
          },
          thread_task_session_id: null,
          place: "channel",
          decision_reason: "Asked how staging deploys are configured",
          read_tools: ["read_thread"],
          withheld: false,
        },
        messages: [
          {
            id: "019a0000-0000-7000-8000-0000000000e1",
            source: "slack",
            sent_at: "2026-11-24T00:00:00.000Z",
            body: "How is the staging deploy configured?",
            body_state: null,
            slack: {
              ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
          },
        ],
        answer: {
          body: "Staging deploys from the main branch on every merge.",
          body_state: null,
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/conversations/{conversation_id}/audit-read",
    operationId: "auditReadConversation",
    tag: "Admin",
    summary: "Read a DM or private channel conversation, with a reason",
    description:
      "The workspace's primary owner only, signed in; other admins, members and API keys get `403`. Returns the turns of one row of `GET /v1/admin/audit-targets`, a thread or topic named by `topic_id` or what was written in none, hidden or not, newest first, `limit` per page (default 50). Each turn reads as `GET /v1/agents/{id}/conversation-turns/{turn_id}` gives it, with nothing withheld, and adds `session_ids`: the sessions its thread opened or handed the message to, which a session audit read opens. A web message's text is Werft's own. A Slack message's text is not stored, so it is read from Slack on each request, and `body_state` says why when it cannot be read: `deleted` in Slack; `no_access` when the agent's app was removed from the channel or uninstalled; `loading`, `not_loaded` or `unavailable` otherwise. What guests, people of another organization and people of a channel shared with one wrote is shown here too, unlike in every other read, and `author_kind` says who wrote each Slack message: `member`, `guest`, `external`, or `unconfirmed` when Slack did not say. None of it is stored or given to an agent. `slack_only` is a Slack message whose record Werft has let go, read the same way. Only the message a turn answered is shown, not other posts it read as context. While the workspace's `audit_slack_text_hidden` setting is on, a Slack message is not read at all: its `body_state` is `hidden` and `slack` still links to it.\n\nSend `justification_category`, `justification` and `justification_reference` with every request, next pages included, as for `POST /v1/sessions/{id}/audit-read`. A refused request reads nothing, from Slack included. Allowed and refused reads are each recorded. It only reads: there is no search by text and no way to read several threads at once.",
    auth: "session",
    body: "ConversationAuditReadRequest",
    requestExample: {
      topic_id: "019a0000-0000-7000-8000-0000000000f2",
      justification_category: "security_incident",
      justification: "Checking a leaked token",
      justification_reference: "SEC-12",
    },
    success: {
      status: 200,
      schema: "ConversationAuditReadResponse",
      description: "One page of the conversation's turns.",
      example: {
        conversation: {
          id: "019a0000-0000-7000-8000-0000000000f1",
          kind: "dm",
          agent_id: EXAMPLE_AGENT_ID,
        },
        items: [],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/task-proposals",
    operationId: "listTaskProposals",
    tag: "Agents",
    summary: "Open task proposals of the agents the caller is inside",
    description:
      "The tasks agents proposed on their own, in their Slack threads or on a look-around routine's run, that are still open and not past `expires_at`, oldest `opened_at` first (ties by `id`), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor`; it is null on the last page, and a cursor that does not decode answers 400. `agent_id` lists that agent's proposals alone; an agent the caller is not inside, or none, lists nothing. Only the agents the caller is inside are listed: the workspace's admins, the agent's admins and the live members of its managing team; anyone else gets no line and no count, and another workspace's proposals are never listed. A started, expired or withdrawn proposal is not listed, nor one the caller skipped (POST /v1/task-proposals/{proposal_id}/skip); others still see that one. A look-around run's proposal is listed once its card is in Slack; `routine` is the routine it came from, with that run as `run_id` (GET /v1/routines/{id} lists it), null for a thread's proposal, a deleted routine, or a caller who may not read the routine, and `routine_id` keeps one routine's proposals alone. A proposal is listed only when the caller may view its conversation (a DM is its person's alone; a private channel's is its members' now), with what it says: `title` (the first line of `goal`), `goal`, `done_when`, `words` (the proposing turn's answer), `reason` (its one-line reason), `repository_reads` (places it read, never what, as GET /v1/agents/{id}/conversation-turns/{turn_id} gives them) and `slack_thread`; a look-around run's has no `words` or `reason`, and `looked_at` holds the Slack channels that run read, named only when the list is read with `routine_id`. What a run that watched any channel but its routine's own proposed is listed to no guest. `unposted=true` lists in their place the look-around proposals that never went up in Slack, each with why as `unposted_reason`, until `expires_at` or until the same is proposed again; none of them can be started. `withheld` is always false. No count for a badge is given. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListTaskProposalsQuery",
    success: {
      status: 200,
      schema: "ListTaskProposalsResponse",
      description: "A page of the open proposals the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000d1",
            agent_id: "019a0000-0000-7000-8000-0000000000b1",
            agent_name: "Release helper",
            routine: null,
            opened_at: "2026-11-24T00:00:09.000Z",
            expires_at: "2026-11-25T00:00:09.000Z",
            title: "Bump the lodash advisory fix",
            goal: "Bump the lodash advisory fix",
            done_when: "A pull request with the bump is open",
            words: "Shall I open a pull request that bumps lodash?",
            reason: "A security advisory names the version in use",
            repository_reads: [],
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            withheld: false,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/task-proposals/{proposal_id}/skip",
    operationId: "skipTaskProposal",
    tag: "Agents",
    summary: "Take an open task proposal off the caller's own list",
    description:
      "GET /v1/task-proposals no longer lists the proposal to the caller. Nothing else changes: the proposal stays open, its Slack card keeps its [Start], it stays on everyone else's list, and the caller may still start it. Only a proposal that list gives the caller can be skipped: open, not past `expires_at`, of an agent the caller is inside. Anything else, another workspace's proposal or none answers 404. Skipping it again answers the same and keeps the first time. Signed in; API keys are refused. Writes no receipt.",
    auth: "session",
    success: { status: 204, description: "The proposal is off the list." },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND:
        "No open proposal of an agent the caller is inside has this id.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/task-proposals/{proposal_id}/start",
    operationId: "startTaskProposal",
    tag: "Agents",
    summary: "Start a task the agent proposed, as its requester",
    description:
      "Presses the proposal's [Start] as the caller's own Slack account linked in the proposal's Slack team, as if they had pressed it in its thread: the same judgment makes the caller the task's requester (their linked account, `task.spawn`, a private channel's membership), the proposal starts once whoever presses it in Slack or here, and one past its time does not start. `result` is `started`, `already_started` (someone started it first; nothing opens), `expired`, `refused` (the caller may not ask for a task there) or `unavailable` (it cannot start now). A refusal or a task that did not open is also told to the caller in Slack, as a press there is; a line that cannot be sent changes no result. With no active Slack account of the caller's linked in that team nothing is pressed: `result` is `refused` and `reason` `unlinked`; `reason` is null otherwise. `session_id` names the session the proposal opened, on `started` and `already_started` alike, when the caller may read it; it is left out when they may not and when no session is open yet. The proposal's id is the `id` of GET /v1/task-proposals or the `proposal.id` of GET /v1/agents/{id}/conversation-turns/{turn_id}. Those inside the agent may press it: the workspace's admins, the agent's admins and the live members of its managing team; anyone else, a proposal of another agent's, or none, answers 404. A task started from a thread carries that thread on, so one who may not view the proposal's conversation (the proposal is `withheld` to them) is refused with 403 FORBIDDEN and `details.reason_code` `conversation_withheld`, and nothing is pressed; that decision is recorded. The console says so in its own words (ko: \"이 대화를 볼 수 있는 사람만 시작할 수 있습니다.\"). Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "StartTaskProposalResponse",
      description: "What the press came to.",
      example: {
        result: "started",
        reason: null,
        session_id: "019a0000-0000-7000-8000-0000000000e1",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/watches",
    operationId: "listWatches",
    tag: "Agents",
    summary: "What agents are watching, newest first",
    description:
      "Two kinds of row in one list, told apart by `type`. A `follow_up` is a time an agent set to look at a Slack thread again, with the fields of GET /v1/agents/{id}/follow-ups except `withheld`. A `wait` is something the agent waits for (`target`): on GitHub, the checks of a commit (`target.commit_sha`) or, where that is null, of a pull request's newest commit, a review of a pull request, or its merge; or, with `target.kind` `slack_reply`, a member's reply in the Slack thread it was set in, where `repository`, `pull_request_number`, `commit_sha`, `branch` and `url` are null. When it happens, the server starts the next turn of the session it was set in. One set in a Slack thread by an agent called there has a null `session_id`: the agent goes on in that thread (`slack_thread`), with no session. On GitHub, `target.pull_request_number` is null where the commit has no pull request; on a wait armed before an update it can also be a push whose pull request was never opened, and `target.branch` names its branch then. A wait in `state` `held` stopped for its `held_reason`. It goes on once someone writes in the session or the thread (`same_failure`), once the agent has monthly budget again (`budget`), once the session limit is raised (`session_limit`), or once the session itself runs again after it was stopped or waited for a person's answer (`work_stopped`). One an emergency stop of the agent, the channel or the workspace holds (`emergency_stopped`) does not go on when the stop is lifted: it does once a person who may give the agent that work calls it in the thread, or writes in the session or resumes it, and it then reads how things stand once. Its `expires_at` runs on meanwhile; past it the wait ends as `expired`, still with that `held_reason`, and no one is told. For `same_failure`, `held_cause` is there when its turns were refused the model: `budget` (the agent's monthly budget), `session_limit`, `unknown_price`, `limits` (more than one of them) or `mixed` (some were refused and some failed). An `ended` one has its `end_reason`: `done` (the turn it started did not wait again), `expired`, `cancelled_by_person`, `cancelled_by_agent`, `push_cancelled` (the turn that asked for the push did not complete), `place_gone` (its session closed, or in a thread the post that asked was deleted or the agent left the channel), `channel_shared` (another organization shares the thread's channel now), `repository_gone` (the agent may no longer read the repository for the thread), `asker_gone` (the person who asked may no longer use the agent or the session), `needs_person` or `restarted` (a person started the session over; GET /v1/sessions/{id}/restarts lists it to be armed again). Take any other reason or cause as unknown. A wait that ended with `needs_person` told the person who asked that its thing happened: someone not known to be a member took part in the session, so the agent goes on only once a member writes. `connection_refused` is true on a `waiting` one whose thing happened while the model provider refuses the connection the session would call: it goes on by itself once the connection works again. Newest `created_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor`, null on the last page, and a cursor that does not decode answers 400. `state` is `open` (the default) or `ended`. With `agent_id`, the list is that agent's: the workspace's admins, the agent's admins and its managing team's members see what anyone asked for, and anyone else who may see the agent sees the follow-ups of the conversations they may view and the waits they asked for. Rows set in a direct message are listed only to its person, and rows set in a private channel only to its current members, whatever the caller's role. Any other row the caller may not see is left out the same way: it is not in the page, in the counts or behind a cursor. A channel's members are confirmed with Slack in the background, so a member's first read may leave its rows out and one a few seconds later list them. An agent the caller may not see answers 404. With `session_id`, whoever may read that session sees all of its rows, whoever asked for them and also when they may not see its agent: the waits armed in it, and the follow-ups of the Slack thread it is the newest session of. A session the caller may not read is refused as GET /v1/sessions/{id} refuses it. `agent_id` and `session_id` together answer 400. With neither, the list is what the caller asked for, whichever the agent; follow-ups of an agent or a conversation they may no longer see, and waits of a session they may no longer read, are left out. A wait's `agent_id` is null for an agent the caller is not told of. Cancel a follow-up with POST /v1/agents/{id}/follow-ups/{follow_up_id}/cancel and a wait with POST /v1/waits/{wait_id}/cancel. A wait ends at `expires_at` if nothing happens. Its `note` is what the agent wrote it does next, kept only while open. Its `events` are the last 50 things that came in for it, oldest first, and what became of each: `delivered` started the turn `turn_id` of the session (null where the agent went on in a thread), `dropped` woke no one for its `drop_reason`, and `received` is kept until the wait goes on. A `drop_reason` is `not_repository_writer` (a review by someone who may not write to the repository), `not_a_person` (a bot's review, or a reply by a guest or someone of another organization), `already_a_turn` (the reply started a turn of its own, and the wait ended with it), `superseded` (the agent set the same wait again before going on from it, or a reply came before a person had it go on after an emergency stop), `target_ended` or `expired` (the wait ended first), `asker_gone` (the person who asked lost their access), or `needs_person` (the person who asked was told instead); take any other value as unknown. An event carries `checks` (how many failed, and the names of the first 20), `review` (its author and its state as GitHub names it) or `merged` (false when the pull request was closed unmerged), by its `kind`, or `push_failure` when the push the wait was on did not go through. `open_count` and `ended_count` count the rows the caller sees in each state, whatever the page holds. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListWatchesQuery",
    success: {
      status: 200,
      schema: "ListWatchesResponse",
      description: "A page of the follow-ups and waits the caller may see.",
      example: {
        items: [
          {
            type: "wait",
            wait: {
              id: "019a0000-0000-7000-8000-0000000000e1",
              agent_id: "019a0000-0000-7000-8000-0000000000b1",
              session_id: "019a0000-0000-7000-8000-000000000001",
              state: "waiting",
              held_reason: null,
              connection_refused: false,
              end_reason: null,
              target: {
                kind: "pr_checks",
                repository: "acme/api",
                pull_request_number: 491,
                commit_sha: EXAMPLE_GIT_COMMIT,
                branch: null,
                url: "https://github.com/acme/api/pull/491",
              },
              asked_by: {
                kind: "user",
                user_id: "019a0000-0000-7000-8000-0000000000a1",
              },
              created_at: "2026-12-14T05:02:00.000Z",
              expires_at: "2026-12-21T05:02:00.000Z",
              held_at: null,
              ended_at: null,
              slack_thread: {
                team_id: "T0123456",
                channel_id: "C0123456",
                thread_ts: "1763942400.000100",
                url: "https://slack.com/archives/C0123456/p1763942400000100",
              },
              note: "Fix the failing test and push again",
              events: [
                {
                  id: "019a0000-0000-7000-8000-0000000000e2",
                  kind: "pr_checks",
                  received_at: "2026-12-14T05:20:00.000Z",
                  state: "delivered",
                  drop_reason: null,
                  turn_id: "2",
                  checks: { failed_count: 1, failed: ["unit"] },
                  review: null,
                  merged: null,
                  push_failure: null,
                },
              ],
            },
          },
        ],
        next_cursor: null,
        open_count: 1,
        ended_count: 0,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/waits/{wait_id}/cancel",
    operationId: "cancelWait",
    tag: "Agents",
    summary: "Turn off a wait",
    description:
      "Ends the wait with `end_reason` `cancelled_by_person` and clears its note, so nothing starts a turn for it any more. The turn it woke that has not started is cancelled with it; one at work goes on to its end, and `turn_goes_on` is then true. Turns people asked for, or another wait woke, are not touched. Those with `routine.manage` on the agent may turn off any of its waits, and the person who asked (`asked_by.user_id`) their own. A wait the caller would not see in GET /v1/watches, or none, answers 404. Writes a `cancel_wait` receipt on the agent. A wait that had ended already is returned as it is with `receipt_id` null and nothing written, so two calls at once end it once. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "CancelWaitResponse",
      description: "Ended; the receipt, or null when it had ended already.",
      example: {
        wait: {
          id: "019a0000-0000-7000-8000-0000000000e1",
          agent_id: "019a0000-0000-7000-8000-0000000000b1",
          session_id: "019a0000-0000-7000-8000-000000000001",
          state: "ended",
          held_reason: null,
          connection_refused: false,
          end_reason: "cancelled_by_person",
          target: {
            kind: "pr_checks",
            repository: "acme/api",
            pull_request_number: 491,
            branch: null,
            url: "https://github.com/acme/api/pull/491",
          },
          asked_by: {
            kind: "user",
            user_id: "019a0000-0000-7000-8000-0000000000a1",
          },
          created_at: "2026-12-14T05:02:00.000Z",
          expires_at: "2026-12-21T05:02:00.000Z",
          held_at: null,
          ended_at: "2026-12-14T06:00:00.000Z",
          slack_thread: null,
          note: null,
          events: [],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/waits/{wait_id}/seen",
    operationId: "markWaitSeen",
    tag: "Agents",
    summary: "Mark a stopped wait as seen",
    description:
      "Takes the wait out of `stopped_waits` in GET /v1/pending-requests. It is listed there again if it stops again later. The wait itself does not change. Only the person who asked for the wait may call this; for anyone else it answers 404. Signed in; API keys are refused.",
    auth: "session",
    success: { status: 204, description: "Marked as seen." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/session-endings/{id}/seen",
    operationId: "markSessionEndingSeen",
    tag: "Sessions",
    summary: "Mark an ended session's notice as seen",
    description:
      "Takes the notice out of `session_endings` in GET /v1/pending-requests. The session does not change. Only the person the notice is for may call this; for anyone else it answers 404. Signed in; API keys are refused.",
    auth: "session",
    success: { status: 204, description: "Marked as seen." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/follow-ups",
    operationId: "listAgentFollowUps",
    tag: "Agents",
    summary: "The follow-ups the agent set in its threads, newest first",
    description:
      "The follow-ups the agent's conversation turns set: each a line to look at a Slack thread again at `due_at`, one open per thread. Newest `created_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor`, null on the last page, and a cursor that does not decode answers 400. `state` keeps those still open (`pending` or `held`) or those `ended` (`woken`, `cancelled`, `replaced` by another set in its thread, or `dropped` with its `end_reason`); without it, both. Each says when it was set, when it is due, when it was held (`held_at`) and when it ended, who asked first (`asked_by`: a Werft user with `user_id`, or `slack_user` with no Slack id), who cancelled it from the console (`ended_by_user_id`), the turn that set it and the turn it woke, and its Slack thread with a `url`. `note` is what the agent wrote it would check, kept only while open; `withheld` is always false. Whoever may see the agent reads the follow-ups of the conversations they may view, admins too: a private channel's (or one no binding calls public) only while they are a member now. `pending_count` counts the open follow-ups the caller sees, whatever the page holds. Whoever may not see the agent gets 404. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListFollowUpsQuery",
    success: {
      status: 200,
      schema: "ListFollowUpsResponse",
      description: "A page of the agent's follow-ups the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000f1",
            state: "pending",
            end_reason: null,
            due_at: "2026-11-25T00:00:00.000Z",
            created_at: "2026-11-24T00:00:09.000Z",
            ended_at: null,
            held_at: null,
            asked_by: {
              kind: "user",
              user_id: "019a0000-0000-7000-8000-0000000000a1",
            },
            ended_by_user_id: null,
            armed_turn_id: "019a0000-0000-7000-8000-0000000000c1",
            woken_turn_id: null,
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            note: "Check whether the pull request merged",
            withheld: false,
          },
        ],
        next_cursor: null,
        pending_count: 1,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/follow-ups/{follow_up_id}/cancel",
    operationId: "cancelAgentFollowUp",
    tag: "Agents",
    summary: "Cancel an open follow-up",
    description:
      "Cancels the follow-up: it ends `cancelled` with `end_reason` `cancelled_by_person`, its note cleared, and does not wake. Those with `routine.manage` on the agent may cancel any of its follow-ups, and the person who asked first (`asked_by.user_id`) their own; anyone else who may see the agent gets 403, and whoever may not, or a follow-up of another agent or none, 404. Writes a `cancel_follow_up` receipt on the agent. Two cancels at once end it once: a follow-up that had ended already, however it ended, is returned as it is with `receipt_id` null and nothing written. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "CancelFollowUpResponse",
      description: "Cancelled; the receipt, or null when it had ended already.",
      example: {
        follow_up: {
          id: "019a0000-0000-7000-8000-0000000000f1",
          state: "cancelled",
          end_reason: "cancelled_by_person",
          due_at: "2026-11-25T00:00:00.000Z",
          created_at: "2026-11-24T00:00:09.000Z",
          ended_at: "2026-11-24T01:00:00.000Z",
          held_at: null,
          asked_by: {
            kind: "user",
            user_id: "019a0000-0000-7000-8000-0000000000a1",
          },
          ended_by_user_id: "019a0000-0000-7000-8000-0000000000a1",
          armed_turn_id: "019a0000-0000-7000-8000-0000000000c1",
          woken_turn_id: null,
          slack_thread: {
            team_id: "T0123456",
            channel_id: "C0123456",
            thread_ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
          },
          note: null,
          withheld: false,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/dm/topics",
    operationId: "listDmTopics",
    tag: "Agents",
    summary: "The caller's own DM topics with the agent, newest first",
    description:
      "The topics of the signed-in person's own DM with the agent, newest `started_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. Whoever calls, a workspace's admins included, reads only their own DM: there is no way here to name another person's. With no DM with the agent yet, the page is empty; nothing is created. Each item says when the topic started, its `last_activity_at` (the latest of its start, a web message taken, a turn started or ended), its `first_message`: `source` `web` (written in the console) or `slack`, and for a web one its `preview`, the first line with text cut to 200 characters; a Slack message's text is never read here, so its `preview` is null and its `body_state` `not_loaded`; a web message whose kept text is gone has a null `preview` and `body_state` `unavailable`. `open` is true while a turn of the topic waits or runs: read again until it is false. `last_turn` is the newest turn's `state` (`waiting`, `running` or `ended`), `decision` and `end_reason`, as GET /v1/agents/{id}/dm/topics/{topic_id} gives them; null before any turn. `slack_thread` links the Slack thread once the topic has one. A topic started in Slack that no conversation turn took (an agent whose conversations were not on handed it to a task) has that Slack message as its `first_message`, and `task_session_id` names the task session its thread opened; it is null otherwise. `dm_enabled` is the agent's one-to-one conversation setting as it is now: false while it is off, when a new message would be refused and past topics are still read, and false for an agent deleted, never there, or one the caller may not see, so that such an agent answers as one never there. Only Werft's own rows are read; Slack is not called. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListDmTopicsQuery",
    success: {
      status: 200,
      schema: "ListDmTopicsResponse",
      description: "A page of the caller's own DM topics with the agent.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000d1",
            started_at: "2026-12-07T05:02:00.000Z",
            last_activity_at: "2026-12-07T05:02:09.000Z",
            first_message: {
              source: "web",
              preview: "How is the staging deploy configured?",
              body_state: null,
            },
            open: false,
            last_turn: {
              state: "ended",
              decision: "reply",
              end_reason: "decided",
            },
            slack_thread: null,
            task_session_id: null,
          },
        ],
        next_cursor: null,
        dm_enabled: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/dm/topics/{topic_id}",
    operationId: "readDmTopic",
    tag: "Agents",
    summary: "One of the caller's own DM topics: its messages and turns",
    description:
      "One topic of the signed-in person's own DM with the agent: its newest `limit` messages (default 50, at most 100), oldest first. Pass `next_cursor` back as `cursor` for the ones before; it is null when there are none. A cursor that does not decode answers 400. A topic that is not in the caller's own DM with this agent (another person's, another agent's, or none) answers 404 alike, a workspace's admins included. Each message has its `id` (the input; null only for a turn queued before inputs were kept), `source` (`web` or `slack`), `sent_at`, and `body`: a web message's text, or null with `body_state` `unavailable` once its kept text is gone; a Slack message's is not stored but read from the topic's Slack thread with the agent's app on each read (held in the API process's memory for 30 seconds, never on disk): its `body` is that text, or null with `body_state` `loading` (Slack was slow; read the topic again), `unavailable` (Slack could not be read, is rate limiting, or the topic has no Slack thread; `slack.url` opens it in Slack), `deleted` (gone from Slack) or `not_loaded` (the thread runs on past what one read of it goes through, four pages of 50 from the page's earliest Slack message; a smaller `limit`, or a `cursor`, asks of fewer at once). `slack` is its place in Slack with a `url` (a web message's once its mirror is posted); `mirror` is a web message's Slack mirror: `not_target` (no Slack account linked), `pending`, `unconfirmed` (it may or may not be in Slack; it can be sent again) or `posted`. `not_started`, on a web message no turn answered, says why: the refusal its turn start gave, kept with the message whatever the agent is now; for one whose start kept none (sent before refusals were kept), from the agent as it is now and the message's text, the first a web input's turn start would refuse it for, in that start's order:`agent_deleted`, `agent_archived`, `agent_paused`, `dm_off` (the agent's one-to-one conversations are off), `rollout_not_on`, `no_active_release`, `connection_unavailable`, `too_long` (its text is past a turn's input), or, for such a one alone, `can_start` when nothing stops it now (sending it again under its `client_message_id` starts it); null otherwise. `turns` are its tries, first first: `attempt`, `state` (`waiting` in the queue, with `waiting.since` and `waiting.reason` `queued`; `running`; or `ended`), `started_at`, `ended_at`, `decision` (`reply`, `route_to_task`, `spawn_task`, `no_reply`; null without one), `end_reason` (`decided`; `deleted`, a message it read was deleted first; `budget` or `unknown_price_tokens`, a provider call refused; `model_call_limit`, `tool_call_limit` or `time_limit`; `not_taken`, no runtime took it in time; `lease_expired`, the runtime that took it went silent; `stopped`, an admin's stop or the rollout's lowering; `dm_turned_off`, the agent's one-to-one conversations were turned off before it started; `failed`; null while it waits or runs) and `answer`, a `reply` decision's text. `topic.open` is true while a turn waits or runs: read again until it is false. A topic started in Slack that no conversation turn took has its first Slack message as a message with no turns, and `topic.task_session_id` as in the topic list. `dm_enabled` is the agent's one-to-one conversation setting as it is now (false for an agent deleted since): false, a new message would be refused, while the topic is still read. Waiting on a turn does not call Slack again unless a Slack message newer than the last read appears. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ReadDmTopicQuery",
    success: {
      status: 200,
      schema: "ReadDmTopicResponse",
      description: "The topic and a page of its messages, oldest first.",
      example: {
        topic: {
          id: "019a0000-0000-7000-8000-0000000000d1",
          started_at: "2026-12-07T05:02:00.000Z",
          open: false,
          slack_thread: null,
          task_session_id: null,
        },
        messages: [
          {
            id: "019a0000-0000-7000-8000-0000000000e1",
            source: "web",
            sent_at: "2026-12-07T05:02:00.000Z",
            body: "How is the staging deploy configured?",
            body_state: null,
            slack: null,
            mirror: "not_target",
            not_started: null,
            turns: [
              {
                id: "019a0000-0000-7000-8000-0000000000c1",
                attempt: 1,
                state: "ended",
                waiting: null,
                started_at: "2026-12-07T05:02:00.000Z",
                ended_at: "2026-12-07T05:02:09.000Z",
                decision: "reply",
                end_reason: "decided",
                answer: "The staging deploy reads its settings from …",
              },
            ],
          },
        ],
        next_cursor: null,
        dm_enabled: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/dm/messages",
    operationId: "listDmMessages",
    tag: "Agents",
    summary: "The caller's own DM with the agent, across its topics",
    description:
      "The signed-in person's own DM with the agent as one conversation: the newest `limit` messages of all its topics (default 50, at most 100), oldest first. Pass `next_cursor` back as `cursor` for the ones before; it is null when there are none. A cursor that does not decode answers 400. Each message has the fields GET /v1/agents/{id}/dm/topics/{topic_id} gives it, with its `topic_id` and `session_ids`: the sessions the message opened, in the order they opened. A session the caller may not read, or one the cleanup of unused sessions hid, is left out. A Slack message's text is read from its topic's Slack thread, as in the topic's read. `hidden_topics` lists, on every page, the topics an admin hid, with when each began and was hidden and, when the caller had asked for it, when they asked, with whether its content is being deleted or was and whether its messages are in Slack; nothing of them is among the messages. `open` is true while a turn of any topic waits or runs: read again until it is false. `dm_enabled` and `rollout_on` are as in the topic list. Whoever calls, a workspace's admins included, reads only their own DM: there is no way here to name another person's. With no DM with the agent yet, or for an agent the caller may not see, the page is empty and nothing is created. A signed-in person only; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListDmMessagesQuery",
    success: {
      status: 200,
      schema: "ListDmMessagesResponse",
      description: "A page of the caller's own DM, oldest first.",
      example: {
        messages: [
          {
            id: "019a0000-0000-7000-8000-0000000000e1",
            topic_id: "019a0000-0000-7000-8000-0000000000d1",
            session_ids: [],
            source: "web",
            sent_at: "2026-12-07T05:02:00.000Z",
            body: "How is the staging deploy configured?",
            body_state: null,
            slack: null,
            mirror: "not_target",
            not_started: null,
            turns: [
              {
                id: "019a0000-0000-7000-8000-0000000000c1",
                attempt: 1,
                state: "ended",
                waiting: null,
                started_at: "2026-12-07T05:02:00.000Z",
                ended_at: "2026-12-07T05:02:09.000Z",
                decision: "reply",
                end_reason: "decided",
                answer: "The staging deploy reads its settings from …",
              },
            ],
          },
        ],
        next_cursor: null,
        open: false,
        dm_enabled: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/dm/messages",
    operationId: "postDmMessage",
    tag: "Agents",
    summary: "Write to the agent in the caller's own DM",
    description:
      "Writes a message from the signed-in person to the agent in their own DM: `topic_id` null opens a new topic, otherwise the message goes to that topic of the caller's DM with the agent. The DM is made on the first message. `client_message_id` keys the message per agent and person, with no expiry: sent again with the same `body` and `topic_id` it answers the same message and starts no second turn; with another `body` or another `topic_id` it answers 409 `IDEMPOTENCY_CONFLICT` and keeps nothing, null and the topic it opened counting as another `topic_id`. While one-to-one conversations are off, a key sent before answers 409 `dm_off` as a new one does, not its message. `body` is 1 to 16,000 characters, as a turn's input takes it, holding no NUL and no lone surrogate (400), which the database would not keep as sent. A message taken is kept, and becomes a turn of its topic queued for the agent, paid from the agent's monthly budget; read GET /v1/agents/{id}/dm/topics/{topic_id} for its answer. The answer has the message's `id`, its `topic_id` and `seq` (from 1 in the topic), `mirror` (its Slack mirror: `pending`, or `not_target` with no Slack account linked) and `not_started`: null when its turn is queued, or why no turn started, in the words of the topic's read (`agent_paused`, `rollout_not_on`, `no_active_release`, …); such a message stays, and sending it again under its `client_message_id` once nothing stops it starts it. Who may not use the agent is refused before anything is kept: 403 with `details.reason_code` `agent_private` when they may see the agent, 404 as for an agent never there when they may not. While the agent's one-to-one conversations are off it answers 409 `AGENT_NOT_RUNNABLE` with `details.reason_code` `dm_off` and keeps nothing, no DM made either. A signed-in person only; API keys are refused before the body is read.",
    auth: "session",
    body: "PostDmMessageRequest",
    requestExample: {
      topic_id: null,
      client_message_id: "web-6f1c2a",
      body: "How is the staging deploy configured?",
    },
    success: {
      status: 201,
      schema: "PostDmMessageResponse",
      description:
        "Taken, or the same message again for a `client_message_id` sent before with the same body and `topic_id`.",
      example: {
        id: "019a0000-0000-7000-8000-0000000000e1",
        topic_id: "019a0000-0000-7000-8000-0000000000d1",
        seq: 1,
        mirror: "not_target",
        not_started: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["AGENT_NOT_RUNNABLE", "IDEMPOTENCY_CONFLICT"] },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is `dm_off` (the agent's one-to-one conversations are off) or `agent_budget_zero` (its monthly budget is 0). Nothing is kept.",
      IDEMPOTENCY_CONFLICT:
        "Here the key is `client_message_id`, sent before with another `body` or `topic_id`.",
      NOT_FOUND:
        "The agent is not there or the caller may not see it, or `topic_id` is not a topic of the caller's DM with it.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/dm/messages/{message_id}/mirror",
    operationId: "resendDmMirror",
    tag: "Agents",
    summary: "Send a DM message's unconfirmed Slack mirror again",
    description:
      "Sends the Slack mirror of the caller's own web message again when its `mirror` is `unconfirmed` (it may or may not be in Slack): the message stays the one it is, and its `mirror` is `pending` again. Nothing sends it again on its own. Its `mirror` not `unconfirmed` (Slack has it, or a send is on its way) answers 409 `REVISION_CONFLICT` with `details.reason_code` `not_unconfirmed` and sends nothing. A message that is not the caller's own in their DM with the agent answers 404, and no DM is made. Judged as writing to the DM: one who may no longer use the agent is refused. A signed-in person only; API keys are refused.",
    auth: "session",
    success: {
      status: 202,
      schema: "ResendDmMirrorResponse",
      description: "A new mirror is on its way.",
      example: { mirror: "pending" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the message's `mirror` is not `unconfirmed` (`details.reason_code: not_unconfirmed`).",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/refusals",
    operationId: "listMemoryHarvestRefusals",
    tag: "Agents",
    summary:
      "What harvests left out of the agent's memory folder, newest first",
    description:
      "The files a turn's harvest did not take into the agent's memory folder, and the turns refused whole, newest `last_at` first (ties by path, then by the body's hash, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. One item stands for one path and body: the same body refused again moves its `last_at` and takes the latest `reason`; `first_at` stays. `path` is as the refusal recorded it: relative to the folder, cut to 200 characters, a control character written as the `%XX` of its UTF-8 bytes, a name that is no UTF-8 written with `%XX` too, a directory ending in `/`, and `(turn)` for a turn refused whole, whose `reason` is why (`no_turn`, `other_agent`, `memory_off`, `memory_not_mounted` or `turn_not_read_write`). A file's `reason` is `path`, `size`, `file_count`, `folder_size`, `secret`, `variable_value`, `sources_overflow`, `source_deleted` or `check_failed`. A `size` refusal's `cause` says which body was over 32 KiB: `handed_in` (the body the turn handed in, or only its name for being over), `merged` (the body merged with another session's changes) or `held_apart` (the turn's body, kept as a revision beside the folder's file; see `GET /v1/agents/{id}/memory/held`); it is null for every other reason, and for a row recorded before the cause was. The body and its hash are never returned, nor the file's size. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListMemoryHarvestRefusalsQuery",
    success: {
      status: 200,
      schema: "ListMemoryHarvestRefusalsResponse",
      description: "A page of the agent's harvest refusals.",
      example: {
        items: [
          {
            path: "(turn)",
            reason: "turn_not_read_write",
            cause: null,
            first_at: "2026-12-03T00:00:09.000Z",
            last_at: "2026-12-03T00:00:09.000Z",
          },
          {
            path: "notes/big.md",
            reason: "size",
            cause: "merged",
            first_at: "2026-12-02T00:00:00.000Z",
            last_at: "2026-12-02T00:00:05.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/held",
    operationId: "listMemoryHeldRevisions",
    tag: "Agents",
    summary: "Revisions held outside the agent's memory folder, newest first",
    description:
      "Revisions of the agent's memory files that a harvest wrote but did not put in the folder, newest `created_at` first (ties by document, then by revision, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. `cause` is `held_apart` for a turn's file that could not be lined up with what another session wrote to it since (the folder keeps the other session's file), or `instructions` for one held for text that looks like instructions or hidden characters. `session_id` and `turn_id` name the turn whose harvest wrote it; both are null when none is named or you cannot see the session. No body: read one revision at a time with `GET /v1/agents/{id}/memory/held/{document_id}/{revision}`. Nothing here lets a revision into the folder. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    query: "ListMemoryHeldRevisionsQuery",
    success: {
      status: 200,
      schema: "ListMemoryHeldRevisionsResponse",
      description: "A page of the agent's held revisions.",
      example: {
        items: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            path: "notes/plan.md",
            revision: 4,
            cause: "held_apart",
            session_id: "019a0000-0000-7000-8000-0000000000e1",
            turn_id: 2,
            created_at: "2026-12-03T00:00:09.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/held/{document_id}/{revision}",
    operationId: "getMemoryHeldRevision",
    tag: "Agents",
    summary:
      "One revision held outside the agent's memory folder, with its body",
    description:
      "The held revision `GET /v1/agents/{id}/memory/held` lists, with its `body` as the harvest wrote it. 404 when the agent's folder holds no such revision apart, including one since let in. Nothing here lets it in. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "MemoryHeldRevisionResponse",
      description: "The held revision and its body.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        path: "notes/plan.md",
        revision: 4,
        cause: "held_apart",
        session_id: "019a0000-0000-7000-8000-0000000000e1",
        turn_id: 2,
        created_at: "2026-12-03T00:00:09.000Z",
        body: "# Plan\n- ship the release on Friday\n",
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/index",
    operationId: "getMemoryIndex",
    tag: "Agents",
    summary: "How long the agent's MEMORY.md is against what a session loads",
    description:
      "The size of the agent's index file `MEMORY.md` as the folder holds it: `bytes` in UTF-8, and, of the file with its ends trimmed as the engine counts them, `lines` and `length` in UTF-16 code units (a character outside the Basic Multilingual Plane, such as an emoji, counts two). `over` when it is past 200 lines or a `length` of 24,000, beyond which a session loads only its beginning. `index` is null when the folder has no `MEMORY.md`. Never the body. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "MemoryIndexResponse",
      description: "The index file's size, or null.",
      example: {
        index: { bytes: 25600, length: 25440, lines: 160, over: true },
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase",
    operationId: "eraseMemoryRevision",
    tag: "Agents",
    summary: "Erase the text of an earlier revision of an agent's memory file",
    description:
      "Erases the text of one revision of an agent's memory file that is not the file's current revision. Its body is overwritten in the database with nothing and its unmerged lines are dropped, so no read carries it again: `GET /v1/agents/{id}/memory/held/{document_id}/{revision}` answers an empty `body`, and a harvest request a worker sends again is answered without it. The revision keeps its place: its number, time and author, and the hash of its body (never returned; a short body can still be confirmed by hashing a guess). `erased_at` and `erased_by` say when and who, here and in `GET /v1/agents/{id}/memory/held`, and one receipt `erase_memory_revision` records the erasure with the file's id and the revision number only. Asking again answers the first erasure and writes no second receipt. The file's current revision is refused with 409; a revision the agent's folder does not have is 404. The erasure is first recorded in the object store, so that it is made again when a database backup from before it is restored; the record names the file's id and the revision, never the text or the person. When the object store refuses that record, nothing is erased and the answer is 503 `BACKEND_UNAVAILABLE` with `details.reason_code` `deletion_record_not_written`. When the store does not answer within 4 seconds, or it is not known whether it has the record, the answer is the same 503 with `deletion_record_unconfirmed`: the text is still there, and the API erases it when it next starts if the record was stored. The same call can be sent again after either. An installation without an object store keeps no such record. `erased_by` is null when the text was erased again after a restore. What this does not reach: the records of the sessions that read the revision keep what the engine read (their events and checkpoints; deleting the session or its retention period removes them), the memory folder of an attempt running now keeps it until the attempt ends, and database backups, WAL and rows not yet vacuumed keep it until they are rotated. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    idempotent: false,
    success: {
      status: 200,
      schema: "EraseMemoryRevisionResponse",
      description:
        "The revision, with when and by whom its text was erased. `erased_by` is null for one erased again after a restore.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 4,
        erased_at: "2026-12-05T00:00:09.000Z",
        erased_by: {
          id: "019a0000-0000-7000-8000-0000000000a1",
          name: "Dana Kim",
        },
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["MEMORY_REVISION_CURRENT"] },
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/unplaced",
    operationId: "listMemoryUnplacedFiles",
    tag: "Agents",
    summary: "The agent's memory files that no folder could be chosen for",
    description:
      "The files of the agent's memory from before it had folders that are in none of them, newest first, all in one answer (an agent had one folder of at most 200 files). No session reads them until someone who manages the agent moves them to a folder. `revision` is the file's current one, which moving and deleting name. `name` and `description` are those of the file's front matter, null for none. `movable` is false for a file that can only be read and deleted for now. A file the caller may not be told of is not in the list and is not counted. No body: read one file at a time with `GET /v1/agents/{id}/memory/unplaced/{document_id}`. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListMemoryUnplacedFilesResponse",
      description: "The files in no folder.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            path: "notice-tone.md",
            revision: 3,
            name: "How notices are written",
            description: "Short, never an apology first",
            movable: true,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory/unplaced/{document_id}",
    operationId: "getMemoryUnplacedFile",
    tag: "Agents",
    summary: "One memory file that is in no folder, with its body",
    description:
      "A file `GET /v1/agents/{id}/memory/unplaced` lists, with its `body` as it stands, front matter included. 404 when it is in a folder by now, is gone, or is not the caller's to see. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "MemoryUnplacedFileResponse",
      description: "The file and its body.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        path: "notice-tone.md",
        revision: 3,
        name: "How notices are written",
        description: "Short, never an apology first",
        movable: true,
        body: "---\nname: How notices are written\ndescription: Short, never an apology first\n---\n- One thing in each sentence\n",
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/memory/unplaced/preview",
    operationId: "previewMemoryUnplacedFiles",
    tag: "Agents",
    summary: "Who would hear memory files, and which sessions have them",
    description:
      "What to know before moving or deleting the files of `document_ids`. `destinations` are the folders they can be moved to: `everyone`'s, used when the agent answers any member, and the managing `team`'s, used only when it answers those inside the agent; the team's is left out while no team manages the agent. `people_count` counts those who would hear the files there, and `people` names the first 20 of them. `running_sessions` counts the sessions running now that were handed one of the files: each knows it until it ends. An id that is not the caller's to see counts for nothing. Admins and the agent's admins; API keys are refused. It changes nothing.",
    auth: "session",
    idempotent: false,
    body: "PreviewMemoryUnplacedFilesRequest",
    requestExample: {
      document_ids: ["019a0000-0000-7000-8000-0000000000d1"],
    },
    success: {
      status: 200,
      schema: "PreviewMemoryUnplacedFilesResponse",
      description: "The folders, who hears them, and the running sessions.",
      example: {
        destinations: [
          {
            kind: "team",
            team_id: "019a0000-0000-7000-8000-0000000000c1",
            team_name: "Payments",
            people_count: 1,
            people: [
              {
                id: "019a0000-0000-7000-8000-0000000000a1",
                name: "Dana Kim",
              },
            ],
          },
        ],
        running_sessions: 0,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/memory/unplaced/move",
    operationId: "moveMemoryUnplacedFiles",
    tag: "Agents",
    summary: "Move memory files that are in no folder to one",
    description:
      "Puts files in the folder of `everyone` or of the managing `team`, which sessions that start from then on read there. Each file is judged on its own and answered in the order given: one that was moved has the `receipt_id` of its `move_memory_file` receipt, which `POST /v1/agents/{id}/memory/unplaced/move-back` takes; one that was left as it was says why in `refused`: `changed` (it has another current revision than the `revision` given), `not_found` (in a folder by now, gone, or not the caller's to see), `not_movable`, `name_taken` (the folder has a file of its path) or `no_room`. The file's text and revisions are not touched. A `team_id` that is not the team managing the agent now is 409 `REVISION_CONFLICT` with `details.reason_code` `team_changed`, and nothing is moved. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: "MoveMemoryUnplacedFilesRequest",
    requestExample: {
      to: { kind: "team", team_id: "019a0000-0000-7000-8000-0000000000c1" },
      files: [
        { document_id: "019a0000-0000-7000-8000-0000000000d1", revision: 3 },
      ],
    },
    success: {
      status: 200,
      schema: "MoveMemoryUnplacedFilesResponse",
      description: "What became of each file.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            receipt_id: "019a0000-0000-7000-8000-0000000000f1",
            refused: null,
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here another team manages the agent now (`details.reason_code: team_changed`).",
    },
  },
  {
    method: "post",
    path: "/v1/agents/{id}/memory/unplaced/move-back",
    operationId: "moveMemoryFilesBack",
    tag: "Agents",
    summary: "Take moved memory files out of the folder again",
    description:
      "Undoes moves by their `receipt_ids`: each file is in no folder again, and a `move_memory_file_back` receipt records it. A file written since it was moved, or moved again, stays where it is and is answered `changed`; one that is gone, or not the caller's to see, `not_found`. Answers already given are not taken back, and a session running now knows the file until it ends. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: "MoveMemoryFilesBackRequest",
    requestExample: {
      receipt_ids: ["019a0000-0000-7000-8000-0000000000f1"],
    },
    success: {
      status: 200,
      schema: "MoveMemoryFilesBackResponse",
      description: "What became of each move.",
      example: {
        files: [
          {
            receipt_id: "019a0000-0000-7000-8000-0000000000f1",
            refused: null,
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/memory/unplaced/delete",
    operationId: "deleteMemoryUnplacedFiles",
    tag: "Agents",
    summary: "Delete memory files that are in no folder, for good",
    description:
      "Deletes the files with every revision; there is no way back. Each is answered in the order given: null in `refused` for one that is deleted, `changed` for one with another current revision than the `revision` given, `not_found` for one in a folder by now, gone, or not the caller's to see. A `purge_memory_file` receipt records each, with its id and a hash of its body, never its text or path. A session running now that was handed the file knows it until it ends, and what it makes of the file is not taken. The deletion is first recorded in the object store, so that it is made again when a database backup from before it is restored; when that record cannot be written, nothing is deleted and the answer is 503 `BACKEND_UNAVAILABLE` with `details.reason_code` `deletion_record_not_written`, or `deletion_record_unconfirmed` when it is not known whether the store has it. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: "DeleteMemoryUnplacedFilesRequest",
    requestExample: {
      files: [
        { document_id: "019a0000-0000-7000-8000-0000000000d1", revision: 3 },
      ],
    },
    success: {
      status: 200,
      schema: "DeleteMemoryUnplacedFilesResponse",
      description: "What became of each file.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            refused: null,
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/memory-access",
    operationId: "getAgentMemoryAccess",
    tag: "Agents",
    summary: "The agent's memory setting and the workspace's ceiling",
    description:
      "`memory_access` is the agent's own setting (`off` by default, `read_only` or `read_write`), `workspace_ceiling` the workspace's ceiling over every agent's (`read_write` by default). A turn gets no more than the lower of the two, and each turn is then judged by where it is asked. The setting may sit above the ceiling when the ceiling was lowered after it was saved: it is left as it was, and comes back into force when the ceiling is raised again. Admins and the agent's admins, signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentMemoryAccessResponse",
      description: "The setting and the ceiling.",
      example: { memory_access: "read_write", workspace_ceiling: "read_write" },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/memory-access",
    operationId: "putAgentMemoryAccess",
    tag: "Agents",
    summary: "Turn the agent's memory off, to read only, or to read and write",
    description:
      "Saves the agent's own memory setting on the agent; it makes no new settings version. A value above the workspace's ceiling is 400 `MEMORY_ACCESS_ABOVE_CEILING`, the value already stored included; `off` is always taken. Turning memory off keeps the folder's files: a session started afterwards does not mount it. A change writes a `set_agent_memory_access` receipt with `memory_access_before` and `memory_access_after` in its result; saving the value already stored writes none. Admins and the agent's admins, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: "PutAgentMemoryAccessRequest",
    requestExample: { memory_access: "read_write" },
    success: {
      status: 200,
      schema: "AgentMemoryAccessResponse",
      description: "Saved; the setting and the ceiling as they are now.",
      example: { memory_access: "read_write", workspace_ceiling: "read_write" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorCodes: { 400: ["BAD_REQUEST", "MEMORY_ACCESS_ABOVE_CEILING"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/dm/settings",
    operationId: "putAgentDmSettings",
    tag: "Agents",
    summary: "Turn the agent's one-to-one conversations on or off",
    description:
      "Saves on the agent whether people who may use it can talk with it one to one, in the web console's DMs and in Slack DMs alike; it makes no new settings version, applies at once, and the agent's `dm_enabled` reads it. A new agent starts on. Turned off, a Slack DM to the agent starts no turn and its writer is told once a UTC day that the agent is not taking one-to-one conversations; the agent's DM turns not started yet (queued, or waiting to be tried again), a web message's as a Slack DM's, end unanswered as `dm_turned_off`, each of their Slack threads told the same line once and a web message's turn reading `end_reason` `dm_turned_off` in the DM reads; its channel turns go on; a turn a runtime took goes on to its answer, and open work goes on. Turned on, DMs written after it are taken; nothing ended comes back. Each of the agent's live Slack DM bindings takes the same `mode`. A change writes a `set_agent_dm_enabled` receipt with `dm_enabled_before`, `dm_enabled_after`, `cancelled_turns` and `untold_threads` in its result; saving the value already stored writes none. Admins and the agent's admins, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: "AgentDmSettings",
    requestExample: { dm_enabled: false },
    success: {
      status: 200,
      schema: "AgentDmSettings",
      description: "Saved; the setting as it is now.",
      example: { dm_enabled: false },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/web-search",
    operationId: "getAgentWebSearch",
    tag: "Agents",
    summary: "Read whether the agent may use WebSearch",
    description:
      "`web_search_off` is the agent's own switch; `workspace_web_search` is its workspace's. The agent's sessions have WebSearch only while the workspace's is on and the agent's is not off. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentWebSearch",
      description: "The agent's switch and its workspace's.",
      example: { web_search_off: false, workspace_web_search: true },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/web-search",
    operationId: "putAgentWebSearch",
    tag: "Agents",
    summary: "Turn WebSearch off or back on for one agent (admin)",
    description:
      "Saves on the agent whether its sessions are kept from WebSearch while their workspace has it on; it makes no new settings version. A session claimed from then on runs without the tool, and its model calls carrying the web search tool are refused at the egress proxy from the next call on. Turned back on, the agent follows its workspace again; while the workspace has WebSearch off this changes nothing. A change writes a `set_agent_web_search` receipt with `web_search_off_before` and `web_search_off_after`; saving the value already stored writes none. Admins of the workspace, signed in; the agent's admins, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: "AgentWebSearchRequest",
    requestExample: { web_search_off: true },
    success: {
      status: 200,
      schema: "AgentWebSearch",
      description: "Saved; the setting as it is now.",
      example: { web_search_off: true, workspace_web_search: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/channel-search",
    operationId: "getAgentChannelSearch",
    tag: "Agents",
    summary: "Read whether the agent may search public Slack channels",
    description:
      "`channel_search_off` is the agent's own switch; `workspace_channel_search` is its workspace's. The agent searches only while the workspace's is on and the agent's is not off, and only once its Slack app holds the bot scope `search:read.public`. An app is asked for that scope only while both switches let the agent search, so turning one on later may leave its app waiting for one more approval in Slack. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentChannelSearch",
      description: "The agent's switch and its workspace's.",
      example: { channel_search_off: false, workspace_channel_search: true },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/channel-search",
    operationId: "putAgentChannelSearch",
    tag: "Agents",
    summary:
      "Turn search of public Slack channels off or on for one agent (admin)",
    description:
      "Saves on the agent whether it is kept from searching public Slack channels while its workspace lets it; it saves no new settings and applies from the next search. While off, the agent reads only the channels it is in. Turned back on, the agent follows its workspace again; while the workspace has it off, turning one agent on is 400 `workspace_channel_search_off`. A change writes a `set_agent_channel_search` receipt with `channel_search_off_before` and `channel_search_off_after`; saving the value already stored writes none. Admins of the workspace, signed in; the agent's admins, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: "AgentChannelSearchRequest",
    requestExample: { channel_search_off: true },
    success: {
      status: 200,
      schema: "AgentChannelSearch",
      description: "Saved; the setting as it is now.",
      example: { channel_search_off: true, workspace_channel_search: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/public-web-read",
    operationId: "getAgentPublicWebRead",
    tag: "Agents",
    summary: "Read whether the agent may read unlisted public addresses",
    description:
      "`public_web_read` is the agent's own switch; `workspace_public_web_read` is its workspace's. The agent's sessions have public web read when either is on. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentPublicWebRead",
      description: "The agent's switch and its workspace's.",
      example: { public_web_read: false, workspace_public_web_read: false },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/public-web-read",
    operationId: "putAgentPublicWebRead",
    tag: "Agents",
    summary: "Turn public web read on or off for one agent (admin)",
    description:
      "Saves the agent's own switch; it makes no new settings version. While on, the egress proxy opens a public address that no allowed address lists to the agent's sessions, for GET, HEAD and OPTIONS requests only, as the workspace's switch does (POST /v1/workspaces/{id}/public-web-read). Turning it off changes nothing while the workspace's switch is on. A change writes a `set_agent_public_web_read` receipt with `public_web_read_before` and `public_web_read_after`; saving the value already stored writes none. Admins of the workspace, signed in; the agent's admins, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: "PublicWebReadRequest",
    requestExample: { public_web_read: true },
    success: {
      status: 200,
      schema: "AgentPublicWebRead",
      description: "Saved; the setting as it is now.",
      example: { public_web_read: true, workspace_public_web_read: false },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/emergency-stop",
    operationId: "previewAgentEmergencyStop",
    tag: "Agents",
    summary: "Count what an emergency stop of the agent would stop",
    description:
      "How many of the agent's sessions have not ended (`open_sessions`), and how many of its turns, in sessions and conversations, are under way (`running_turns`), as of this read. The counts cover sessions the caller may not see, since the stop reaches them too, and name none of them. For whoever may stop the agent: admins and the agent's admins, signed in; anyone else is 403, API keys too. An id that is no agent of this workspace, or a deleted one, is 404. Changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentEmergencyStopPreview",
      description: "The counts now; more may start before the stop.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        open_sessions: 6,
        running_turns: 1,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/emergency-stop",
    operationId: "emergencyStopAgent",
    tag: "Agents",
    summary: "Stop all of the agent's work at once",
    description:
      "The agent goes `paused` and records who stopped it, when and the `reason` (required; empty or blank answers 400). In the same transaction every open task session of the agent, in any channel, DM, web or API session alike, is stopped as an emergency stop of a Slack channel stops its own: its running turn ends `failed` with `terminal_reason` `emergency_stopped`, its queued input is cancelled and its worker is fenced out at once. One with a committed checkpoint is paused with `pause_reason` `emergency_stopped`; one waiting on a recovery decision or a resume keeps its state, its queued input cancelled. Each turn it cut is answered in its Slack threads as a turn a stop of one session ends; no other line is posted. Every approval and question those sessions wait on (a parked one too, answered or not) is cancelled: each settles `cancelled` and gets a failed `answer` receipt with `reason_code: agent_emergency_stopped` (one already answered fails its own receipt instead), never takes an answer again, even once the agent is on, and its Slack card loses its buttons and says the agent's emergency stop cancelled it. Every conversation turn of the agent, running or waiting in the queue, ends without a decision, and every post of the agent not yet sent is cancelled. While the stop holds the agent starts no new session, on the web, the API or Slack (409 `AGENT_NOT_RUNNABLE`), and takes no conversation turn; none of its sessions takes a message, a resume or a `start_fresh` or `retry_restore` recovery decision (403 FORBIDDEN), until it is turned on again (POST /v1/agents/{id}/reenable). A paused session resumes only after that, when a person resumes it; its cut-off turn goes on only from its [Continue] (POST /v1/sessions/{id}/turns/{turn_id}/continue), never by itself. The answer is the counts of sessions, turns and posts stopped: nothing written in the agent's sessions. An agent stopped already answers 409 REVISION_CONFLICT. Admins and the agent's admins, signed in; API keys are refused. Writes an `emergency_stop_agent` receipt with the reason, the counts and `cancelled_requests`.",
    auth: "session",
    body: "AgentEmergencyStopRequest",
    requestExample: { reason: "The agent may be leaking a customer's data" },
    success: {
      status: 200,
      schema: "AgentEmergencyStopResponse",
      description: "What the stop ended.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        stopped: { sessions: 2, turns: 3, posts: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/reenable",
    operationId: "reenableAgent",
    tag: "Agents",
    summary: "Turn an emergency-stopped agent on again",
    description:
      "Ends the agent's emergency stop: it is `active` again and starts sessions and conversation turns as before. The `reason` is required (empty or blank answers 400). Sessions the stop paused stay paused: each goes on only when a person resumes it, and its cut-off turn only from its [Continue]. What the stop cancelled stays cancelled. An agent no stop holds answers 200 with a null `receipt_id` and nothing written, so a second call changes nothing. Admins and the agent's admins, signed in; API keys are refused. Writes a `reenable_agent` receipt with the reason and the stop it ended.",
    auth: "session",
    body: "AgentEmergencyStopRequest",
    requestExample: { reason: "The leak is closed" },
    success: {
      status: 200,
      schema: "ReenableAgentResponse",
      description:
        "The agent, on again; `receipt_id` is null when it was not stopped.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/budget-limit",
    operationId: "getAgentBudgetLimit",
    tag: "Agents",
    summary: "An agent's monthly budget",
    description:
      "Admins and the agent's admins (`agent.budget_read`); anyone else is 403. An id that is no live agent of this workspace is 404. The budget is what the agent may spend each month in USD, months cut in the installation's budget time zone (`usage.time_zone`). It is 0 until an admin sets it, and at 0 the agent does not run for anyone. `revision` is opaque: compare it, never read it as a number or a time. It changes on every write of the budget and is `null` while none was ever set.\n\n`usage` is the agent's account this month. `cost_usd.spent` is taken from the budget and is the sum of two parts: `billed`, what the provider charges, and `converted`, what calls on connections nobody is billed for (`billing: none`) would have cost at the model's list price. A call settled from an estimate counts too. `reserved` is what running calls hold. `agent_stopped` judges `spent` and `reserved` together against `agent_stop_percent` of the budget, where the agent's own work stops, and `stopped` against all of it.\n\n`unpriced_model` names the model the agent runs on when nothing prices it: its calls take nothing from the budget until an admin enters its rates (`PUT /v1/installation/settings/connections/{id}/model-billing`). It is `null` otherwise.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentBudgetLimitResponse",
      description: "The agent's budget and its account this month.",
      example: {
        agent_id: EXAMPLE_AGENT_ID,
        limit: { cost_usd: 50 },
        revision: "1764892800123456",
        usage: {
          period_start: "2026-12-01",
          time_zone: "Asia/Seoul",
          agent_stop_percent: 80,
          estimated_call_count: 1,
          cost_usd: {
            spent: 41.6,
            billed: 30.2,
            converted: 11.4,
            reserved: 0.5,
            agent_stopped: true,
            stopped: false,
          },
          tokens: { spent: 1250000, reserved: 8000 },
        },
        unpriced_model: null,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/budget-limit",
    operationId: "putAgentBudgetLimit",
    tag: "Agents",
    summary: "Set an agent's monthly budget",
    description:
      "Admins (`agent.budget.manage`); the agent's admins and anyone else are 403. An id that is no live agent of this workspace is 404. `cost_usd` is the new budget in USD, kept to six decimals (an amount below 0.0000005 is kept as 0). There is no unlimited budget. At 0 the agent stops for everyone: it starts nothing new, and its open sessions stop at their next model call. The budget holds from the next model call on, against what the agent has spent and holds this month, so raising it lets the agent run at once. It is no part of the saved settings. Writes a `set_agent_budget_limit` receipt with the budget before and after unless nothing changed (`receipt_id` null). Send the `revision` you read as `expected_revision` (`null` when it was `null`): a budget changed since (another tab, another admin) is 409 REVISION_CONFLICT and nothing is written. Left out, the budget is replaced whatever it is now.",
    auth: "session",
    body: "PutAgentBudgetLimitRequest",
    requestExample: {
      cost_usd: 50,
      expected_revision: "1764892800123456",
    },
    success: {
      status: 200,
      schema: "PutAgentBudgetLimitResponse",
      description: "The budget now held.",
      example: {
        agent_id: EXAMPLE_AGENT_ID,
        limit: { cost_usd: 50 },
        revision: "1764892800234567",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
  },
  {
    method: "get",
    path: "/v1/agent-budgets",
    operationId: "listAgentBudgets",
    tag: "Agents",
    summary: "Every agent's monthly budget",
    description:
      "Admins only. An agent's admins read their own agent with `GET /v1/agents/{id}/budget-limit` and are 403 here, as is anyone else.\n\nLists every agent of this workspace that is not deleted, drafts included, with the fields of that route plus the agent's `name`, its managing `team` and `days`.\n\n`days` is what the agent's account was charged each day this month, cut in `usage.time_zone`. Days with no charge are left out. A call counts on the day it ended, and a corrected amount that arrives later counts on the day it came, so a day can be negative. The days add up to `usage.cost_usd.spent` and `usage.tokens.spent`.\n\nSorted by `name`, then `agent_id`, `limit` per page. Pass `next_cursor` back as `cursor` for the next page. It is null on the last one. An agent renamed while you page can show twice or not at all.",
    auth: "session",
    query: "ListAgentBudgetsQuery",
    success: {
      status: 200,
      schema: "ListAgentBudgetsResponse",
      description: "A page of the workspace's agents and their budgets.",
      example: {
        items: [
          {
            agent_id: EXAMPLE_AGENT_ID,
            name: "release keeper",
            team: { id: EXAMPLE_TEAM_ID, name: EXAMPLE_TEAM.name },
            limit: { cost_usd: 50 },
            revision: "1764892800123456",
            usage: {
              period_start: "2026-12-01",
              time_zone: "Asia/Seoul",
              agent_stop_percent: 80,
              estimated_call_count: 0,
              cost_usd: {
                spent: 12.75,
                billed: 8.25,
                converted: 4.5,
                reserved: 0.5,
                agent_stopped: false,
                stopped: false,
              },
              tokens: { spent: 410000, reserved: 8000 },
            },
            unpriced_model: null,
            days: [
              { date: "2026-12-01", cost_usd: 4.5, tokens: 150000 },
              { date: "2026-12-03", cost_usd: 8.25, tokens: 260000 },
            ],
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/agent-budget-alerts",
    operationId: "listAgentBudgetAlerts",
    tag: "Agents",
    summary: "Agents stopped by their monthly budget",
    description:
      "Lists agents whose monthly budget has stopped some or all of their work, one alert per agent, oldest first. Workspace admins see every agent, and an agent's admins see their own. Anyone else gets an empty list.\n\n`percent` is 80 when the agent's own work has stopped (routines, watched items, stepping into conversations) and 100 when work that people, API keys and Slack bots ask for has stopped too. With `short`, that share is not reached: some of the budget is left, but too little for one call.\n\nAn alert goes away when the month ends, or when the budget is raised enough for the work to go on. An agent with a budget of 0 has none.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAgentBudgetAlertsResponse",
      description: "The alerts of the agents you may read.",
      example: {
        items: [
          {
            agent_id: EXAMPLE_AGENT_ID,
            agent_name: "release keeper",
            percent: 80,
            period_start: "2026-12-01",
            reached_at: "2026-12-14T11:20:00.000Z",
          },
        ],
      },
    },
    errors: [401, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/routines",
    operationId: "listAgentRoutines",
    tag: "Agents",
    summary: "The agent's routines",
    description: `The agent's routines that are on or paused, newest first, with \`on_count\`, how many are on, and \`runs_within_day\`, how many runs those have in the next 24 hours, a \`look_around\` routine counted as a \`task\` one is. The counts are only shown: no number of routines or runs is refused. ${ROUTINE_WHO_SEES} Signed in; API keys are refused. It changes nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ListRoutinesResponse",
      description: "The routines and the counts.",
      example: { on_count: 1, runs_within_day: 1, items: [EXAMPLE_ROUTINE] },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/routines/preview",
    operationId: "previewAgentRoutine",
    tag: "Agents",
    summary: "The counts the agent would show with one more routine",
    description:
      "`on_count` and `runs_within_day` as the agent's routine list would show them with this routine on, counted in, whatever its `kind`. Nothing is saved and nothing is refused for its count. Judged as making it: the workspace's admins, the agent's admins and its managing team's members who may start work through the binding (`session.submit` on it). The binding must be the agent's and live, in a Slack channel; a DM binding is 400 `binding_not_channel`. A time zone not known here, a date not on the calendar, or a schedule that can never run is 400 with `details.reason_code`. Signed in; API keys are refused.",
    auth: "session",
    body: "PreviewRoutineRequest",
    requestExample: {
      schedule: { kind: "weekdays", time: "09:00" },
      time_zone: "Asia/Seoul",
      binding_id: "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20",
    },
    success: {
      status: 200,
      schema: "RoutineCounts",
      description: "The counts with this routine in.",
      example: { on_count: 2, runs_within_day: 2 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/routines",
    operationId: "createAgentRoutine",
    tag: "Agents",
    summary: "Make a routine: the agent's task on a schedule in a channel",
    description:
      "Turns a routine on: at each scheduled time the agent is asked `instructions` in the binding's Slack channel, in a new thread under a notice each run, or in `thread_ts` when given. A `thread_ts` is asked of Slack with the agent's app: one that is not a message of the channel is 400 `thread_not_found`, and 503 when Slack could not be asked. `run_token_max` (default null: none) is the tokens one run may use before its session pauses; it must be a whole number above zero. For the workspace's admins, the agent's admins and its managing team's members, judged as a start through the binding (`session.submit` on it); anyone else who may use the agent is 403 `role`. The binding must be the agent's and live, in a Slack channel (a DM binding is 400 `binding_not_channel`). In a private channel only a person in it makes one: anyone else is 403 `not_channel_member`, and 503 when Slack could not say. However many routines the agent has, making one is not refused. A one-time routine whose time is past is 400 `no_run_left`; a time zone, date or schedule that cannot run is 400 with `details.reason_code`. `kind` `look_around` (default `task`) makes one whose runs only read the places in `sources`, each given an `id`. Its run posts no notice and opens its session on its own at every scheduled time; a time with a place the agent may no longer read is skipped as `source_unreadable`, and a run whose session waits for a person fails as `awaited_input`. Only whoever may also read the agent makes one; anyone else is 404 before its places are looked at. It is made in a channel, not a thread (400 `look_around_in_thread`), never one another organization shares (400 `look_around_shared_channel`; 503 `sharing_unconfirmed` when Slack could not say), with one place or more (400 `no_sources`), none named twice (400 `source_repeated`), and each one the agent may read now: a repository its GitHub settings turn on while GitHub is on, or a workspace MCP server it has on (400 `source_unreadable`). A `task` routine takes no `sources` (400 `sources_not_look_around`). When the agent's managing team changes while it is being made, nothing is made: 409 `REVISION_CONFLICT`, ask again. Writes a `create_routine` receipt. A replayed Idempotency-Key answers the routine it made with 200. Signed in; API keys are refused.",
    auth: "session",
    body: "CreateRoutineRequest",
    requestExample: {
      name: "Yesterday's failed deploys",
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
      schedule: { kind: "weekdays", time: "09:00" },
      time_zone: "Asia/Seoul",
      binding_id: "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20",
      run_token_max: 200000,
    },
    success: {
      status: 201,
      schema: "RoutineReceiptResponse",
      description: "Made and on; the receipt that records it.",
      example: { routine: EXAMPLE_ROUTINE, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: { 409: ["IDEMPOTENCY_CONFLICT", "REVISION_CONFLICT"] },
  },
  {
    method: "get",
    path: "/v1/routines/{id}",
    operationId: "getRoutine",
    tag: "Agents",
    summary: "A routine and its runs",
    description: `The routine and its runs, newest scheduled time first, \`limit\` per page; pass \`next_cursor\` back as \`cursor\` for the next page. Each run's \`tokens_used\` is what its session used from the run's start: to now while it is \`open\`, to its end once ended; null for a skipped run, one with no session, and one that ended before this was kept. Its \`cost_usd\` is what its session cost, null when other work shares the session and for a caller who may not see the session or is not told its cost. A \`skipped\` run with \`reason\` \`server_down\` stands for \`missed_count\` scheduled times the server was down for. One with \`reason\` \`budget_zero\` came while the agent's monthly budget was 0: it does not count toward the skips in a row that pause a routine. Nor does a \`look_around\` routine's run skipped as \`sharing_unconfirmed\` when Slack could not say whether another organization shares the channel: its next time asks again. A \`failed\` run says why in \`reason\` too: \`budget_refused\` when a budget refused its model call, what was in the way when that stopped it, else \`failed\`; null only on one that failed before reasons were kept. A run whose work stops because a message it rests on was deleted is closed as \`failed\` with \`reason\` \`source_deleted\`: it does not count toward the skips in a row that pause a routine, and the next time opens as usual. A \`look_around\` routine's runs count their \`proposals\` by how each stands, and \`this_month\` sums its calendar month so far in its own time zone, in a month the agent's managing team changed in only since the change (\`team_since\`); its \`cost_usd\` is null for a caller who may not read the agent's usage. Both are null for a \`task\` routine. A run's \`channels\` are the Slack channels it watched: how many posts of the day before it each read, or in \`reason\` why it was skipped, and never what a post said; a guest is not given them. A paused routine's \`next_run_at\` is null: it does not run until it is on again. ${ROUTINE_WHO_SEES} \`people\` names who made the routine, for a caller who may read the agent and is no guest. A deleted routine, or one of another workspace, is 404. Signed in; API keys are refused. It changes nothing.`,
    auth: "session",
    query: "GetRoutineQuery",
    success: {
      status: 200,
      schema: "RoutineDetail",
      description: "The routine and one page of its runs.",
      example: {
        routine: EXAMPLE_ROUTINE,
        runs: [
          {
            id: "9a3e5c7b-1d2f-4e6a-8b0c-3d5f7a9c1e42",
            scheduled_at: "2026-12-14T00:00:00.000Z",
            state: "ended",
            reason: null,
            missed_count: 0,
            session_id: EXAMPLE_SESSION_ID,
            tokens_used: 48210,
            cost_usd: "0.17",
            ended_at: "2026-12-14T00:03:12.000Z",
            proposals: null,
            github_write_blocked_at: null,
          },
        ],
        next_cursor: null,
        this_month: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/routines/{id}/pause",
    operationId: "pauseRoutine",
    tag: "Agents",
    summary: "Stop a routine",
    description:
      "Pauses the routine: no run is opened until it is turned on again; a run already open goes on. Whoever may make one in its channel (the workspace's admins, the agent's admins and its managing team's members, by `session.submit` on the agent's live binding there) may stop it, as may those with `routine.manage` on the agent and the person who made the routine, who needs no channel. Writes a `pause_routine` receipt; a routine already paused or ended writes none and `receipt_id` is null. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "PauseRoutineResponse",
      description:
        "Paused; the receipt, or null when it already was. `agent_id` is null to a maker who is no longer told of the agent.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          state: "paused",
          paused_reason: "person",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/routines/{id}/resume",
    operationId: "resumeRoutine",
    tag: "Agents",
    summary: "Turn a routine on again",
    description:
      "Turns the routine on from its next scheduled time after now, its misses in a row cleared; times that passed while it was paused are not run. Those with `routine.manage` on the agent may, and so may its maker while they may still make one in its channel (`session.submit` on the agent's live binding there, inside the agent), but not one they made before the agent's managing team last changed. In a private channel, connected to the agent still or not, only a person in it now does: anyone else is 403 `not_channel_member`, and 503 when Slack could not say. A one-time routine whose time is past is 400 `no_run_left`. Deleting an agent ends its routines for good: whoever holds `routine.resume` is 403 `agent_deleted`, anyone else 404. When the managing team changes meanwhile it stays off: 409 `REVISION_CONFLICT`, ask again. Writes a `resume_routine` receipt; a routine already on writes none and `receipt_id` is null. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "RoutineReceiptResponse",
      description: "On; the receipt, or null when it already was.",
      example: { routine: EXAMPLE_ROUTINE, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/routines/{id}/channels",
    operationId: "setRoutineChannels",
    tag: "Agents",
    summary: "Set the public channels a look-around routine reads",
    description:
      "Makes `channel_ids` the channels each run of a `look_around` routine reads beside its other places; one left out is dropped. For those with `routine.manage` on the agent; for a routine in a private channel, only one in it now, as `resume` judges it, its 403 `not_channel_member` and `agent_deleted` and its 503 included. Each new channel is judged as Slack has it now: a private one, one another organization shares, or one the agent is turned off in is not taken. The agent joins a new one it is not in, and answers there only when mentioned until an admin sets the channel otherwise; where it could not join, the channel is not taken and no setting for it is left. `refused` names each channel not taken with its `reason` (`private_channel`, `external_shared`, `sharing_unconfirmed`, `channel_off` or `not_in_channel`); the others are saved. A channel the routine reads already is not judged again: a run skips it, and says why, when it may no longer be read. A `task` routine is 400 `sources_not_look_around`. Writes a `set_routine_channels` receipt with the channel ids before and after, and a `set_surface_binding` receipt for each channel joined; the same channels again write none and `receipt_id` is null. Signed in; API keys are refused.",
    auth: "session",
    body: "SetRoutineChannelsRequest",
    requestExample: { channel_ids: ["C0123456789", "C0987654321"] },
    success: {
      status: 200,
      schema: "SetRoutineChannelsResponse",
      description: "The routine as it is now, and what was not taken.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          kind: "look_around",
          sources: [
            {
              id: "4d0b9a57-6c1e-4f38-9a2d-7e5c3b1f8d60",
              kind: "channel",
              channel_id: "C0123456789",
            },
          ],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        refused: [{ channel_id: "C0987654321", reason: "external_shared" }],
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
  },
  {
    method: "put",
    path: "/v1/routines/{id}/instructions",
    operationId: "saveRoutineInstructions",
    tag: "Agents",
    summary: "Save a routine's instructions",
    description:
      "Keeps `instructions`, changed or not, as the word of whoever saves them; runs from then on are asked them. A routine with a `held_reason` opens runs again once a member of the workspace saves it. For those who read the agent and may turn the routine on again, judged as `resume` is, its 403 `not_channel_member` and `agent_deleted` and its 503 included. With `revision`, the save is refused as 409 `routine_changed` when another was made since the caller read the routine. When the managing team changes meanwhile nothing is saved: 409 `REVISION_CONFLICT` with no reason, ask again. A paused routine stays paused; one that ended is 400 `no_run_left`. Writes a `save_routine_instructions` receipt. Signed in; API keys are refused.",
    auth: "session",
    body: "SaveRoutineInstructionsRequest",
    requestExample: {
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
    },
    success: {
      status: 200,
      schema: "RoutineReceiptResponse",
      description: "Saved; the receipt that records it.",
      example: {
        routine: { ...EXAMPLE_ROUTINE, held_reason: null },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/routines/{id}",
    operationId: "editRoutine",
    tag: "Agents",
    summary: "Edit a routine",
    description:
      "Saves the routine's `name`, `instructions`, `schedule` and `time_zone`, all four whether changed or not. Its channel, kind, watched places and `run_token_max` stay as they are. For those who read the agent and may turn the routine on again, judged as `resume` is, its 403 `not_channel_member` and `agent_deleted` and its 503 included. `revision` is the one the caller read: when another save was made since, nothing is saved and the answer is 409 `routine_changed`. The instructions count as the word of whoever saves them, as with `PUT /v1/routines/{id}/instructions`. A run already open goes on with the instructions it was asked; the next one is asked the new ones. A schedule that changed moves the next run time, and one that cannot run is refused as when a routine is made. When the managing team changes meanwhile nothing is saved: 409 `REVISION_CONFLICT` with no reason, ask again. A paused routine stays paused; one that ended is 400 `no_run_left`. Writes an `edit_routine` receipt naming what changed, without its text. Signed in; API keys are refused.",
    auth: "session",
    body: "EditRoutineRequest",
    requestExample: {
      name: "Yesterday's failed deploys",
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
      schedule: { kind: "weekdays", time: "10:00" },
      time_zone: "Asia/Seoul",
      revision: 0,
    },
    success: {
      status: 200,
      schema: "RoutineReceiptResponse",
      description: "Saved; the receipt that records it.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          schedule: { kind: "weekdays", time: "10:00" },
          next_run_at: "2026-12-15T01:00:00.000Z",
          revision: 1,
          held_reason: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/routines/{id}/run",
    operationId: "runRoutine",
    tag: "Agents",
    summary: "Run a routine now",
    description:
      "Opens one run of the routine now, listed among its runs with `manual` true. Its next scheduled time stays as it is, and a paused routine stays paused. For whoever may edit the routine (`PUT /v1/routines/{id}`), its 403s and 503 included. What would stop a scheduled run stops this one too: the answer is 409 `AGENT_NOT_RUNNABLE` with the reason in `details.reason_code`, as a skipped run gives it, and no run is recorded. A run still open is `previous_run_open`, so two calls at once open one run. Only `unchanged` does not apply: a `look_around` routine looks again though nothing it watches changed. How the run ends does not count toward the runs in a row that pause a routine. A one-time routine that ended is 400 `no_run_left`; one still to come keeps its time, and a time that comes while this run is open waits for it to end. When the managing team changes meanwhile no run opens: 409 `REVISION_CONFLICT`, ask again. Writes a `run_routine` receipt, a failed one when no run opened. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 201,
      schema: "RunRoutineResponse",
      description: "The run opened; the receipt that records it.",
      example: {
        run_id: "7b2e4c90-1d5f-4a83-b6c7-0e9a3f8d2b14",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["AGENT_NOT_RUNNABLE", "REVISION_CONFLICT"] },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is why no run opened, in the words of a skipped run's `reason`: `previous_run_open`, `budget_zero`, `agent_stopped` and the others. No run is recorded.",
    },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/routines/{id}",
    operationId: "deleteRoutine",
    tag: "Agents",
    summary: "Delete a routine",
    description:
      "The routine opens no more runs and is no longer listed; its runs are kept as a record, and a run already open goes on. Its maker and those with `routine.manage` on the agent. Writes a `delete_routine` receipt; a routine already deleted is 404. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteRoutineResponse",
      description: "Deleted; the receipt that records it.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/memory-ceiling",
    operationId: "getMemoryCeiling",
    tag: "Workspace settings",
    summary: "The workspace's ceiling on its agents' memory",
    description:
      "`read_write` until an admin lowers it. Members of the workspace, signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "MemoryCeiling",
      description: "The ceiling.",
      example: { access_ceiling: "read_write" },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/memory-ceiling",
    operationId: "putMemoryCeiling",
    tag: "Workspace settings",
    summary: "Set the ceiling on every agent's memory (admin)",
    description:
      "Caps every agent's memory setting: an agent's turns get no more than the lower of its setting and this, from the next turn handed out, and a harvest reads both again. Lowering it leaves each agent's setting as it was, so raising it again gives those settings back; an agent setting above the ceiling cannot be saved meanwhile. A change writes a `set_memory_ceiling` receipt with `access_ceiling_before` (`read_write` when none had been stored) and `access_ceiling_after` in its result; saving the value already stored writes none. Workspace admins, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: "MemoryCeiling",
    requestExample: { access_ceiling: "read_only" },
    success: {
      status: 200,
      schema: "MemoryCeiling",
      description: "Saved; the ceiling as it is now.",
      example: { access_ceiling: "read_only" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/instructions-head",
    operationId: "getSlackInstructionsHead",
    tag: "Agents",
    summary:
      "Whether the repository has newer instructions than the agent's settings",
    description:
      "The commit the active settings' repository branch is at now (`commit`), read from GitHub with a contents:read token, and whether it differs from the commit the settings' instruction snapshot was taken at (`newer`). Newly saved settings take the newer file; this saves none. `unread` names why nothing was compared: no active settings (`no_release`), a snapshot without a commit (`no_commit`: none taken, no repository, or the read failed when the settings were saved), a repository not on GitHub or with no App to read it (`not_on_github`), or the branch gone (`branch_missing`). GitHub failing or not answering within 10 seconds is 503. Read only when asked. Admins and the agent's admins; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackInstructionsHeadResponse",
      description:
        "The branch head against the snapshot, or why it was not read.",
      example: {
        state: "read",
        commit: "0123456789abcdef0123456789abcdef01234567",
        newer: true,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/slack-bindings",
    operationId: "putSlackBinding",
    tag: "Agents",
    summary: "Set how the agent answers in one Slack channel or its DMs",
    description:
      "Replaces the binding of `channel_id` in the agent's Slack app install, or the install's one DM binding when `channel_id` is null, creating it the first time. The channel's kind is what Slack's `conversations.info` answers with the bot token; `channel_kind`, when sent, only has to agree on whether this is the DM row (400 when Slack names a DM or does not know the channel, 503 when Slack cannot be read). `mode` is `off` (the channel takes nothing; a mention there is refused) or `on` (in use; the agent's `mention_only` setting says whether it also answers a top-level message without a mention). `m1_judgments_per_hour` (1 to 60; outside that is 400) is stored, not read: no judgment waits on it, and it leaves the contract after the next release. A missing one keeps the channel's, and a new channel stores 12. `report_mode` is how the channel's threads hear of their work: `notify_only` (one line when it starts, then only its end), `progress` (one progress message kept up to date, then its end) or `per_step` (a reply for every turn); a thread's own mode wins. `null` picks none, and the threads then hear by the agent's default: `progress` while the agent answers in conversations (`conversation_rollout` `on`), `per_step` otherwise. A missing one keeps the channel's; a new channel picks none. A DM's is kept but never read: a DM hears by the agent's default. A change applies at once to the open threads that pick none; a closed thread keeps the mode it closed under. `home: true` makes this channel the agent's home and clears the previous one; a DM is never home. A missing `ceiling` is the default: every Slack action, shown in full. The agent needs a live Slack app identity (409 SLACK_NOT_INSTALLED); a concurrent change to the same channel or home answers 409 REVISION_CONFLICT. The bot does not join the channel here. A binding that is `left` stays `left` when saved for its private channel (its `mode` and `ceiling` are edited, `home: true` answers 400); saved for a channel Slack now calls public, it is `ready` again. A channel under an emergency stop (`emergency_stop` set) stays `off` until a save sets `mode` `on` with a `reason` (400 without one); that save ends the stop on every binding of the channel it covered (each of the agent's installs in the Slack team), and its receipt keeps the reason and the stop it ended with those bindings. A binding saved while the stop holds starts stopped. The DM binding's `mode` is the agent's one-to-one conversation setting: saving it turns that setting on or off for every install, as `PUT /v1/agents/{id}/dm/settings` does (use that route instead); a DM binding read anywhere carries that setting as its `mode`. Admins and the agent's admins; API keys are refused. Writes a `set_surface_binding` receipt, and a `set_agent_dm_enabled` one when a DM save changes the setting. A binding also follows its channel's kind when Slack says it changed, or a message showed the channel's kind had changed: a channel now public writes `set_surface_binding` (`channel_now_public`), one now private `request_surface_binding` (`channel_now_private`).",
    auth: "session",
    body: "PutSlackBindingRequest",
    success: { status: 200, schema: "PutSlackBindingResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/agents/{id}/slack-bindings",
    operationId: "patchSlackBinding",
    tag: "Agents",
    summary: "Change some settings of one bound Slack channel",
    description:
      "Changes only the settings the body names on the live binding of `channel_id` in the agent's Slack app install; every setting left out keeps what the server holds when it saves, so a change made from an old reading never puts back what someone else changed since. At least one of `mode`, `listen`, `report_mode`, `agent_account`, `shared_tools`, `shared_files` and `home` is named (400 otherwise). The first four and `home` mean what they mean in the PUT, and are allowed, refused and recorded the same way: the same people may send them, `home: true` moves the agent's home here, turning an emergency-stopped channel on needs a `reason`, and it writes the same receipts. `shared_tools` and `shared_files` are what the agent may do while another organization shares the channel: use connected tools (MCP servers, GitHub and API connections), and post the files it made. Turning one on answers 400 with `details.reason_code` `channel_not_shared` where no other organization shares the channel, `sharing_unknown` where Slack does not say who shares it, and `workspace_off` while the workspace does not allow it (POST /v1/workspaces/{id}/shared-channels). Both go back to false whenever an organization is invited to the channel or joins it, when Slack reports a change of the sharing without saying who shares it, and when the sharing ends. `ceiling` cannot be changed here and is kept. A channel with no live binding answers 404: bind it with the PUT. The DM row is not changed here (`PUT /v1/agents/{id}/dm/settings`).",
    auth: "session",
    body: "PatchSlackBindingRequest",
    success: { status: 200, schema: "PutSlackBindingResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack-bindings/{binding_id}/approve",
    operationId: "approveSlackBinding",
    tag: "Agents",
    summary: "Approve a private Slack channel",
    description:
      "A binding of a private channel starts as `pending_approval` and takes no input until one of the agent's admins approves it here: it becomes `ready` and `approved_at` is set, and a message sent before `approved_at` is not answered. `revision` is the revision the caller read; a binding that is not waiting (a `left` one included: the bot is not in the channel, and is invited again first, which makes it wait), or changed since, answers 409 REVISION_CONFLICT. The same approval again, after it landed, answers the binding as it is with a null `receipt_id`. Only the agent's admins (an admin of their own, a live member of a team that administers it, or the lead of its managing team): a workspace admin who does not administer the agent answers 403, and so does an API key. Writes a `resolve_surface_binding` receipt.",
    auth: "session",
    body: "ResolveSlackBindingRequest",
    success: { status: 200, schema: "ResolveSlackBindingResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack-bindings/{binding_id}/reject",
    operationId: "rejectSlackBinding",
    tag: "Agents",
    summary: "Reject a private Slack channel",
    description:
      "Revokes a binding that waits for approval, so its channel slot is free again. The bot stays in the channel and takes no input; remove it in Slack to make it leave. `revision` is the revision the caller read; a binding that is not waiting (a `left` one included), or changed since, answers 409 REVISION_CONFLICT. The same rejection again answers the binding as it is with a null `receipt_id`. Only the agent's admins, as for approval: a workspace admin who does not administer the agent answers 403, and so does an API key. Writes a `resolve_surface_binding` receipt.",
    auth: "session",
    body: "ResolveSlackBindingRequest",
    success: { status: 200, schema: "ResolveSlackBindingResponse" },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop",
    operationId: "emergencyStopSlackBinding",
    tag: "Agents",
    summary: "Stop the agent in one Slack channel at once",
    description:
      "For whoever may set the channel, in it or not: the binding goes `off` and records who stopped it, when and the `reason` (required; empty or blank answers 400), and so does every other live binding of the agent in the same channel of the same Slack team (another install's): one stop covers them all. In the same transaction every open task session of the channel is stopped: its running turn ends `failed` with `terminal_reason` `emergency_stopped`, its queued input is cancelled and its worker is fenced out at once. One with a committed checkpoint is paused with `pause_reason` `emergency_stopped`; one waiting on a recovery decision or a resume keeps its state, its queued input cancelled. While the stop holds no session of the channel takes a message, a resume or a `start_fresh` or `retry_restore` recovery decision (403 FORBIDDEN). Every conversation turn there, running or waiting in the queue, ends without a decision, every post to the channel not yet sent is cancelled (a progress message's next edit included), and the channel is told in one post, in a localized notice (the language of the agent's active settings, else of the admin who stopped it): nothing else goes to it, through any of those installs, until a save sets it `on` again with a reason (PUT /v1/agents/{id}/slack-bindings), or, in a private channel, one of its members turns it on (POST /v1/agents/{id}/slack-bindings/{binding_id}/reenable), which ends the stop on that one binding. A binding saved or joined while the stop holds starts stopped, and the stop outlives a binding it marked that is refused or revoked. A paused session resumes only after that, when a person resumes it; its cut-off turn goes on only from its [Continue] (POST /v1/sessions/{id}/turns/{turn_id}/continue), never by itself. The answer is the binding and the counts of sessions, turns and posts stopped: nothing written in the channel or its sessions. The DM binding answers 400; a channel stopped already answers 409 REVISION_CONFLICT. Admins and the agent's admins; API keys are refused. Writes an `emergency_stop_surface_binding` receipt with the reason and the counts.",
    auth: "session",
    body: "EmergencyStopSlackBindingRequest",
    requestExample: { reason: "A customer's data may be leaking here" },
    success: {
      status: 200,
      schema: "EmergencyStopSlackBindingResponse",
      description:
        "The binding, now off and stopped, and what the stop ended there.",
      example: {
        slack_binding: {
          id: "019a0000-0000-7000-8000-0000000000d1",
          workspace_id: "019a0000-0000-7000-8000-0000000000f1",
          owner_id: "019a0000-0000-7000-8000-0000000000f1",
          surface: "slack",
          installation_id: "019a0000-0000-7000-8000-0000000000c1",
          external_surface_id: "C0OPS",
          surface_kind: "private_channel",
          agent_id: "019a0000-0000-7000-8000-0000000000b1",
          mode: "off",
          listen: "free",
          m1_judgments_per_hour: 12,
          report_mode: null,
          ceiling: {
            actions: ["session.read", "session.submit"],
            disclosure: "summary",
          },
          home: false,
          memory_write_policy: "deny",
          status: "ready",
          muted: false,
          revision: 4,
          created_at: "2026-10-23T00:00:00.000Z",
          revoked_at: null,
          emergency_stop: {
            stopped_at: "2026-11-26T09:00:00.000Z",
            stopped_by: {
              user_id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Workspace admin",
            },
            reason: "A customer's data may be leaking here",
          },
        },
        stopped: { sessions: 2, turns: 3, posts: 1 },
        receipt_id: "019a0000-0000-7000-8000-0000000000e1",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/agents/{id}/slack-bindings/{binding_id}",
    operationId: "removeSlackBinding",
    tag: "Agents",
    summary: "Take a deleted Slack channel off the agent's list",
    description:
      "Only for a binding that is `gone`: Slack deleted its channel, or no longer finds it. The binding is revoked and leaves `GET /v1/agents/{id}/slack-bindings`; what the agent answered there and the channel's sessions are kept, read by the same people as before, and posts still waiting to be sent there are cancelled. Any other binding answers 409 REVISION_CONFLICT with `details.reason_code` `not_gone`: set it `off` instead. Taking it off again answers the same id with a null `receipt_id`. If the bot joins the channel after all, the channel is bound anew. Admins and the agent's admins; API keys are refused. Writes a `set_surface_binding` receipt with the reason `removed_from_list`.",
    auth: "session",
    success: {
      status: 200,
      schema: "RemoveSlackBindingResponse",
      description:
        "Off the list, and the receipt; a null receipt when it was off already.",
      example: {
        surface_binding_id: "019a0000-0000-7000-8000-0000000000d1",
        receipt_id: "019a0000-0000-7000-8000-0000000000e2",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack-bindings/{binding_id}/reenable",
    operationId: "reenableSlackBinding",
    tag: "Agents",
    summary:
      "Turn an emergency-stopped private Slack channel on again as its member",
    description:
      "For a person who is a member of the binding's private channel now, as the channel's member list from Slack says: the list that shows the channel's sessions, read again on a member event and at most five minutes old, and read while the caller waits when none is kept. The stop ends on this binding only, and what it held back stays unsent. The binding goes back `on` only if it was `on` when the stop came: one its admin had `off` stays `off`, and its other settings stay as they are. Another install's binding of the channel keeps its stop, which still holds the channel, until it is turned on by its own id. The `reason` is required (empty or blank answers 400). Sessions the stop paused stay paused: each goes on only when a person resumes it, and its cut-off turn only from its [Continue]. The binding id is the session's `emergency_stop_binding_id`; a binding revoked or refused answers 404, and only an admin's save ends its stop. A binding no stop holds answers 200 with a null `receipt_id` and nothing written, so a second call changes nothing. Refused with 403 FORBIDDEN and `details.reason_code`: `not_channel_member` for a person Slack says is not in the channel (one who left it, a member of another channel), `channel_member_unconfirmed` when Slack cannot say now (no Slack link, Slack failing; ask again), `not_private_channel` for a public channel or the DM binding (an admin turns those on with PUT), and `role` for an API key. No role and no use of the agent is asked; admins and the agent's admins keep PUT. Writes a `set_surface_binding` receipt with the person, the reason, `ended_by` `channel_member` and the stop it ended.",
    auth: "session",
    body: "ReenableSlackBindingRequest",
    requestExample: { reason: "Checked with the team: nothing leaked" },
    success: {
      status: 200,
      schema: "ReenableSlackBindingResponse",
      description:
        "The binding turned on, and the receipt; a null receipt when the channel was on already.",
      example: {
        surface_binding_id: "019a0000-0000-7000-8000-0000000000d1",
        receipt_id: "019a0000-0000-7000-8000-0000000000e2",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack-channels",
    operationId: "lookupSlackChannels",
    tag: "Agents",
    summary: "Resolve up to 50 Slack channel IDs by name",
    description:
      "Accepts comma-separated IDs only, with no cursor or full scan. Reads conversations.info concurrently and caches each app and channel for 60 seconds, coalescing concurrent reads. IDs Slack reports as missing or inaccessible return state and name unknown, and so does a private channel the caller is not in now or cannot be confirmed to be in. Transport failures and upstream errors answer 503 without caching; a revoked or invalid bot token answers 409 SLACK_NOT_INSTALLED. Slack rate limits answer 503 with Retry-After. Agent managers only.",
    auth: "session",
    query: "LookupSlackChannelsQuery",
    success: {
      status: 200,
      schema: "LookupSlackChannelsResponse",
      description: "Names for the requested IDs.",
      example: { items: [{ id: "C0DEPLOY1", name: "deploy", state: "known" }] },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/channels",
    operationId: "searchSlackChannels",
    tag: "Agents",
    summary: "Search the channels the agent's Slack bot can see",
    description:
      "Channels whose name starts with `q` (any case, a leading `#` ignored), by name, `limit` per page (default 20, at most 50): every public channel of the install and the private ones the bot is already in. `is_member` says whether the bot is in the channel, and `external_shared` is true where Slack lists it as shared with another organization, or an invitation to one as pending. The server reads the app's whole list from Slack (`conversations.list` with the bot token) and keeps it for 60 seconds per app, up to 10,000 channels (`truncated: true` past that); a binding change in the same API process drops it sooner. Pass `next_cursor` back as `cursor` with the same `q` for the next page; once the list it pages through has been replaced the cursor answers 400 CURSOR_EXPIRED, and the search starts over. When Slack rate limits, the last list read is returned with `stale: true`, or 503 with Slack's `Retry-After` when there is none; Slack is not asked again before then. The agent needs an installed Slack app with a bot token (409 SLACK_NOT_INSTALLED). Admins and the agent's admins.",
    auth: "session",
    query: "SearchSlackChannelsQuery",
    success: {
      status: 200,
      schema: "SearchSlackChannelsResponse",
      description: "One page of matching channels.",
      example: {
        items: [
          {
            id: "C0DEPLOY1",
            name: "deploy",
            is_private: false,
            is_member: true,
          },
          {
            id: "G0DESIGN1",
            name: "design",
            is_private: true,
            is_member: true,
          },
        ],
        next_cursor: "eyJzIjoiYWJjIiwibyI6MiwicSI6ImRlIn0",
        truncated: false,
        stale: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      400: ["BAD_REQUEST", "CURSOR_EXPIRED"],
      409: ["SLACK_NOT_INSTALLED"],
    },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack is rate limiting with no list read yet (`Retry-After` is Slack's), or when Slack does not answer.",
    },
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/app/manifest",
    operationId: "getSlackAppManifest",
    tag: "Agents",
    summary: "Read the agent app manifest as YAML",
    description:
      "Builds the manifest from the agent and server configuration without reading secret values. Admins, the agent's admins and the live members of its managing team, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackAppManifestResponse",
      description: "The generated manifest without secret values.",
      example: { manifest_yaml: "display_information:\n  name: Agent\n" },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/app/settings",
    operationId: "getSlackAppSettings",
    tag: "Agents",
    summary: "Read whether the agent answers only when mentioned in Slack",
    description:
      "Returns `mention_only`: `true` (the initial value) answers only a mention, `false` also any person's top-level message without one. Either way, a reply in a thread already linked to the agent's session continues it without a mention. It covers every channel in use, connected before or after; DMs do not follow it. Admins, the agent's admins and the live members of its managing team, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: "SlackAppSettings",
      description: "The saved setting.",
      example: { mention_only: true },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/slack/app/settings",
    operationId: "putSlackAppSettings",
    tag: "Agents",
    summary: "Save whether the agent answers only when mentioned in Slack",
    description:
      "Saves `mention_only` for every channel of the agent that is in use, the ones already connected included; the next message reads it. DMs do not follow it. Agent managers with a web session only.",
    auth: "session",
    body: "SlackAppSettings",
    requestExample: { mention_only: false },
    success: {
      status: 200,
      schema: "SlackAppSettings",
      description: "The saved setting.",
      example: { mention_only: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/notice",
    operationId: "getSlackNotice",
    tag: "Agents",
    summary: "Read the agent's conversation switch",
    description:
      "The agent's conversation switch (`rollout`: `off`, `shadow`, `on`) and whether the reader may change it (`can_approve`: a workspace admin). The Slack notice approval this route once answered is retired, and its `notice`, `state` and `approvals` fields are gone. Admins, the agent's admins and the live members of its managing team, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackNoticeResponse",
      description: "The agent's conversation switch.",
      example: SLACK_NOTICE_EXAMPLE,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack/notice/rollout",
    operationId: "setConversationRollout",
    tag: "Agents",
    summary: "Change the agent's conversation switch",
    description:
      "Sets the agent's conversation switch to `off`, `shadow` or `on`, for an install whose response servers are gone: at `off` the agent opens a session to answer a call. While a response server is there, the server raises an agent at `off` or `shadow` to `on` by itself, with speaking first turned off, so a value set here does not stay. In `shadow` the agent holds for judgment the messages its work path does not take: in a channel it listens to every message of (`free`), unmentioned messages and replies in threads not tied to its work; in any channel it listens to, replies in a thread it took part in lately that no work holds. Each one judged before it expires gets a judgment record; nothing is posted to Slack for them. Once raised, it posts one line in each such `free` channel it may post in, once per notice version that asks channels to be told again; the post can fail. In `on` the agent answers: a mention, a DM or a message M1 chose to step into gets a conversation turn, and a thread that picks no report mode hears its work as one progress message. `on` is taken from `shadow` only: from `off` it is refused 400 BAD_REQUEST with `details.reason_code` `rollout_on_requires_shadow`, and nothing changes. `rollout_on_unavailable`, which refused `on` before it opened, is no longer sent. Leaving `on` (to `shadow` or `off`) cancels the agent's Slack conversation turns no runtime has taken yet (they end as `rollout_lowered`, with no reply and no try again, and each Slack thread they were in (one with a thread ts) gets one line queued, in the agent's card language or else the product's, saying the agent is off; the line is sent after the change commits and its send can fail, and a thread with no Slack app to say it, or whose line cannot be queued, is counted in the receipt's `untold_threads` and leaves the change as it is); a turn already running and a task session go on to their end. A change into or out of `on` gives each open thread that took its report mode from the rollout (no mode of its own, and a DM or a channel that picks none) the mode it had: `per_step` going to `on`, `progress` leaving it. No approval is asked: the 409 answers this route gave while the Slack notice approval stood (`notice_not_approved`, `no_notice`, SLACK_NOT_INSTALLED) are no longer sent, and the switch no longer goes to `off` by itself. A change writes one `set_conversation_rollout` receipt in its transaction; setting the value it holds writes nothing. `off` removes every message the agent holds for judgment and stops new judgments; its judgment records and channel summaries stay. Answers the switch as GET does. Workspace admins only, not the agent's admins (403 with `details.reason_code` `workspace_admin_required`), with a web session only.",
    auth: "session",
    body: "SetConversationRolloutRequest",
    requestExample: { rollout: "on" },
    success: {
      status: 200,
      schema: "GetSlackNoticeResponse",
      description: "The switch after this change.",
      example: { ...SLACK_NOTICE_EXAMPLE, rollout: "on" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/proactive",
    operationId: "getAgentProactive",
    tag: "Agents",
    summary: "Read whether the agent speaks first in channels",
    description:
      "Whether the agent judges messages no one addressed to it and proposes tasks in the channels it listens to. `state` is `off` (it hears mentions alone; answers to a mention go on), `waiting` (on, until the first channel a person invites it to), `listening` (on, through its first day, which ends at `listening_until`) or `on`. `can_manage` says whether the reader may change it (`binding.manage`: workspace admins and the agent's admins). `switches_mention_path` is true when turning it on also raises the agent's conversation switch to `on`, because a person set it to `off` or `shadow`. `unavailable` is `conversation_runtime_missing` when no conversation runtime has ever reported to this install, and turning it on is then refused. Read by whoever reads the agent's settings, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentProactive",
      description: "Where the agent's speaking first stands.",
      example: AGENT_PROACTIVE_EXAMPLE,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/slack/proactive",
    operationId: "setAgentProactive",
    tag: "Agents",
    summary: "Turn the agent's speaking first on or off",
    description:
      "Turns the agent's speaking first on or off. It applies at once and makes no new settings version. Off stops only the proposals: the agent still answers a mention, a DM and what it was asked, and the messages it held for judgment are dropped. Turning it on puts the agent in `waiting` or `listening` while its first day is still to come or running, and in `on` otherwise; the agent's first day is not skipped. When a person had set the conversation switch to `off` or `shadow` (`switches_mention_path`), turning it on raises the switch to `on` in the same transaction, as `POST /v1/agents/{id}/slack/notice/rollout` would from `shadow`, and each open thread keeps the report mode it had; that is refused 409 with `details.reason_code` `conversation_runtime_missing`, and nothing changes, while no conversation runtime has ever reported. Asking for what already shows changes nothing and writes no receipt. A change writes one `set_agent_proactive` receipt (`{agent_id, before, after, by, buffered_dropped}`, `before` and `after` being the states above), and a raised switch its own `set_conversation_rollout` receipt. Answers as GET does. Workspace admins and the agent's admins (`binding.manage`), with a web session only.",
    auth: "session",
    body: "SetAgentProactiveRequest",
    requestExample: { enabled: false },
    success: {
      status: 200,
      schema: "AgentProactive",
      description: "The agent's speaking first after this change.",
      example: {
        ...AGENT_PROACTIVE_EXAMPLE,
        state: "off",
        listening_until: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/app/bots",
    operationId: "getSlackAppBots",
    tag: "Agents",
    summary: "List the Slack bots the agent may answer",
    description:
      "Reads the bot accounts of the agent's installed Slack workspace from Slack (`users.list`) now, without the bots of this Werft install's agents (the agent's own among them) or bots of other teams. Agents of one install do not call each other over Slack. Each says whether the agent answers it (`allowed`). The live bots come first, by name; then the allowed bots Slack deleted, deactivated or no longer lists (`state: gone`, `name` null when Slack lists it no longer). The agent answers an allowed bot only when that bot mentions it directly outside a DM; an empty list answers no bot. `truncated` is true when the workspace has more members than one read covers (20 pages of `users.list`): an allowed bot outside what was read is not asked about again and comes as `state: unverified` (`name` null); it stays saved and the agent still answers it. A bot missing from `items` can be added by its Slack user id. 409 SLACK_NOT_INSTALLED while the agent's app is not installed; 503 while Slack limits or does not answer. Admins, the agent's admins and the live members of its managing team, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackAppBotsResponse",
      description: "The workspace's bots and the allowed ones that are gone.",
      example: {
        items: [
          {
            user_id: "U0REVIEW",
            name: "code-review",
            state: "active",
            allowed: true,
          },
        ],
        truncated: false,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
  },
  {
    method: "put",
    path: "/v1/agents/{id}/slack/app/bots",
    operationId: "putSlackAppBots",
    tag: "Agents",
    summary: "Save which Slack bots the agent answers",
    description:
      "Replaces the agent's allowed bots with `allowed_user_ids` (Slack user ids, none twice; empty answers no bot; the request body limit is the only bound on how many). A bot added must be a live bot of the installed Slack workspace that belongs to no agent of this Werft install; otherwise 400 with `details.reason_code` `slack_bot_own` (the agent's own bot), `slack_bot_werft_agent` (another agent's bot of this install), `slack_bot_other_team` (a bot of another team, Slack Connect's included) or `slack_bot_unknown` (no live bot), and `details.user_ids` naming the ids refused for that reason. A bot already allowed may stay after Slack lost it. The next event reads the list. A turn an allowed bot starts acts as the agent with no person behind it, so it uses no one's personal connection, and counts toward the session's cost limit. Only the ids not allowed yet are checked with Slack (`users.info` one by one past the read pages); when Slack limits that check, 503 with `Retry-After` and nothing is saved. A save that adds no bot is written before Slack is read, so Slack not answering never holds it up: when Slack then does not answer, the saved bots come back as `unverified` with `truncated: true`. Answers the list as GET does. Agent managers with a web session only.",
    auth: "session",
    body: "PutSlackAppBotsRequest",
    requestExample: { allowed_user_ids: ["U0REVIEW"] },
    success: {
      status: 200,
      schema: "GetSlackAppBotsResponse",
      description: "The workspace's bots with the saved list.",
      example: {
        items: [
          {
            user_id: "U0REVIEW",
            name: "code-review",
            state: "active",
            allowed: true,
          },
        ],
        truncated: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
  },
  {
    method: "get",
    path: "/v1/agents/{id}/github",
    operationId: "getAgentGitHub",
    tag: "Agents",
    summary: "The agent's GitHub switch, settings and what may be turned on",
    description:
      "`enabled` is the switch that applies at once (`PUT …/github/enabled`). `github` is the agent's own GitHub settings, or the active settings' pin while the agent has none; null when neither exists, when `legacy_defaults` is what a first save starts from (no repository, nothing optional). `settings_revision` is the row's revision (null without a row) and `start_repository_id` always null, kept for a console from before: a session naming no repository starts without one and attaches what the task needs. `push_attached` (`allow` or `deny`) is the push policy for every repository, as a new session would read it: `allow` for a row saved before the field existed or while there is no row, and `deny` where the retired push approval switch or `ask` was saved (on the row or the active settings' pin). No person approves a push. GitHub settings are saved with `PUT …/github/settings`, never as part of a settings version. `options.repositories` lists the catalog's GitHub repositories with why one cannot be picked (`repository_not_allowed` by the workspace's repository ceiling; `repository_ceiling_unset` is true while the workspace has none yet, and the list is then judged against the default the first save writes, without writing it on this read), and `installed`: whether the author and the reviewer App are installed on each, as GitHub answers now (null when there is no such App or no answer). `options.features` says, per optional permission, why it cannot be turned on: `github_host_unsupported` (every chosen repository is on a GitHub Enterprise host), `over_workspace_ceiling`, `no_reviewer_app`, or `app_permission_missing` (the App's permissions as last read lack it; the token request decides). Whoever manages the agent reads it, and so do the live members of its managing team.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentGitHubResponse",
      description: "The switch, the pinned settings and the options.",
      example: {
        enabled: true,
        active_settings_id: "rel_example",
        settings_revision: 3,
        start_repository_id: null,
        push_attached: "allow",
        github: {
          repositories: ["werft-sandbox"],
          features: {
            workflows: false,
            actions: true,
            checks: false,
            issues: false,
            review: false,
          },
          actions_allow: [{ workflow: "ci.yml", ref: "release/*" }],
        },
        legacy_defaults: null,
        options: {
          repository_ceiling_unset: false,
          repositories: [
            {
              id: "werft-sandbox",
              url: "https://github.com/example/werft-sandbox",
              available: true,
              reason: null,
              installed: { author: true, reviewer: null },
            },
          ],
          features: {
            workflows: { available: false, reason: "app_permission_missing" },
            actions: { available: true, reason: null },
            checks: { available: false, reason: "over_workspace_ceiling" },
            issues: { available: false, reason: "over_workspace_ceiling" },
            review: { available: false, reason: "no_reviewer_app" },
            merge: { available: true, reason: null },
          },
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/github/repositories",
    operationId: "listAgentGitHubRepositories",
    tag: "Agents",
    summary: "A page of the author App's repositories, to pick for the agent",
    description:
      "The repositories one installation of the author App reaches, a page at a time, as `GET /v1/workspaces/{id}/github-repositories` pages them (its failures too), with `catalog_id` set on those a pick resolved already; `installations` lists only the author Apps'. With several author connections, `installation_id` is required (400 `installation_required`). Only when the workspace's `repository_ceiling` runs on every App repository (`github_app_repositories: installed`); otherwise `unavailable` is `ceiling_listed` (pick among `options.repositories` of `GET /v1/agents/{id}/github`), and the page is empty. Whoever manages the agent reads it.",
    auth: "session",
    query: "GitHubRepositoryPageQuery",
    success: {
      status: 200,
      schema: "ListAgentGitHubRepositoriesResponse",
      description: "The page.",
      example: {
        installations: [EXAMPLE_GITHUB_INSTALLATION_SUMMARY],
        installation_id: 4242,
        page: 1,
        per_page: 30,
        total_count: 1,
        repositories: [
          {
            github_repository_id: 123456789,
            full_name: "acme/app",
            default_branch: "main",
            private: true,
            catalog_id: null,
          },
        ],
        unavailable: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 502],
    errorCodes: {
      409: ["INSTALLATION_SUSPENDED"],
      502: ["GITHUB_UNAVAILABLE"],
    },
  },
  {
    method: "post",
    path: "/v1/agents/{id}/github/repositories",
    operationId: "pickAgentGitHubRepository",
    tag: "Agents",
    summary: "Resolve an App repository to the catalog id the settings name",
    description:
      "Takes a repository from `GET …/github/repositories` and returns the catalog id to put in `settings.repositories` of the next `PUT /v1/agents/{id}/github/settings`; nothing about the agent's settings changes. The server reads the repository by its GitHub id and checks that the named installation covers it, then takes its URL and default branch from GitHub. The same repository always resolves to the same id, by its GitHub id: the first pick writes a `resolve_repository` receipt (`receipt_id`), and so does a pick after a rename on GitHub, which moves the row to the new name and URL; other picks return null. A repository with no author pin yet is pinned to the connection whose App holds the installation (a `set_repository_github_app` receipt), and `connection_id` names the author connection it is pinned to; a pin made before stays. 400 `details.reason_code`: `repository_not_allowed` (the workspace's ceiling does not run on App repositories), `no_author_app`, `not_installed` (the author App has no such installation, or it does not cover the repository), or `name_held` (another row has that name: another GitHub repository's, whose pick after its rename frees the name, or one not yet tied to a GitHub id). GitHub not answering is 502 `GITHUB_UNAVAILABLE`, and an installation GitHub dropped while it was read is 404 `installation_not_found`; nothing stored changed. A signed-in manager of the agent; API keys are refused.",
    auth: "session",
    body: "PickAgentGitHubRepositoryRequest",
    requestExample: { installation_id: 4242, github_repository_id: 123456789 },
    success: {
      status: 200,
      schema: "PickAgentGitHubRepositoryResponse",
      description:
        "The catalog id, and the receipt when this pick added or renamed its row.",
      example: { catalog_id: "app", receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/github/settings",
    operationId: "putAgentGitHubSettings",
    tag: "Agents",
    summary: "Save the agent's GitHub settings",
    description:
      "Replaces the agent's whole settings row in one transaction and makes no new settings version: a new session reads it at once, a session already running on the agent's settings takes a change that widens from its next turn, and a change that narrows reaches running sessions at once. `expected_revision` is `settings_revision` as read (null when there was no row); another value answers 409 `REVISION_CONFLICT`. `push_attached` (`allow` or `deny`) is optional: left out, a first save takes the active settings' policy (`allow` without active settings or GitHub settings in them, `deny` where its pin had the retired push approval switch on or cannot be read) and a later save keeps the policy the row applies now (`deny` where the retired push approval switch or `ask` was saved). `push_approval` and `push_attached: ask` are refused (400): no person approves a push. `start_repository_id` is optional and read by nothing; the console sends null so an API from before, which requires it, still saves. `updated_by` is always the caller, so the first save of an agent also fixes the rollback floor at the snapshot-reading image. Only repositories the save adds are checked against the catalog and the workspace's repository ceiling, and features it turns on against the feature ceiling (400 with `reason_code`). `settings.features.merge` (optional; left out it is off) lets the agent merge the pull request its own session opened, under the ceiling's `merge`; a settings version's pin never carries it. Writes a `set_agent_github` receipt with `result.change = \"settings\"` and the values before and after; `receipt_id` is null when a person's row already held them. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: "PutAgentGitHubSettingsRequest",
    requestExample: {
      expected_revision: 3,
      settings: {
        repositories: ["werft-sandbox"],
        features: {
          workflows: false,
          actions: true,
          checks: false,
          issues: false,
          review: false,
        },
        actions_allow: [{ workflow: "ci.yml" }],
      },
      start_repository_id: null,
      push_attached: "allow",
    },
    success: {
      status: 200,
      schema: "PutAgentGitHubSettingsResponse",
      description: "Saved.",
      example: { settings_revision: 4, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/github/repository-access",
    operationId: "putAgentGitHubRepositoryAccess",
    tag: "Agents",
    summary: "Turn one GitHub repository on or off for the agent",
    description:
      "One toggle, one change, no new settings version: a new session reads it at once, and turning a repository off reaches running sessions too. `repository` is a `ref` from `GET …/github` (`selected_repositories`, `options.repositories`) to turn a repository the catalog holds on or off, or `installation_id` with `github_repository_id` from `GET …/github/repositories` to turn on one the catalog may not hold yet; a repository is turned off by its `ref` only. The catalog row (added, or moved to a new name after a rename on GitHub), the settings, the receipts and the author App pin are written in one transaction, so a refusal or a failure anywhere leaves none of them. The change is applied to the row as it stands, so toggles of other repositories are kept and the last one of a repository stays. `expected_revision` is optional: left out, nothing is compared; given (null when there was no row) and different, the answer is 409 `REVISION_CONFLICT` with `details.revision`, and the caller reads `GET …/github` again. An agent with no settings row starts from its active settings' GitHub pins, read under the agent's lock; with no active settings, or pins this image cannot read, that is 409 `REVISION_CONFLICT` with `reason_code: settings_seed_unavailable`. 400 `reason_code`: `invalid_ref`, `repository_not_found`, `repository_not_allowed` (the workspace's repository ceiling; a repository picked from an installation also needs a ceiling that runs on the App's repositories), `app_required`, `name_held` (another row has that name), `no_author_app` or `not_installed` (as `POST …/github/repositories`). Writes a `set_agent_github` receipt with `result.change = \"repository\"` when the settings changed; `receipt_id` is null when the repository already was in that state. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: "PutAgentGitHubRepositoryAccessRequest",
    requestExample: {
      repository: { ref: "r1.d2Vyc3QtYXBw" },
      enabled: true,
    },
    success: {
      status: 200,
      schema: "PutAgentGitHubRepositoryAccessResponse",
      description: "The repository is in the requested state.",
      example: {
        settings_revision: 4,
        receipt_id: EXAMPLE_RECEIPT_ID,
        enabled: true,
        repository: {
          ref: "r1.d2Vyc3QtYXBw",
          repository: "octo/werft-app",
          private: null,
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 502, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"], 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/mcp/workspace-servers",
    operationId: "listAgentWorkspaceMcpServers",
    tag: "Agents",
    summary: "Which of the workspace's MCP servers the agent may call",
    description:
      "Every workspace MCP server by name, with `on` when the agent has it turned on. `state` is the server's connection (`none` until an admin connects it, `needs_reauth` after its sign-in lapsed): a server that is on but not connected shows the agent no tools until it is. `connected_by` is the console user whose external account the remote service records the agent's calls under. `tool_count` counts the tools last read from the server, and `tools` names them, each with `read_only` (the server marked it `readOnlyHint: true`), `workspace_allowed` (the workspace's rules let agents call it) and `agent_blocked` (an agent manager blocked it for this agent); `tool_default` is what a tool no admin chose for gets. `agent_connection` is the agent's own connection to the server, apart from the workspace's: `accepted_auth_kinds` names the ways in the server takes, `auth_kind` the one used, and `allowed` is false when an admin turned agents' own connections off for the server. " +
      AGENT_MCP_CONNECTION_USE +
      " No address or token is returned. A session takes the servers that are on, with their tools, when it starts. Whoever manages the agent reads it, and so do the live members of its managing team.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentWorkspaceMcpServerList",
      description: "The servers, by name.",
      example: {
        items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/mcp/workspace-servers",
    operationId: "putAgentWorkspaceMcpServers",
    tag: "Agents",
    summary: "Turn workspace MCP servers on or off for the agent",
    description:
      "`server_ids` is the servers the agent uses afterwards, up to 64 (what one session carries). `seen_server_ids` is the servers the client last read: when given, only a seen server not in `server_ids` is turned off, and a server outside both keeps the state it has (one added since the client's read is not turned off); a server in `server_ids` is on whether seen or not. Without `seen_server_ids` every other server of the workspace is turned off, and a server added later is on until an agent manager turns it off. Every id in `server_ids` must be one of the workspace's servers (400 `server_unknown`), each list naming an id once (`duplicate`); a seen id that is not a server of the workspace is ignored. It makes no new settings version: a session that starts after the save takes the new set at once, a session already running takes a server turned on from its next turn, and a server turned off, disconnected or deleted is refused to a running session at its next request. Writes a `set_agent_workspace_mcp` receipt with the servers' ids and names before and after; `receipt_id` is null when the agent already had that set. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: "PutAgentWorkspaceMcpServersRequest",
    requestExample: { server_ids: [EXAMPLE_WORKSPACE_MCP_SERVER_ID] },
    success: {
      status: 200,
      schema: "PutAgentWorkspaceMcpServersResponse",
      description: "Saved; the servers as they are now.",
      example: {
        servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools",
    operationId: "putAgentWorkspaceMcpTools",
    tag: "Agents",
    summary: "Block tools of a workspace MCP server for the agent",
    description: `\`tool_choices\` names the tools of the server the agent may not call afterwards, each as \`block\`; every other tool the server lists follows the workspace's rules. An agent narrows those rules only: \`allow\` is refused with 400 \`agent_cannot_allow\`, so a tool the workspace blocks stays blocked. Every name must be one of the server's tools last read (400 \`tool_unknown\`), and a block of a tool the server no longer lists stays; a server not in the workspace answers 404. ${savedSince("expected_tool_choices")} It makes no new settings version: a session that starts after the save leaves the tools out, and a running session's next call of one is refused (\`tool_not_allowed\`). Writes a \`set_agent_workspace_mcp_tools\` receipt with the blocked names before and after; \`receipt_id\` is null when nothing changed. Agent managers with a web session only; API keys are refused.`,
    auth: "session",
    body: "PutAgentWorkspaceMcpToolsRequest",
    requestExample: {
      tool_choices: { search_issues: "block" },
      expected_tool_choices: {},
    },
    success: {
      status: 200,
      schema: "PutAgentWorkspaceMcpToolsResponse",
      description: "Saved; the servers as they are now.",
      example: {
        servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/token",
    operationId: "putAgentMcpToken",
    tag: "Agents",
    summary: "Put in the agent's own static token for a workspace MCP server",
    description: `${AGENT_MCP_CONNECTION_MANAGERS} For a server whose \`accepted_auth_kinds\` names \`bearer\` (else 400 \`not_bearer\`; a server that takes no credential is 400 \`no_credential\`, one whose \`connection_layers\` leave out \`agent\` 400 \`layer_off\`). Stores the token as the agent's connection to the server, apart from the workspace's, made by the caller. ${AGENT_MCP_CONNECTION_USE} Writes a \`set_workspace_mcp_credential\` receipt on the agent, never the token.`,
    auth: "session",
    body: "PutWorkspaceMcpBearerTokenRequest",
    requestExample: { token: "example-agent-token" },
    success: {
      status: 200,
      schema: "AgentMcpConnectionResponse",
      description: "Saved; the servers as they are now.",
      example: { servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] } },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start",
    operationId: "startAgentMcpOAuth",
    tag: "Agents",
    summary: "Start signing in to a workspace MCP server for the agent",
    description: `${AGENT_MCP_CONNECTION_MANAGERS} For a server whose \`accepted_auth_kinds\` names \`oauth\` (else 400 \`not_oauth\`, or 400 \`layer_off\` when its \`connection_layers\` leave out \`agent\`). Registers the server's client by DCR when it has none, as the workspace's sign-in does, then answers the authorization URL for the browser. The authorization server sends the browser back to the server's \`redirect_uri\`, the workspace's callback page, which finishes it with \`POST …/oauth/complete\` on the agent. The sign-in is bound to the caller and expires in 10 minutes. Needs \`CONSOLE_ORIGIN\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartWorkspaceMcpOAuthResponse",
      description:
        "Where to send the browser, and when the sign-in stops being accepted.",
      example: {
        authorization_url:
          "https://auth.example.com/authorize?response_type=code&client_id=werft-example-client",
        expires_at: "2026-11-15T01:10:00.000Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/complete",
    operationId: "completeAgentMcpOAuth",
    tag: "Agents",
    summary: "Finish signing in to a workspace MCP server for the agent",
    description: `${AGENT_MCP_CONNECTION_MANAGERS} The console's callback page posts what the authorization server sent back. Only the person who started the sign-in may finish it, before it expires and while they still manage the agent; \`iss\`, when sent, must be the pinned issuer. The tokens are stored as the agent's connection and a \`connect_workspace_mcp_server\` receipt is written on the agent. ${AGENT_MCP_CONNECTION_USE}`,
    auth: "session",
    body: "CompleteWorkspaceMcpOAuthRequest",
    requestExample: { code: "example-code", state: "example-state" },
    success: {
      status: 200,
      schema: "AgentMcpConnectionResponse",
      description: "Connected; the servers as they are now.",
      example: { servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] } },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools/refresh",
    operationId: "refreshAgentMcpTools",
    tag: "Agents",
    summary: "Read a workspace MCP server's tools again as the agent",
    description: `${AGENT_MCP_CONNECTION_MANAGERS} Lists the server's tools with the agent's own stored credential, as connecting does. The workspace's list stays as it is. An agent not connected to the server answers 400.`,
    auth: "session",
    success: {
      status: 200,
      schema: "AgentMcpConnectionResponse",
      description: "Read; the servers as they are now.",
      example: { servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] } },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect",
    operationId: "disconnectAgentMcp",
    tag: "Agents",
    summary: "Disconnect the agent's own connection to a workspace MCP server",
    description: `${AGENT_MCP_CONNECTION_MANAGERS} Deletes the agent's stored tokens (a static token too) and asks the authorization server to revoke them (best effort; \`revoked\` null when there was nothing to revoke or no endpoint). The workspace's connection stays as it is. Disabling the member who connected it disconnects it too, without the revocation request. A server that takes no credential answers 400 \`no_credential\`, one of an \`auth_kind\` this release does not know 400 \`auth_kind_unsupported\`. Writes a \`disconnect_workspace_mcp_server\` receipt on the agent.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DisconnectAgentMcpConnectionResponse",
      description:
        "Disconnected; the servers as they are now, and whether the authorization server accepted the revocation.",
      example: {
        servers: { items: [EXAMPLE_AGENT_WORKSPACE_MCP_SERVER] },
        revoked: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/github/pull-request",
    operationId: "getAgentPullRequestSettings",
    tag: "Agents",
    summary: "Retired: the agent's pull request settings",
    description:
      "Retired with the pull request settings. Answers `inherit`, no `template`, no `template_name` and `pull_request_revision` 0, whatever was saved before. The route will be removed in a later release. Whoever manages the agent reads it, and so do the live members of its managing team.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentPullRequestResponse",
      description: "The defaults.",
      example: {
        pull_request: {
          formatting: "inherit",
          template: null,
          template_name: null,
        },
        pull_request_revision: 0,
      },
    },
    errors: [401, 403, 404, 503],
    deprecated: true,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/github/pull-request",
    operationId: "putAgentPullRequestSettings",
    tag: "Agents",
    summary: "Retired: change the agent's pull request settings",
    description:
      "Retired with the pull request settings: a pull request is laid out on the repository's template when it has one, else the platform's, and always links the session. A signed-in console session is answered 410 ENDPOINT_RETIRED with `details.reason_code` `pull_request_settings_retired`, whatever its body, and nothing is stored; the checks the protected `/v1` routes share come first (401 without a login, 403 on a failed CSRF check, 408 and 413 while the body is read). The route will be removed in a later release. Settings saved before are not read.",
    auth: "session",
    success: { status: 204, never: true },
    errors: [401, 403, 410, 413, 503],
    errorCodes: { 410: ["ENDPOINT_RETIRED"] },
    idempotent: false,
    deprecated: true,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/github/enabled",
    operationId: "putAgentGitHubEnabled",
    tag: "Agents",
    summary: "Turn the agent's GitHub use on or off",
    description:
      "Applies at once, without a new settings version: off refuses every GitHub token for the agent's sessions from the next request on, running ones included (403 `GITHUB_REFUSED` `github_disabled`). Writes a `set_agent_github` receipt when the value changes; `receipt_id` is null when it already held. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: "PutAgentGitHubEnabledRequest",
    requestExample: { enabled: false },
    success: {
      status: 200,
      schema: "PutAgentGitHubEnabledResponse",
      description: "Saved.",
      example: { enabled: false, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/github/activity",
    operationId: "getAgentGitHubActivity",
    tag: "Agents",
    summary: "The agent's latest GitHub receipts",
    description:
      "Up to 20 receipts, newest first: `set_agent_github`, `set_agent_mcp` (a save of the agent's MCP settings, with the names before and after and no values), the `create_agent_release` and `activate_agent` receipts that changed the GitHub settings (`result.github_changed`), and for the agent's sessions a refused `mint_github_token` (`failed`, with `result.reason_code`; a token handed out is left out, since every clone and push writes one), `dispatch_workflow`, `rerun_workflow` and `review_pull_request`. Found by target, not by actor, so settings a person saved are listed. Session receipts come only from sessions the caller can see, filtered before the 20 are cut: an agent manager is not shown a private session nobody shared with them. Whoever manages the agent reads it, and so do the live members of its managing team.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentGitHubActivityResponse",
      description: "The receipts.",
      example: { items: [] },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "get",
    path: "/v1/agents/{id}/slack/app",
    operationId: "getSlackApp",
    tag: "Agents",
    summary: "The agent's Slack app, if the platform made one",
    description:
      "The agent's live Slack app (`creating`, `created` or `deleting`), or null when it has none. Secrets appear only as whether each is stored; `secrets.slack_bot_token.configured` says whether Slack handed over a bot token; an install refused after the code exchange keeps it, so the agent's `slack_bot` identity is what says the app is installed. The install link comes from `POST /v1/agents/{id}/slack/install/start`. `warnings` says why every Slack mention and DM would be refused with a notice in the thread: `no_active_release` before an activation, `release_unavailable` (with the `settings_id`) while the active settings' connection is disabled or gone, or its model left the connection's list, and `repository_required` (with the `settings_id`) while a session cannot start: the settings name a repository the catalog or the workspace's repository ceiling does not allow, or the agent's GitHub settings cannot be read. Connecting is not blocked. `config_token_issuer_changed` (with the app's maker as `previous_user_id` and the token's issuer as `user_id`) says the App Configuration Token now belongs to another Slack user than the one who made this app, who may not be able to manage it or install it. `config_token` is the workspace's App Configuration Token state (`unset`, `active`, `needs_reentry`), readable here by the agent's admins too: only `active` can create the app, and only an admin can set it. `events.last_received_at` is when a request signed by the app last reached the events route (kept to within a minute), absent before any; `events.state` stays `verified` when Slack stops sending, so an old `last_received_at` on an app that should be busy says events are being lost before they arrive. `manifest_sync` is the last check of the app's manifest against this server's build, null before any: each start of the API reads every agent app's manifest from Slack (`apps.manifest.export`) and, when only its bot events differ, sends the whole manifest again, which Slack takes without a new install; an app whose bot scopes differ is left for an admin. A recheck and an install's Finalize record their send too. `manifest_sync.error` null: nothing is left for the server to send on its own (the manifest was current or was sent, or it waits for an install: no event subscription yet, or bot scopes that changed). Otherwise the app needs an update: `config_token_inactive` (no active App Configuration Token, nothing was read or sent), `events_url_unset`, `slack_refused` or `no_answer`; the next start or a recheck tries again. `reauthorization` lists the bot scopes this build asks for that the installed app's bot token was not granted (`missing_scopes`), null when it holds them all or before the grant is known (the install records it, each start of the API reads it again from Slack with `auth.test`): Slack needs the manifest and a new install (OAuth) before they apply, which `POST /v1/agents/{id}/slack/app/approval/start` does in one step. `missing_features` names the features those scopes belong to, which stay off until then. Admins, the agent's admins and the live members of its managing team; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetSlackAppResponse",
      description: "The agent's app, or null.",
      example: {
        slack_app: EXAMPLE_SLACK_APP,
        event_url:
          "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        events: {
          state: "verified",
          checked_at: "2026-10-28T00:00:00.000Z",
          url: "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
          last_received_at: "2026-11-24T01:12:00.000Z",
        },
        manifest_sync: { error: null, checked_at: "2026-11-25T00:00:00.000Z" },
        missing_features: [],
        reauthorization: null,
        warnings: [],
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack/app/approval/start",
    operationId: "startSlackAppApproval",
    tag: "Agents",
    summary: "Get a single-use link that approves the agent's Slack app again",
    description:
      "For an installed app that needs scopes it was not granted. Sends Slack the app's manifest with everything this build needs, and once Slack took it returns the same consent URL as `POST /v1/agents/{id}/slack/install/start`, under the same rules. When Slack refuses the manifest or does not answer, there is no link and nothing is recorded, so the request can be made again. `return_to` names the console page the person goes back to, `approvals` or `agent`; `POST /v1/slack/install/complete` answers it, also in `error.details` when the approval failed. Writes a `start_slack_app_approval` receipt. Admins and the agent's admins from a signed-in console; API keys are refused.",
    auth: "session",
    body: "StartSlackAppApprovalRequest",
    requestExample: { return_to: "approvals" },
    success: {
      status: 200,
      schema: "StartSlackInstallResponse",
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `${EXAMPLE_SLACK_AUTHORIZE_URL}&state=<single-use>`,
        expires_at: "2026-10-24T09:10:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_APP_CREATING",
        "SLACK_APP_GONE",
        "REVISION_CONFLICT",
        "CONFIG_TOKEN_INVALID",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Here: the agent's app is being deleted, or was deleted while Slack was asked.",
      BACKEND_UNAVAILABLE:
        "Also without an https events address, or when Slack refuses or loses the manifest update.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack/app/events/recheck",
    operationId: "recheckSlackAppEvents",
    tag: "Agents",
    // Sending the same manifest again is harmless.
    idempotent: false,
    summary: "Send the agent app's Request URL to Slack again",
    description:
      "Sends the app's whole manifest again with its Request URL (`apps.manifest.update`), as the install does. Slack may not check an unchanged URL again; Retry (or Verify) on the app's Event Subscriptions page makes it check. Slack's check arrives as a signed `url_verification`, which the events route answers with its challenge and nothing else; the app then reads `events.state: verified`. An app already verified stays verified, also when the URL changes, since Slack carries a verified Request URL over a manifest update without checking it again; a refused update of a changed URL reads `failed`. `events.url` is the Request URL last sent to Slack, null before any. `reinstall_required: true` means Slack answered that the manifest asks for a scope the install lacks: the app must be installed again before the new scopes apply. The send is recorded in `manifest_sync`, so an app that needed an update reads `error: null` after it. Admins and the agent's admins from a signed-in console; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "RecheckSlackAppEventsResponse",
      description: "The agent's app after the manifest was sent.",
      example: {
        reinstall_required: false,
        slack_app: EXAMPLE_SLACK_APP,
        event_url:
          "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        events: {
          state: "verified",
          checked_at: "2026-10-28T00:00:00.000Z",
          url: "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        },
        manifest_sync: { error: null, checked_at: "2026-11-25T00:00:00.000Z" },
        missing_features: [],
        reauthorization: null,
        warnings: [],
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["CONFIG_TOKEN_INVALID"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also without an https events address (`CONSOLE_ORIGIN`, or the address saved with PUT /v1/slack-settings when events enter apart from the console), or when Slack refuses or loses the manifest update.",
    },
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack/app",
    operationId: "createSlackApp",
    tag: "Agents",
    summary: "Create the agent's Slack app",
    description:
      "Creates one Slack app for the agent with the workspace's App Configuration Token (`apps.manifest.create`): the agent's name, its bot, the agent view and the bot scopes, with no event subscriptions yet. The app is recorded as `creating` before Slack is asked; its signing and client secrets are stored by the server under the app and never returned. Asking again for an agent that has its app returns the same app with `created: false`. If Slack's answer was lost the app stays `creating` and the next request answers 409 SLACK_APP_CREATING; once `uncertain` (a read says so too), a workspace admin checks api.slack.com/apps, deletes any app made then, and retries with `replace_uncertain: true`. That retry takes `workspace.manage`, and its `recreate_slack_app` receipt says how it ended. An app Slack made that could not be recorded is deleted in Slack again. `warnings` says when the config token now belongs to another Slack user than the one who made the workspace's previous app (`config_token_issuer_changed`), and, as on GET, when the active settings cannot start a session (`release_unavailable`, `repository_required`); none stops the request. The agent needs active settings. Installing it into Slack starts at `POST /v1/agents/{id}/slack/install/start`. Admins and the agent's admins from a signed-in console; API keys are refused.",
    auth: "session",
    body: "CreateSlackAppRequest",
    requestExample: { replace_uncertain: false },
    success: {
      status: 200,
      schema: "CreateSlackAppResponse",
      description:
        "The agent's app, whether this request created it, and any warnings.",
      example: {
        slack_app: EXAMPLE_SLACK_APP,
        created: true,
        warnings: [],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "AGENT_NOT_ACTIVE",
        "CONFIG_TOKEN_INVALID",
        "SLACK_APP_CREATING",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the agent's app is being deleted.",
      BACKEND_UNAVAILABLE:
        "Also when the API runs without `CONSOLE_ORIGIN`, when Slack refused the manifest (`error.details.slack_error`; nothing was created) or could not be reached.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/agents/{id}/slack/install/start",
    operationId: "startSlackInstall",
    tag: "Agents",
    summary: "Get a single-use link that installs the agent's Slack app",
    description: `Returns Slack's consent URL for the agent's app with a new OAuth \`state\`, valid ${SLACK_INSTALL_STATE_TTL_SECONDS / 60} minutes; every call makes another. The state is bound to the caller, the workspace, the agent and the app, and only that caller can complete it (\`POST /v1/slack/install/complete\`). The app must be \`created\`: none answers 404, one still being created 409 SLACK_APP_CREATING, one being deleted 409 REVISION_CONFLICT. When the config token belongs to the Slack user who made the app, Slack is first asked whether the app still exists (\`apps.manifest.export\`): when Slack says it does not, the answer is 409 SLACK_APP_GONE; when the check fails any other way, or the token is another Slack user's (GET warns with \`config_token_issuer_changed\`), the link is made anyway. The Slack team it must be installed in is the one the workspace's App Configuration Token belongs to (409 CONFIG_TOKEN_INVALID when none is set). Admins and the agent's admins from a signed-in console; API keys are refused.`,
    auth: "session",
    success: {
      status: 200,
      schema: "StartSlackInstallResponse",
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `${EXAMPLE_SLACK_AUTHORIZE_URL}&state=<single-use>`,
        expires_at: "2026-10-24T09:10:00Z",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: {
      409: [
        "SLACK_APP_CREATING",
        "SLACK_APP_GONE",
        "REVISION_CONFLICT",
        "CONFIG_TOKEN_INVALID",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the agent's app is being deleted.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/slack/install/complete",
    operationId: "completeSlackInstall",
    tag: "Agents",
    summary: "Finish installing an agent's Slack app with what Slack returned",
    description:
      "The console's callback page sends the `state` and the `code` (or Slack's `error`) from Slack's redirect, with the agent it is for. The state is spent first, whatever happens next: unknown, spent, expired, or issued to another caller, workspace, agent or app answers 409 SLACK_INSTALL_STATE_INVALID with `error.details.reason_code`. An `error` from Slack (e.g. `access_denied`) answers 409 SLACK_INSTALL_DENIED. The code is exchanged with `oauth.v2.access`; unless the answer names the agent's app, the workspace's Slack team, no enterprise install and every bot scope, nothing is stored (409 SLACK_INSTALL_REJECTED). Then the bot token is sealed under the app (never returned), the install is verified with the token itself (`auth.test` and `bots.info`), the agent's identity is linked, and the steps after an install run; `finalized: false` says those failed and the install stands. Installing again with a new link replaces the bot token and keeps the one install. Every answer carries `Referrer-Policy: no-referrer`. Admins and the agent's admins from a signed-in console; API keys are refused. Storing the token writes an `approve_slack_app` receipt, and a new identity a `link_agent_identity` one. `return_to` is what the approval was started with, null for `POST /v1/agents/{id}/slack/install/start`.",
    auth: "session",
    body: "CompleteSlackInstallRequest",
    requestExample: {
      agent_id: EXAMPLE_AGENT_ID,
      state: "state-from-the-redirect",
      code: "code-from-the-redirect",
    },
    success: {
      status: 200,
      schema: "CompleteSlackInstallResponse",
      description:
        "The app, its verified install, the agent's identity and whether the steps after the install ran.",
      example: {
        slack_app: {
          ...EXAMPLE_SLACK_APP,
          secrets: {
            ...EXAMPLE_SLACK_APP.secrets,
            slack_bot_token: {
              configured: true,
              last4: "a1b2",
              updated_at: "2026-10-24T09:05:00Z",
              updated_by: null,
            },
          },
        },
        installation: {
          id: "3c5e7a9b-1d2f-4a6b-8c0d-2e4f6a8b0c1d",
          app_id: EXAMPLE_SLACK_APP.app_id,
          team_id: "T0A1B2C3D",
          bot_user_id: "U0B1C2D3E",
          status: "verified",
        },
        agent_identity: {
          id: "5e7a9c1b-3d4f-4b6c-8d0e-4f6a8b0c2d3e",
          agent_id: EXAMPLE_AGENT_ID,
          provider: "slack_bot",
          app_id: EXAMPLE_SLACK_APP.app_id,
          team_id: "T0A1B2C3D",
          bot_user_id: "U0B1C2D3E",
          credential_ref: `slack_app:${EXAMPLE_SLACK_APP.id}/slack_bot_token`,
          status: "active",
          revision: 1,
          created_by: "7a9c1e3b-5d6f-4c8d-9e0f-6a8b0c2d4e5f",
          created_at: "2026-10-24T09:05:00Z",
          revoked_at: null,
        },
        receipt_id: "9c1e3a5b-7d8f-4e0a-8b1c-8b0c2d4e6f7a",
        finalized: true,
        warnings: [],
        return_to: "approvals",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_INSTALL_STATE_INVALID",
        "SLACK_INSTALL_DENIED",
        "SLACK_INSTALL_REJECTED",
        "SLACK_INSTALL_CONFLICT",
        "AGENT_IDENTITY_TAKEN",
        "CREDENTIAL_REF_IN_USE",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Here: the agent's app changed, or the install was revoked, while it was being installed; start again.",
      BACKEND_UNAVAILABLE: "Also when Slack could not be reached; start again.",
    },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/slack/events/{agent_id}",
    operationId: "receiveSlackEvent",
    tag: "Slack callbacks",
    summary: "Slack's Events API request URL for one agent's app",
    description:
      "Called by Slack, not by people: each agent app's event subscription points here (Finalize registers it when an https events address is known: `CONSOLE_ORIGIN`, or the address saved with PUT /v1/slack-settings when events enter apart from the console). The body is read up to 256 KiB (413 above that), then checked in this order: the `v0` signature (`X-Slack-Signature`) over the raw bytes with the app's signing secret, the `X-Slack-Request-Timestamp` within 300 seconds, then the JSON. An unknown agent, an agent without a created app, an app without a signing secret, a wrong, missing or stale signature all answer the same 401. A signed `url_verification` answers its `challenge`. An `event_callback` is stored once per `(team_id, event_id)`, so Slack's retries (`X-Slack-Retry-Num`) answer 200 without a second row; one for another app or team than the agent's install, from a bot, or of a message subtype other than `thread_broadcast`, is stored as dropped with its reason. `app_uninstalled` and `tokens_revoked` mark the install revoked and revoke the agent's identity on it, so the console shows the app as needing a reinstall; a repeat or an event sent before a reinstall changes nothing. `user_change` and `team_join` are not stored: only the person's kind (a member, a guest, or of another organization) is taken for the agent's install where the event arrives, and nothing else of the profile is kept or logged; one without its user object answers 400. Any other envelope type answers 200 and is ignored. A failed write answers 5xx so Slack sends the event again, and so does a signed event not stored within 2.5 seconds (503), inside Slack's 3-second limit; a write that lands after that answer is the one the retry finds. Counted only once the signature holds, so a request that fails it takes no room: per agent (installation config `slack_events_agent_per_minute`), other bots' posts to an agent apart from people's (`slack_events_bot_per_minute`), and overall (`slack_events_global_per_minute`), each per api process and minute; past one, 429 with `Retry-After`. A signed `user_change` or `team_join` is counted in none of these three: Slack sends one per profile change of anyone in the team and bounds them itself per app and team. Reads of the signing secret of an agent this process has not found before, as for an unknown agent id, are bounded at 1,000 a minute per process (429); a known agent's secret is read again past its cache time without counting. While the installation config cannot be read, 503.",
    auth: "public",
    body: "SlackEventEnvelope",
    requestExample: {
      token: "legacy-verification-token",
      team_id: "T0A1B2C3D",
      api_app_id: EXAMPLE_SLACK_APP.app_id,
      event: {
        type: "app_mention",
        user: "U0PERSON1",
        text: "<@U0B1C2D3E> summarize this thread",
        channel: "C0CHANNEL1",
        ts: "1761300000.000100",
      },
      type: "event_callback",
      event_id: "Ev0A1B2C3D4E",
      event_time: 1761300000,
    },
    success: {
      status: 200,
      schema: "SlackEventsResponse",
      description:
        '`{"challenge": ...}` for a url_verification, `{"ok": true}` for everything else that was signed.',
      example: { ok: true },
    },
    errors: [400, 401, 413, 429, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/slack/interactions/{agent_id}",
    operationId: "receiveSlackInteraction",
    tag: "Slack callbacks",
    summary: "Slack's interactivity request URL for one agent's app",
    description:
      'Called by Slack, not by people: each agent app\'s interactivity points here, beside its events route (Finalize registers both when an https events address is known, as for the events route). It takes the buttons and the modal of the messages the agent posts in a thread when its session waits on a person: allow or deny a tool permission, answer a question. The form body is read up to 256 KiB (413 above that) and checked as events are: the `v0` signature over the raw bytes with the app\'s signing secret and the timestamp within 300 seconds, else the same 401. The `payload` field is Slack\'s JSON. Each press is judged for the Slack user who pressed it, through their linked account, as the same `session.approve` decision the web makes; a refusal, or a request already answered, is told to that person alone and nothing is answered twice. A request settled here updates its message in place with who settled it and how. A `block_actions` press answers `{"ok": true}`; a submitted question modal answers `{"response_action": "clear"}`, or `errors` naming the blocks to fix. Rate limited per agent and overall before any database read (429).',
    auth: "public",
    body: "SlackInteractionForm",
    form: true,
    requestExample: {
      payload: JSON.stringify({
        type: "block_actions",
        api_app_id: EXAMPLE_SLACK_APP.app_id,
        team: { id: "T0A1B2C3D" },
        user: { id: "U0PERSON1" },
        channel: { id: "C0CHANNEL1" },
        message: { ts: "1761300000.000200", thread_ts: "1761300000.000100" },
        trigger_id: "1761300000.1234.abcdef",
        actions: [
          {
            action_id: "permission.allow",
            value: JSON.stringify({
              s: "019a0000-0000-7000-8000-0000000000d1",
              r: "toolu_01",
            }),
          },
        ],
      }),
    },
    success: {
      status: 200,
      schema: "SlackInteractionResponse",
      description:
        '`{"ok": true}` for a button press, `{"response_action": "clear"}` or `{"response_action": "errors", ...}` for a submitted modal.',
      example: { ok: true },
    },
    errors: [400, 401, 413, 429, 503],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/github/webhook",
    operationId: "receiveGitHubWebhook",
    tag: "GitHub callbacks",
    summary: "GitHub's webhook URL for the workspaces' GitHub Apps",
    description:
      "Called by GitHub, not by people: an App's webhook points here (`<webhook_public_url>/v1/github/webhook`, saved with PUT /v1/github-webhook-settings), one URL for every App. `X-GitHub-Hook-Installation-Target-ID` names the App; the raw body, read up to 64 KiB (413 above that), must carry an `X-Hub-Signature-256` that one stored webhook secret of that App verifies, compared in constant time, before anything in it is read. A missing or wrong signature, or an App with no secret stored, answers 401 and starts nothing. A signed `push` is read only for `installation.id`, `repository.id` and `ref`, and wakes the check of every skill repository read through `installation` of a connection whose secret verified it, with that installation and repository (by id), following the branch or tag `ref` names, with a skill switched on and not last stopped by `access_lost` or `owner_changed`; a repository read as `public` takes no push. The check is the one **Check now** runs, with `last_sync.trigger.kind` `push`: it asks GitHub again, before any of the repository's data, whether an installation of its App still covers it, unsuspended and granted contents, resolves the ref itself and never uses the commit or files the body names, and what passes waits for an admin's approval. Pushes that arrive while a check of the repository runs fold into one more run. It answers 202 before the checks run. Any other event, or a push that matches no repository, answers 202 and wakes nothing. Deliveries are not deduplicated by `X-GitHub-Delivery`: a check reads the repository as it is now, however often a push arrives. Rate limited per App and overall before any database read (429): past the App's rate every push of that App is refused, and its repositories find new versions at the daily check or **Check now**.",
    auth: "public",
    success: {
      status: 202,
      schema: "GitHubWebhookResponse",
      description: "Signed; checks run after the answer.",
      example: { accepted: true },
    },
    errors: [401, 413, 429],
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/api-keys",
    operationId: "createApiKey",
    tag: "API keys",
    summary: "Issue a personal key or an agent key",
    description:
      "A personal key is the caller's own; an agent key names its agent in `agent_id` and takes an admin or that agent's admin. No key reaches a whole workspace: an agent key without `agent_id` is a 400. `name` (1-64 characters once trimmed) is optional. `scopes` may not exceed what the caller holds now (403 SCOPE_NOT_GRANTABLE); within that, either kind may hold any scope, `sessions:approve` included. A personal or agent key holding `sessions:approve` still never approves a session it started itself. An API key never issues one. `expires_at` stays inside the installation's maximum for the key's kind (GET /v1/credential-lifetimes, 365 days unless an admin changed it): left out, the key expires 90 days from now, or at that maximum when it is shorter; later than the maximum is a 400 with `details.reason_code: expires_beyond_max` and the maximum in `details.max_days`. Only where an admin set that kind to no maximum does a key issued without `expires_at` stay valid until revoked. The secret is returned once; only its sha256 is stored. Writes a `create_api_key` receipt.",
    auth: "session",
    body: "CreateApiKeyRequest",
    success: { status: 201, schema: "CreateApiKeyResponse" },
    errors: [400, 401, 403, 404, 413, 503],
    errorCodes: { 403: ["FORBIDDEN", "SCOPE_NOT_GRANTABLE"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/api-keys",
    operationId: "listApiKeys",
    tag: "API keys",
    summary: "The caller's personal keys and the agent keys they manage",
    description:
      "Admins see every agent key; an agent's admin sees that agent's keys. Who sees which agent keys is read from the caller's role on every page, so a page read after a role change follows the new role. Newest `created_at` first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. Secrets are never returned.",
    auth: "session",
    query: "ListApiKeysQuery",
    success: { status: 200, schema: "ListApiKeysResponse" },
    errors: [400, 401, 403, 503],
  },
  {
    method: "delete",
    path: "/v1/api-keys/{id}",
    operationId: "revokeApiKey",
    tag: "API keys",
    summary: "Revoke a key",
    description:
      "Takes the right issuing that kind of key takes. Revoking a key already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_api_key` receipt.",
    auth: "session",
    success: { status: 200, schema: "RevokeApiKeyResponse" },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/permissions",
    operationId: "getWorkspacePermissions",
    tag: "Members",
    summary: "Read roles, groups, assignments and the permission matrix",
    description:
      "Signed-in workspace admins (`member.manage`). Returns the current revision, base role rules, active members and teams. `inactive_targets` names the deactivated members and archived teams that still have an assignment. Only actions marked `assignable` accept overrides. On a matrix row, `primary_owner` requires the workspace's primary owner. On a member, it identifies that person. Private resources also require a visibility check.",
    auth: "session",
    success: {
      status: 200,
      schema: "WorkspacePermissions",
      description:
        "The current policy, active directory and action matrix. This example shows one row.",
      example: {
        revision: 1,
        policy: EXAMPLE_POLICY,
        teams: [],
        users: [
          {
            id: EXAMPLE_USER_ID,
            name: "Ada",
            email: "ada@example.com",
            role: "member",
          },
        ],
        inactive_targets: [],
        matrix: [
          {
            action: "agent.create",
            roles: ["admin", "member"],
            agent_admin: false,
            scope: null,
            primary_owner: false,
            outside_share: false,
            assignable: true,
            check: "role",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/workspace/permissions/preview",
    operationId: "previewWorkspacePermissions",
    tag: "Members",
    summary: "Review a proposed policy",
    description:
      "Signed-in workspace admins (`member.manage`). Send a policy object or the original JSON or YAML text in document. The server checks the revision, workspace, targets, references and permitted actions before returning normalized data and a diff. Nothing is saved.",
    auth: "session",
    body: "PermissionPreviewRequest",
    requestExample: { revision: 0, document: EXAMPLE_POLICY },
    success: {
      status: 200,
      schema: "PermissionPreview",
      description:
        "The full proposed replacement and each added, modified or removed entry.",
      example: {
        revision: 0,
        policy: EXAMPLE_POLICY,
        changes: [
          {
            section: "assignments",
            id: `user:${EXAMPLE_USER_ID}`,
            change: "add",
          },
        ],
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/workspace/permissions",
    operationId: "replaceWorkspacePermissions",
    tag: "Members",
    summary: "Apply a reviewed permission policy",
    description:
      "Signed-in workspace admins (`member.manage`). Send the revision and policy from preview. Omitted entries are removed. The save rechecks the editor and live targets. On REVISION_CONFLICT, read and review the current policy again. A change records a set_workspace_permissions receipt.",
    auth: "session",
    body: "ReplaceWorkspacePermissionsRequest",
    requestExample: { revision: 0, policy: EXAMPLE_POLICY },
    success: {
      status: 200,
      schema: "PermissionPolicySnapshot",
      description:
        "The saved document and revision. Saving identical content preserves the revision.",
      example: { revision: 1, policy: EXAMPLE_POLICY },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspace/permissions/export",
    operationId: "exportWorkspacePermissions",
    tag: "Members",
    summary: "Export the saved policy",
    description:
      "Signed-in workspace admins (`member.manage`). Choose json or yaml. The document contains workspace-local identifiers. It omits memberships, resource relationships, credentials and the revision.",
    auth: "session",
    query: "PermissionExportQuery",
    success: {
      status: 200,
      schema: "PermissionExport",
      description: "The current policy encoded as requested.",
      example: { document: JSON.stringify(EXAMPLE_POLICY, null, 2) },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/members/{user_id}/permissions",
    operationId: "getEffectivePermissions",
    tag: "Members",
    summary: "Explain a member’s saved permissions",
    description:
      "Signed-in workspace admins (`member.manage`). Returns effects and their direct, team, role and group sources. Denials take priority, except for the primary owner: their denials are listed in `not_applied` and change nothing. A conditional result still needs the actual resource or scope check. An inactive or unknown member returns 404.",
    auth: "session",
    success: {
      status: 200,
      schema: "EffectivePermissions",
      description:
        "The base role and effective actions. This example shows one direct denial.",
      example: {
        revision: 1,
        user_id: EXAMPLE_USER_ID,
        role: "member",
        permissions: [
          {
            action: "agent.create",
            result: "deny",
            sources: [
              {
                target: { kind: "user", id: EXAMPLE_USER_ID },
                action: "agent.create",
                effect: "deny",
                role_id: null,
                group_id: null,
              },
            ],
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/teams",
    operationId: "createTeam",
    tag: "Teams",
    summary: "Create a team",
    description:
      "Admins (`team.manage`). A live team's name is unique in its workspace (409 ALREADY_EXISTS). Writes a `create_team` receipt.",
    auth: "session",
    body: "CreateTeamRequest",
    requestExample: { name: EXAMPLE_TEAM.name },
    success: {
      status: 201,
      schema: "TeamChangeResponse",
      description:
        "The team, created with no members; `receipt_id` names its `create_team` receipt.",
      example: {
        team: { ...EXAMPLE_TEAM, member_count: 0, revision: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/teams",
    operationId: "listTeams",
    tag: "Teams",
    summary: "The workspace's teams, by name",
    description: `Every member reads it. \`member_count\` counts the active people only. \`leads\` names the team's active leads, earliest added first, each by \`user_id\` and \`display_name\` alone. Archived teams are left out. \`q\` keeps the teams whose name contains it, ignoring case. ${TEAM_PAGES}`,
    scope: "read",
    auth: "session",
    query: "ListTeamsQuery",
    success: {
      status: 200,
      schema: "ListTeamsResponse",
      description: "A page of the workspace's live teams.",
      example: {
        items: [
          {
            ...EXAMPLE_TEAM,
            leads: [{ user_id: EXAMPLE_USER_ID, display_name: "Ada" }],
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/my-teams",
    operationId: "listMyTeams",
    tag: "Teams",
    summary: "The teams the caller belongs to",
    description: `Any signed-in person, as of this request: each team's id and name and the caller's \`role\` in it (\`lead\` or \`member\`), never who else is in it. ${TEAM_PAGES}`,
    auth: "session",
    query: "ListMyTeamsQuery",
    success: {
      status: 200,
      schema: "ListMyTeamsResponse",
      description: "The caller's live teams, by name.",
      example: {
        items: [
          {
            id: EXAMPLE_TEAM_ID,
            name: EXAMPLE_TEAM.name,
            role: "lead",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/teams/{team_id}",
    operationId: "getTeam",
    tag: "Teams",
    summary: "A team and its members",
    description:
      "An admin, and a person in the team now, read all of it (`TeamDetail`), read only: changing it stays with admins. Any other member reads its public view (`TeamPublicDetail`): the active people in it, each by `user_id`, `display_name` and `role` alone.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "GetTeamResponse",
      description: "The team and the people in it now.",
      example: {
        ...EXAMPLE_TEAM,
        members: [
          {
            user_id: EXAMPLE_USER_ID,
            email: "ada@example.com",
            display_name: "Ada Owner",
            role: "lead",
            added_by: EXAMPLE_USER_ID,
            added_at: "2026-10-23T09:00:00Z",
            disabled_at: null,
          },
          {
            user_id: EXAMPLE_TEAM_MEMBER_ID,
            email: "grace@example.com",
            display_name: null,
            role: "member",
            added_by: EXAMPLE_USER_ID,
            added_at: "2026-10-24T09:00:00Z",
            disabled_at: "2026-10-25T09:00:00Z",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "patch",
    path: "/v1/teams/{team_id}",
    operationId: "updateTeam",
    tag: "Teams",
    summary: "Rename a team",
    description:
      "Writes a `rename_team` receipt unless the name is unchanged (`receipt_id` null).",
    auth: "session",
    body: "UpdateTeamRequest",
    requestExample: { name: "research leads" },
    success: {
      status: 200,
      schema: "TeamChangeResponse",
      description: "The team after the rename.",
      example: {
        team: { ...EXAMPLE_TEAM, name: "research leads", revision: 4 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/teams/{team_id}/slack-channels",
    operationId: "searchTeamSlackChannels",
    tag: "Teams",
    summary: "Search the public Slack channels for a team's managing channel",
    description:
      "For the picker of the team's managing channel (`PUT /v1/teams/{team_id}/managing-slack-channel`), open to whoever may name it: a workspace admin or a live member of the team. Channels whose name starts with `q` (any case, a leading `#` ignored), `limit` per page (default 20, at most 50), read with the bot of an agent app of the workspace that is installed. Only public channels are listed: a private channel's name is not shown to everyone who may name the team's, so a private channel is named by its id or link. `is_member` says whether that bot is in the channel. When no agent's Slack app is installed the answer is 409 SLACK_NOT_INSTALLED and the id is pasted instead. Pages and cursors work as in `GET /v1/agents/{id}/slack/channels`.",
    auth: "session",
    query: "SearchSlackChannelsQuery",
    success: {
      status: 200,
      schema: "SearchSlackChannelsResponse",
      description: "One page of matching public channels.",
      example: {
        items: [
          {
            id: "C0DEPLOY1",
            name: "deploy",
            is_private: false,
            is_member: true,
          },
        ],
        next_cursor: null,
        truncated: false,
        stale: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      400: ["BAD_REQUEST", "CURSOR_EXPIRED"],
      409: ["SLACK_NOT_INSTALLED"],
    },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack is rate limiting with no list read yet (`Retry-After` is Slack's), or when Slack does not answer.",
    },
  },
  {
    method: "put",
    path: "/v1/teams/{team_id}/managing-slack-channel",
    operationId: "setTeamManagingChannel",
    tag: "Teams",
    summary: "Name the Slack channel a team's agents announce themselves in",
    description:
      "The announcement of an agent the team manages goes to this channel when the agent is published (a Slack channel id, `C…` or `G…`, never a direct message); `channel_id` null takes it off. A workspace admin or a live member of the team may set it. Writes a `set_team_managing_channel` receipt unless the channel is unchanged (`receipt_id` null).",
    auth: "session",
    body: "SetTeamManagingChannelRequest",
    requestExample: { channel_id: "C0123ABCD" },
    success: {
      status: 200,
      schema: "TeamChangeResponse",
      description: "The team after the change.",
      example: {
        team: {
          ...EXAMPLE_TEAM,
          managing_slack_channel_id: "C0123ABCD",
          revision: 4,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
  },
  {
    method: "delete",
    path: "/v1/teams/{team_id}",
    operationId: "deleteTeam",
    tag: "Teams",
    summary: "Delete a team",
    description:
      "Every agent the team administered loses it from the next request on; its members keep whatever they hold on their own. A team that is the managing team of a live agent is not deleted: 409 TEAM_MANAGES_AGENTS names those agents in `details.agent_ids`; give them another managing team first. Writes a `delete_team` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: "DeleteTeamResponse",
      description:
        "The team is archived: from now on it answers 404 and lists leave it out. `receipt_id` names its `delete_team` receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["TEAM_MANAGES_AGENTS"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/teams/{team_id}/members",
    operationId: "addTeamMember",
    tag: "Teams",
    summary: "Add a member of the workspace to a team",
    description:
      "No invite and no acceptance: the person is a member of the team at once. A disabled member is not found. Writes an `add_team_member` receipt naming the person, unless they already were in (`receipt_id` null).",
    auth: "session",
    body: "AddTeamMemberRequest",
    requestExample: { user_id: EXAMPLE_TEAM_MEMBER_ID },
    success: {
      status: 200,
      schema: "TeamChangeResponse",
      description: "The team with the person in it.",
      example: { team: EXAMPLE_TEAM, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/teams/{team_id}/members/{user_id}",
    operationId: "removeTeamMember",
    tag: "Teams",
    summary: "Take a member out of a team",
    description:
      "What the person held through the team ends from their next request. A disabled member is not changed: 409 MEMBER_DISABLED, nothing written; reactivate them first. Taking out the last active member of a team that manages a live agent answers 409 LAST_AGENT_ADMIN with those agents in `details.agent_ids`, nothing written; add another member first. Writes a `remove_team_member` receipt naming the person, unless they were not in (`receipt_id` null).",
    auth: "session",
    success: {
      status: 200,
      schema: "TeamChangeResponse",
      description: "The team without the person.",
      example: {
        team: {
          ...EXAMPLE_TEAM,
          name: "research leads",
          member_count: 1,
          revision: 5,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["MEMBER_DISABLED", "LAST_AGENT_ADMIN"] },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/teams/{team_id}/members/{user_id}",
    operationId: "setTeamMemberRole",
    tag: "Teams",
    summary: "Make a team member a lead or a member",
    description:
      "Admins. Every member administers the agents whose managing team this is, whatever the role; only in the holding team that took agents which had none does the role decide, where a `lead` administers them and a `member` does not. People join a team as `member`. A person not in the team is 404; a disabled member is 409 MEMBER_DISABLED with nothing written. Writes a `set_team_member_role` receipt naming the person, unless the role is unchanged (`receipt_id` null).",
    auth: "session",
    body: "SetTeamMemberRoleRequest",
    requestExample: { role: "lead" },
    success: {
      status: 200,
      schema: "TeamChangeResponse",
      description: "The team after the change.",
      example: { team: EXAMPLE_TEAM, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["MEMBER_DISABLED"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/admins",
    operationId: "listAgentAdmins",
    tag: "Agents",
    summary: "The people and teams who administer an agent",
    description:
      "Lists the people and the teams named the agent's admins. `managing_team` is the team that manages the agent. Each team has `member_names`: the display names of the active members who administer the agent through it, and nothing else about them. Read by admins, the agent's own admins and the live members of its managing team (`agent.settings_read`); to anyone else the agent does not exist (404).",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentAdmins",
      description: "The people and the teams named the agent's admins.",
      example: EXAMPLE_AGENT_ADMINS,
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/admins",
    operationId: "addAgentAdmin",
    tag: "Agents",
    summary: "Name a person or a team an agent's admin",
    description:
      "Admins and the agent's own admins name a person. A team's members administer the agent while they are in it, so naming a team needs `team.manage` (admins): anyone else gets 403 FORBIDDEN (`details.reason_code` `role`). A role lost during the request is read again when the team is saved: 403 `team_not_allowed` while the caller still administers the agent, `role` once they no longer do. Taking a team off stays with the agent's admins; admin teams added before stay. Writes an `add_agent_admin` receipt unless they already were one (`receipt_id` null).",
    auth: "session",
    body: "AddAgentAdminRequest",
    requestExample: { team_id: EXAMPLE_TEAM_ID },
    success: {
      status: 200,
      schema: "AgentAdminChangeResponse",
      description: "The agent's admins after the change.",
      example: { admins: EXAMPLE_AGENT_ADMINS, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "delete",
    path: "/v1/agents/{id}/admins/{kind}/{subject_id}",
    operationId: "removeAgentAdmin",
    tag: "Agents",
    summary: "Stop a person or a team administering an agent",
    description:
      "`kind` is `users` or `teams`. Writes a `remove_agent_admin` receipt unless they were not one (`receipt_id` null). The managing team's members administer the agent whatever these rows say, so its last row may go. Only for an agent of the holding team that took agents which had none, removing its only admin, a person or a team, answers 409 LAST_AGENT_ADMIN and changes nothing; add another first. There only the admin rows count, not whether the people in them are still live members.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentAdminChangeResponse",
      description: "The agent's admins after the change.",
      example: {
        admins: { ...EXAMPLE_AGENT_ADMINS, teams: [] },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["LAST_AGENT_ADMIN"] },
    idempotent: false,
  },
  {
    method: "put",
    path: "/v1/agents/{id}/managing-team",
    operationId: "setAgentManagingTeam",
    tag: "Agents",
    summary: "Set an agent's managing team",
    description:
      "The managing team's members administer the agent. Admins and the agent's own admins. An admin names any live team; anyone else only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`). A team that is not in the workspace or is deleted is 404 for an admin. `team_id` cannot be null: every agent has a managing team, and this changes which one. A team with no active member answers 409 LAST_AGENT_ADMIN with the agent in `details.agent_ids`, nothing written. The former team's members lose the agent from their next request.\n\nIts settings go over as they are. What is not named in `keep` is cut in the same transaction: the agent's own secrets with their addresses, its own allowed addresses, its own MCP connections, its repositories, the admins named one by one and its API keys, which are revoked. A list left out of `keep`, or `keep` left out, cuts all of its kind, also what was added since the change was previewed; an id that is no longer there is passed over. Its routines are paused (`paused_reason` `managing_team_changed`) and the approvals and questions its sessions wait on and its open requests to allow an address are cancelled, with whoever asked told. What the workspace opens to every agent stays, and running sessions go on without what was cut. A session shared with the team stays with the team that managed the agent when it was shared. Writes a `set_agent_managing_team` receipt that names what was cut, unless the team is unchanged (`receipt_id` null).",
    auth: "session",
    body: "SetAgentManagingTeamRequest",
    requestExample: {
      team_id: EXAMPLE_TEAM_ID,
      keep: { secret_ids: [EXAMPLE_OWN_SECRET.id] },
    },
    success: {
      status: 200,
      schema: "SetAgentManagingTeamResponse",
      description: "The agent with its managing team.",
      example: { agent: EXAMPLE_AGENT, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["LAST_AGENT_ADMIN"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/managing-team/change",
    operationId: "previewAgentManagingTeamChange",
    tag: "Agents",
    summary: "What changing an agent's managing team would do",
    description:
      "What `PUT /v1/agents/{id}/managing-team` to the team `team_id` would cut, stop and open now, for whoever may make that change; refused as the change is. Writes nothing and holds nothing: what is added after it is read is cut too. `admins` leaves out the new team and its people, who manage the agent through it. A secret is named with its addresses, never its value. A team that manages the agent already is 409 REVISION_CONFLICT.",
    auth: "session",
    query: "PreviewManagingTeamChangeQuery",
    success: {
      status: 200,
      schema: "ManagingTeamChangePreview",
      description: "What the change would do.",
      example: {
        from: EXAMPLE_FORMER_TEAM,
        to: { ...EXAMPLE_TEAM_REVIEW.to, member_count: 4 },
        connections: EXAMPLE_OWN_CONNECTIONS,
        routines_on: 2,
        waiting_requests: 1,
        admins: {
          users: [{ user_id: EXAMPLE_USER_ID, name: "Ada", team_names: [] }],
          teams: [],
        },
        api_keys: [],
        from_team_may_use: true,
        memory_file_count: 5,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["LAST_AGENT_ADMIN", "REVISION_CONFLICT"] },
  },
  {
    method: "get",
    path: "/v1/agents/{id}/managing-team/review",
    operationId: "getAgentManagingTeamReview",
    tag: "Agents",
    summary: "What the last change of an agent's managing team cut",
    description:
      "For the people who read the agent's settings: what the last change of its managing team cut and stopped, and in `to_review` the parts nobody went through yet. `cut` holds only what is still cut: a secret is back once the agent has one of that name, an address, an MCP server or a repository once it has it again. `earlier_api_key_count` counts live keys made before a change that revoked none, which an earlier release made. `review` is null for an agent whose team never changed.",
    auth: "session",
    success: {
      status: 200,
      schema: "GetManagingTeamReviewResponse",
      description: "The last change, or null.",
      example: { review: EXAMPLE_TEAM_REVIEW },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/agents/{id}/managing-team/review",
    operationId: "reviewAgentManagingTeamChange",
    tag: "Agents",
    summary: "Mark a part of that change as gone through",
    description:
      "Admins and the agent's own admins. Takes `part` out of `to_review` for everyone. `changed_at` is the one that was shown: a later change of the team is left to be gone through anew. `api_keys` takes `keep: true` beside it, someone saying that the keys from before the change stay in use, and writes a `keep_agent_api_keys` receipt that names them; without it the part stays until every one of them is revoked. Turns nothing on and connects nothing.",
    auth: "session",
    body: "ReviewManagingTeamChangeRequest",
    requestExample: {
      part: "connections",
      changed_at: EXAMPLE_TEAM_REVIEW.changed_at,
    },
    success: {
      status: 200,
      schema: "GetManagingTeamReviewResponse",
      description: "The change after it.",
      example: {
        review: { ...EXAMPLE_TEAM_REVIEW, to_review: ["routines"] },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/usage",
    operationId: "getAgentUsage",
    tag: "Agents",
    summary: "Who may use an agent",
    description:
      "`scope` is `workspace` (every member of the workspace) or `private` (the members of `teams`). Admins and the agent's own admins read it, as they edit it; never an API key. `revision` is the `If-Match` of the next edit; it moves with every change, and with the archive of a team the agent lists. Reading it changes no session: this is the setting, not a decision.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentUsage",
      description: "The agent's usage setting.",
      example: {
        scope: "private",
        teams: [{ id: EXAMPLE_TEAM_ID, name: "Platform" }],
        revision: 2,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/usage",
    operationId: "putAgentUsage",
    tag: "Agents",
    summary: "Replace who may use an agent",
    description:
      "Admins and the agent's own admins; never an API key. The whole setting is replaced and `If-Match: <revision>` is required, so two edits cannot overwrite each other: the later one answers 412. `private` names at least one team and `workspace` none (400). An admin names any live team; anyone else adds only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`), and removing a team needs only this right. A team that is not in the workspace or is deleted is 404. Archiving a team removes it from every list and moves those agents' `revision`; an agent left `private` with no team admits no one but the people who manage it. Writes a `set_agent_usage` receipt with the setting before and after unless nothing changed (`receipt_id` null, `revision` kept).",
    auth: "session",
    body: "PutAgentUsageRequest",
    requestExample: {
      scope: "private",
      teams: [{ id: EXAMPLE_TEAM_ID }],
    },
    success: {
      status: 200,
      schema: "PutAgentUsageResponse",
      description: "The setting now held, and its new `revision`.",
      example: {
        usage: {
          scope: "private",
          teams: [{ id: EXAMPLE_TEAM_ID, name: "Platform" }],
          revision: 3,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 428, 503],
    errorCodes: {
      412: ["VERSION_MISMATCH"],
      428: ["PRECONDITION_REQUIRED"],
    },
    ifMatch: "revision",
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/agents/{id}/caller-limits",
    operationId: "getAgentCallerLimits",
    screenPending: true,
    tag: "Agents",
    summary: "What callers may do through an agent",
    description:
      "One rule per caller target: the whole `workspace`, a `team` or a Slack `channel`. A rule's `tools_deny` names what the caller may not use; `repositories` and `mcp_servers` name all the caller may use, `null` meaning no limit and `[]` none. Admins and the agent's own admins read it, as they edit it; never an API key. `revision` is the `If-Match` of the next edit; it moves with every change, and with the archive of a team the agent has a rule for. Reading it changes no session: these are stored rules, not a decision.",
    auth: "session",
    success: {
      status: 200,
      schema: "AgentCallerLimits",
      description: "The agent's caller limit rules.",
      example: {
        rules: [
          {
            target: { kind: "team", id: EXAMPLE_TEAM_ID },
            tools_deny: ["shell"],
            repositories: ["platform"],
            mcp_servers: null,
          },
        ],
        revision: 2,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "put",
    path: "/v1/agents/{id}/caller-limits",
    operationId: "putAgentCallerLimits",
    screenPending: true,
    tag: "Agents",
    summary: "Replace what callers may do through an agent",
    description:
      "Admins and the agent's own admins; never an API key. The whole set is replaced and `If-Match: <revision>` is required, so two edits cannot overwrite each other: the later one answers 412. A target is a `workspace`, a `team` or a Slack `channel`, once each; a person is not a target here (400). Tool and MCP server names are not checked. A repository id this edit adds to a target must be in the catalog (400, `details.reason_code` `repository_not_in_catalog`, `details.repository_ids`); an id the target already holds stays, whatever the catalog says now, and counts as no allowance. An admin names any live team; anyone else adds a rule only for a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`), and removing a rule needs only this right. A team that is not in the workspace or is deleted is 404. Archiving a team deletes its rules and moves the `revision` of the agents that had one. A session already running has the limits of whoever started it fixed on it again at its next turn boundary, so a limit this edit lifts no longer holds a widened server or tool back from that turn. Writes a `set_agent_caller_limits` receipt with the rules before and after unless nothing changed (`receipt_id` null, `revision` kept).",
    auth: "session",
    body: "PutAgentCallerLimitsRequest",
    requestExample: {
      rules: [
        {
          target: { kind: "team", id: EXAMPLE_TEAM_ID },
          tools_deny: ["shell"],
          repositories: ["platform"],
          mcp_servers: null,
        },
      ],
    },
    success: {
      status: 200,
      schema: "PutAgentCallerLimitsResponse",
      description: "The rules now held, and their new `revision`.",
      example: {
        limits: {
          rules: [
            {
              target: { kind: "team", id: EXAMPLE_TEAM_ID },
              tools_deny: ["shell"],
              repositories: ["platform"],
              mcp_servers: null,
            },
          ],
          revision: 3,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 428, 503],
    errorCodes: {
      412: ["VERSION_MISMATCH"],
      428: ["PRECONDITION_REQUIRED"],
    },
    ifMatch: "revision",
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/administered-agents",
    operationId: "listAdministeredAgents",
    tag: "Agents",
    summary: "The agents the caller administers",
    description:
      "Directly or through a team, as of this request, newest `created_at` first (ties by `id`, descending): what an agent's admin needs to issue that agent's own key.",
    auth: "session",
    success: { status: 200, schema: "ListAdministeredAgentsResponse" },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/repository-docker-notices",
    operationId: "listRepositoryDockerNotices",
    tag: "Agents",
    summary: "Repositories whose files turned docker on",
    description:
      "For the agents the caller administers (workspace agent managers, while an agent has no administrator of its own): each repository whose `.werft/config.yaml` turned docker on, until the file turns it off or the agent blocks docker, oldest first. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListRepositoryDockerNoticesResponse",
      description: "The repositories, per agent.",
      example: {
        items: [
          {
            agent_id: "019a0000-0000-7000-8000-0000000000a2",
            agent_name: "Builder",
            repository_id: "acme/billing",
            notified_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/ownerless-agents",
    operationId: "listOwnerlessAgents",
    tag: "Agents",
    summary: "The agents no one administers",
    description:
      "Admins (`agent.ownerless.manage`); never an API key. The agents of the workspace whose `ownerless` is true now: not archived or deleted, and no enabled member administers them (an admin row of their own, a live member of an admin team, or a lead of the managing team). Workspace admins do not count unless they are one of those. Read at this request, so an agent leaves the list as soon as someone administers it, before a later pass clears `ownerless_since`. `reason` is `no_admin` when the agent has no admin row, `admins_inactive` when its rows name only disabled people and teams with no active member. Earliest `ownerless_since` first, then those not yet marked, at most 100; `count` is how many there are.",
    auth: "session",
    success: {
      status: 200,
      schema: "ListOwnerlessAgentsResponse",
      description: "The agents no one administers now, and how many.",
      example: {
        items: [
          {
            agent: {
              ...EXAMPLE_AGENT,
              ownerless: true,
              ownerless_since: "2026-11-30T09:00:00Z",
            },
            reason: "admins_inactive",
          },
        ],
        count: 1,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/ownerless-agents/{id}/admins",
    operationId: "assignOwnerlessAgentAdmin",
    tag: "Agents",
    summary: "Name an admin of an agent no one administers",
    description:
      "Admins (`agent.ownerless.manage`); never an API key. Names a person (`user_id`) or a team (`team_id`) admin of an agent `GET /v1/ownerless-agents` lists. The person must be an enabled member, the team live with at least one enabled member: anything else that would still leave the agent with no live admin is 409 ADMIN_SUBJECT_INACTIVE (`details.reason_code` `user_disabled`, `team_archived` or `team_no_active_member`), and no admin or receipt is written. An id that names no member or team of the workspace is 404. An agent archived through the console or `DELETE /v1/agents/{id}` (which sets `deleted_at`) is 404. An agent that someone administers again, or a row whose `status` is `archived` with no `deleted_at`, is 409 AGENT_NOT_OWNERLESS: read the list again. A team whose members kept changing while it was named (three times over, the naming read 20 of its members and, once it had locked them, none was still an active member of the team) is 409 REVISION_CONFLICT: ask again. Writes an `assign_ownerless_agent_admin` receipt.",
    auth: "session",
    body: "AddAgentAdminRequest",
    requestExample: { team_id: EXAMPLE_TEAM_ID },
    success: {
      status: 200,
      schema: "AssignOwnerlessAgentAdminResponse",
      description: "The agent, now administered, and its admins.",
      example: {
        agent: EXAMPLE_AGENT,
        admins: EXAMPLE_AGENT_ADMINS,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "ADMIN_SUBJECT_INACTIVE",
        "AGENT_NOT_OWNERLESS",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "The session wording above does not apply: this request takes no revision, so do not add `expected_revision`. Three times over, the naming read 20 of the team's members and, once it had locked them, none was still an active member of the team. Send the same request again.",
    },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/usable-agents",
    operationId: "listUsableAgents",
    tag: "Agents",
    summary: "The agents the caller could start a session with now",
    description:
      "Every agent `POST /v1/sessions` would accept a start on for this caller at this request, oldest `created_at` first (ties by `id`), 200 per page. `next_cursor` is present only when more follow: pass it back as `cursor` for the next page; on the last page it is left out, so a reader that does not know it still gets the first page as before. The page is cut after every check below, so an agent left out never pushes a usable one off the page. A cursor that does not decode to a position in that order answers 400. The agent is `active` with an `active_settings_id`, the caller may use it (open to the workspace; or a private agent whose teams the caller is in, or that the caller administers or manages, or a workspace admin), and the settings' connection is still in the catalog and their spec verified. A key bound to an agent lists that agent alone when it could start there, and a service key bound to none lists the agents open to the workspace. A private agent the caller may not use is not in the list, and nothing in the answer tells that it exists. Caller limits (`GET /v1/agents/{id}/caller-limits`) remove no agent from the list. Needs `sessions:write`. `id` is what to send as `agent_id`.",
    scope: "write",
    query: "ListUsableAgentsQuery",
    success: {
      status: 200,
      schema: "ListUsableAgentsResponse",
      description: "The agents a start would accept, oldest first.",
      example: {
        items: [
          {
            id: EXAMPLE_AGENT_ID,
            slug: "finance",
            name: "Finance analyst",
            description: "Reads the quarterly reports and flags outliers.",
            managing_team_name: "Finance",
            active_settings_id: "rel_example",
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/connections",
    operationId: "listConnectionOptions",
    tag: "Agents",
    summary: "The enabled provider connections an agent's settings name",
    description:
      "Lists the enabled provider connections of the installation by `id`, with `kind`, `billing` and the `models` an agent's card may name on each. `model_successors` is always empty: a session whose model the connection dropped moves to no other model. An agent's settings name one of them as `connection_id` and run the card's model on it. Never an endpoint or credential. Any member of the workspace reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListConnectionOptionsResponse",
      description: "The enabled connections ordered by `id`.",
      example: {
        items: [
          {
            id: "anthropic-main",
            kind: "anthropic",
            billing: "metered",
            models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
            model_successors: {},
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },

  {
    method: "get",
    path: "/v1/achievement-categories",
    operationId: "listAchievementCategories",
    tag: "Achievements",
    summary: "List the workspace's achievement categories",
    description:
      "Every category of the caller's workspace, archived ones included (`archived_at`), by `position`. A category groups achievement rules; its name is not copied anywhere, so renaming it renames it for past achievements too. Every member reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAchievementCategoriesResponse",
      description: "The categories, by `position` then creation.",
      example: { items: [ACHIEVEMENT_CATEGORY_EXAMPLE] },
    },
    errors: [401, 503],
  },
  {
    method: "post",
    path: "/v1/achievement-categories",
    operationId: "createAchievementCategory",
    tag: "Achievements",
    summary: "Make an achievement category",
    description: `${ACHIEVEMENT_MANAGERS} The name (1 to 32 characters) is unique among the workspace's categories that are not archived (409 ALREADY_EXISTS, \`details.reason_code: name_taken\`). The new category goes after the last one. Writes a \`create_achievement_category\` receipt.`,
    auth: "session",
    body: "CreateAchievementCategoryRequest",
    requestExample: { name: "Delivery" },
    success: {
      status: 201,
      schema: "AchievementCategoryChangeResponse",
      description: "The category made, and its receipt.",
      example: {
        category: ACHIEVEMENT_CATEGORY_EXAMPLE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/achievement-categories/{id}",
    operationId: "updateAchievementCategory",
    tag: "Achievements",
    summary: "Rename or reorder an achievement category",
    description: `${ACHIEVEMENT_MANAGERS} Changes \`name\`, \`position\` or both. A name another category that is not archived holds is 409 ALREADY_EXISTS (\`details.reason_code: name_taken\`). Writes an \`update_achievement_category\` receipt unless nothing changed (\`receipt_id\` null). Another workspace's category is 404.`,
    auth: "session",
    body: "UpdateAchievementCategoryRequest",
    requestExample: { name: "Delivery", position: 1 },
    success: {
      status: 200,
      schema: "AchievementCategoryChangeResponse",
      description: "The category as changed.",
      example: {
        category: { ...ACHIEVEMENT_CATEGORY_EXAMPLE, position: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievement-categories/{id}/archive",
    operationId: "archiveAchievementCategory",
    tag: "Achievements",
    summary: "Archive an achievement category",
    description: `${ACHIEVEMENT_MANAGERS} A category with a rule in use (its latest version, not disabled) is 409 REVISION_CONFLICT with \`details.reason_code: category_in_use\`. Archiving one already archived changes nothing and answers a null \`receipt_id\`; otherwise writes an \`archive_achievement_category\` receipt. Another workspace's category is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "AchievementCategoryChangeResponse",
      description: "The category as archived.",
      example: {
        category: {
          ...ACHIEVEMENT_CATEGORY_EXAMPLE,
          archived_at: "2026-11-02T02:00:00.000Z",
          archived_by: EXAMPLE_USER_ID,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/achievement-types",
    operationId: "listAchievementTypes",
    tag: "Achievements",
    summary: "List the workspace's achievement types",
    description:
      "Every type of the caller's workspace, archived ones included: the built-in `pull_request`, `code_review` and `document` (`builtin: true`, `created_by` null) first, then the ones people made. A type is what a rule counts, and names the kind of evidence it is counted from. Every member reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAchievementTypesResponse",
      description: "The types, built-in first, then by creation.",
      example: { items: [ACHIEVEMENT_TYPE_EXAMPLE] },
    },
    errors: [401, 503],
  },
  {
    method: "post",
    path: "/v1/achievement-types",
    operationId: "createAchievementType",
    tag: "Achievements",
    summary: "Make an achievement type",
    description: `${ACHIEVEMENT_MANAGERS} \`key\` matches \`[a-z][a-z0-9_]{1,40}\` and is unique in the workspace, archived types included (409 ALREADY_EXISTS, \`details.reason_code: key_taken\`); \`key\` and \`evidence_kind\` never change afterwards. A workspace holds at most 50 types that are not archived (409 REVISION_CONFLICT, \`details.reason_code: limit_reached\`). Writes a \`create_achievement_type\` receipt.`,
    auth: "session",
    body: "CreateAchievementTypeRequest",
    requestExample: {
      key: "design_doc",
      name: "Design doc",
      evidence_kind: "out_file",
    },
    success: {
      status: 201,
      schema: "AchievementTypeChangeResponse",
      description: "The type made, and its receipt.",
      example: {
        type: ACHIEVEMENT_TYPE_EXAMPLE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      409: ["ALREADY_EXISTS", "REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"],
    },
    idempotent: false,
  },
  {
    method: "patch",
    path: "/v1/achievement-types/{id}",
    operationId: "updateAchievementType",
    tag: "Achievements",
    summary: "Rename an achievement type",
    description: `${ACHIEVEMENT_MANAGERS} Only \`name\` changes; a body naming \`key\` or \`evidence_kind\` is 400. To count under another key or evidence kind, make a new type and move the rule to it in a new version. Writes an \`update_achievement_type\` receipt unless the name is unchanged (\`receipt_id\` null). Another workspace's type is 404.`,
    auth: "session",
    body: "UpdateAchievementTypeRequest",
    requestExample: { name: "Design document" },
    success: {
      status: 200,
      schema: "AchievementTypeChangeResponse",
      description: "The type as renamed.",
      example: {
        type: { ...ACHIEVEMENT_TYPE_EXAMPLE, name: "Design document" },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievement-types/{id}/archive",
    operationId: "archiveAchievementType",
    tag: "Achievements",
    summary: "Archive an achievement type",
    description: `${ACHIEVEMENT_MANAGERS} A built-in type is never archived (409 REVISION_CONFLICT, \`details.reason_code: builtin\`), nor is one a rule in use counts (\`details.reason_code: type_in_use\`). Archiving one already archived changes nothing and answers a null \`receipt_id\`; otherwise writes an \`archive_achievement_type\` receipt. Another workspace's type is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "AchievementTypeChangeResponse",
      description: "The type as archived.",
      example: {
        type: {
          ...ACHIEVEMENT_TYPE_EXAMPLE,
          archived_at: "2026-11-02T02:00:00.000Z",
          archived_by: EXAMPLE_USER_ID,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/achievement-rules",
    operationId: "listAchievementRules",
    tag: "Achievements",
    summary: "List the workspace's achievement rules",
    description:
      "The latest version of every rule of the caller's workspace, disabled ones included (`disabled_at`), grouped by category in the categories' order and by title within one. A rule is one title, one type and one definition; `judge: always` counts the type's evidence as it appears, `luna` asks the judge whether the definition holds. `agent_ids` is null: every agent; a list of agents leaves out those the caller is not told of. Every member reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "ListAchievementRulesResponse",
      description: "The latest versions.",
      example: { items: [ACHIEVEMENT_RULE_EXAMPLE] },
    },
    errors: [401, 503],
  },
  {
    method: "post",
    path: "/v1/achievement-rules",
    operationId: "createAchievementRule",
    tag: "Achievements",
    summary: "Make an achievement rule",
    description: `${ACHIEVEMENT_MANAGERS} Version 1 of a new rule. \`category_id\` and \`type_id\` name a category and a type of the workspace that are not archived (400, \`details.reason_code: unknown_category\` or \`unknown_type\`); \`agent_ids\` takes only null. A type is counted by one rule in use at a time: a type another rule in use counts is 409 REVISION_CONFLICT with \`details.reason_code: type_in_use\`. A workspace has at most 30 rules in use (\`details.reason_code: limit_reached\`). Writes a \`create_achievement_rule\` receipt naming the rule's id, family and version, never its definition.`,
    auth: "session",
    body: "AchievementRuleRequest",
    requestExample: ACHIEVEMENT_RULE_REQUEST_EXAMPLE,
    success: {
      status: 201,
      schema: "AchievementRuleChangeResponse",
      description: "Version 1, and its receipt.",
      example: {
        rule: ACHIEVEMENT_RULE_EXAMPLE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievement-rules/{family_id}/versions",
    operationId: "createAchievementRuleVersion",
    tag: "Achievements",
    summary: "Edit an achievement rule as its next version",
    description: `${ACHIEVEMENT_MANAGERS} The body is the whole rule, as for a new one. A rule's rows never change: this makes version + 1 under a new id and sets the previous version's \`superseded_by\` to it; achievements already counted keep pointing at the version they were judged by. A disabled rule's new version is disabled too. 400 and 409 \`type_in_use\` as for a new rule; two edits at once are saved one after the other, each as its own version. Writes an \`update_achievement_rule\` receipt with the new and previous version ids, never the definition. Another workspace's rule is 404.`,
    auth: "session",
    body: "AchievementRuleRequest",
    requestExample: {
      ...ACHIEVEMENT_RULE_REQUEST_EXAMPLE,
      title: "Design doc merged",
    },
    success: {
      status: 201,
      schema: "AchievementRuleChangeResponse",
      description: "The new version, and its receipt.",
      example: {
        rule: {
          ...ACHIEVEMENT_RULE_EXAMPLE,
          id: "9f5c6a7b-8d9e-4f0a-8b1c-3d4e5f6a7b82",
          version: 2,
          title: "Design doc merged",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievement-rules/{family_id}/disable",
    operationId: "disableAchievementRule",
    tag: "Achievements",
    summary: "Stop using an achievement rule",
    description: `${ACHIEVEMENT_MANAGERS} Disables the rule's latest version: it counts nothing from now on, and its type is free for another rule. Disabling one already disabled changes nothing and answers a null \`receipt_id\`; otherwise writes a \`disable_achievement_rule\` receipt. Another workspace's rule is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "AchievementRuleChangeResponse",
      description: "The latest version, disabled.",
      example: {
        rule: {
          ...ACHIEVEMENT_RULE_EXAMPLE,
          disabled_at: "2026-11-02T02:00:00.000Z",
          disabled_by: EXAMPLE_USER_ID,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/achievement-rules/{family_id}/enable",
    operationId: "enableAchievementRule",
    tag: "Achievements",
    summary: "Use a disabled achievement rule again",
    description: `${ACHIEVEMENT_MANAGERS} Enables the rule's latest version. If another rule in use counts its type now, 409 REVISION_CONFLICT with \`details.reason_code: type_in_use\`; at 30 rules in use, \`limit_reached\`; a category or type archived since is 400 (\`unknown_category\`, \`unknown_type\`). Enabling one already in use changes nothing and answers a null \`receipt_id\`; otherwise writes an \`enable_achievement_rule\` receipt. Another workspace's rule is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "AchievementRuleChangeResponse",
      description: "The latest version, in use.",
      example: {
        rule: ACHIEVEMENT_RULE_EXAMPLE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT", "DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/workspaces/{id}/achievement-judge",
    operationId: "getAchievementJudge",
    tag: "Achievements",
    summary: "Read how the workspace's achievement judge runs",
    description:
      "`workspace.settings.achievement_judge` of the caller's workspace, every field filled with its default when never set, and `connections`, the enabled `openai_decisions` connections of the installation whose credential resolves: the ids `connection_id` may name. `connection_id` null leaves `luna` rules unjudged; `always` rules count regardless. Another workspace is 404. Every member reads it.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: "AchievementJudgeResponse",
      description: "The settings, and the connections they may name.",
      example: {
        achievement_judge: {
          ...ACHIEVEMENT_JUDGE_EXAMPLE,
          connection_id: "luna-main",
        },
        connections: ["luna-main"],
      },
    },
    errors: [401, 404, 503],
  },
  {
    method: "put",
    path: "/v1/workspaces/{id}/achievement-judge",
    operationId: "putAchievementJudge",
    tag: "Achievements",
    summary: "Change how the workspace's achievement judge runs",
    description: `${ACHIEVEMENT_MANAGERS} Replaces the settings; a field left out takes its default. \`threshold\` is between 0 and 1, \`every_n_turns\` null or 5 to 100, \`transcript\` \`none\` or \`recent\`. \`connection_id\` names one of the read's \`connections\`, else 400 \`unknown_connection\`; one named before it was disabled is kept as it is. Writes a \`set_achievement_judge\` receipt with the settings saved. Another workspace is 404.`,
    auth: "session",
    body: "AchievementJudgeRequest",
    requestExample: { ...ACHIEVEMENT_JUDGE_EXAMPLE, every_n_turns: 10 },
    success: {
      status: 200,
      schema: "AchievementJudgeChangeResponse",
      description: "The settings saved, and the receipt.",
      example: {
        achievement_judge: { ...ACHIEVEMENT_JUDGE_EXAMPLE, every_n_turns: 10 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["DECISION_MODEL_REQUIRED"] },
    idempotent: false,
  },

  {
    method: "get",
    path: "/v1/installation/settings/export",
    operationId: "exportInstallationSettings",
    tag: "Installation settings",
    summary: "The settings as one file, without a secret value",
    description:
      "A workspace admin (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. A version 2 document of the settings another installation can take: model connections, repositories, the workspace's MCP servers and API connections, its allowed and blocked addresses, and under `settings` each setting of one value that differs from its default. Disabled and removed entries are left out, so this is the active settings to copy, not a backup, and so is what the caller may not see. A model connection's, a repository's or an API connection's secret value comes back as its `last4`, never the value; an MCP server's sign-ins, OAuth client and tool list are not in it, nor is anything that belongs to one agent. `digest` is the SHA-256 of the document's canonical JSON, `last4` included. Changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: "ExportSettingsResponse",
      description: "The document and its digest.",
      example: {
        document: SETTINGS_DOCUMENT_EXAMPLE,
        digest: `sha256:${"0".repeat(64)}`,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/installation/settings/todo",
    operationId: "listInstallationSettingsTodo",
    tag: "Installation settings",
    summary: "Entries that wait for a person before they are usable",
    description:
      "A workspace admin (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. Worked out from what is here now, however it came to be: a model connection or an API connection without its `key`, a repository without its `token`, and an imported MCP server nobody connected here yet (`sign_in`, or `check` for one that takes no sign-in). `address` is null when it cannot be read as one, and never holds a URL's user name, password or query.",
    auth: "session",
    success: {
      status: 200,
      schema: "SettingsTodo",
      description: "Each entry and what it needs.",
      example: {
        items: [
          {
            kind: "mcp_server",
            id: "linear",
            address: "https://mcp.linear.app/mcp",
            need: "sign_in",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/installation/settings/import",
    operationId: "importInstallationSettings",
    tag: "Installation settings",
    summary: "Add the entries of a settings document the installation lacks",
    description:
      "A workspace admin (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. Adds each entry whose id no row holds, in one transaction, and writes an `import_connection` or `import_repository` receipt for each. An id held with the same content is `unchanged` (`inactive` when that row is disabled or removed: it stays so), and nothing is overwritten: an id held with other content, a GitHub App repository another id already holds, or a new stored entry whose id already has a value is 409 REVISION_CONFLICT (`details.reason_code: settings_conflict`, `details.entries`) and nothing changes. A credential is `stored: true` only: an entry naming `value_env` or `secret_id` is 400 `invalid_document`, its message naming the field. A `stored: true` entry always means its own row's value and runs once the value is set (`needs_value`). A wrong outline (`version`, the top-level keys) is 400 with `details.issues`; an entry the settings rules refuse is 400 `invalid_document`. The installation catalog MCP is retired: a non-empty `mcp_servers` is 400 `invalid_document` naming its servers and no value; an empty or missing one is accepted. A connection's `model_billing` sets some of its `models` to `per_token` or `none` as the console does one: a model it does not list, `none` on an endpoint whose name is not on the internal network, or `per_token` for a model the price data do not price is 400 `invalid_document`. A connection's `model_rates` gives some of its `models` the operator's own rates, as the console's `rates` do. Such a model is `per_token` unless `model_billing` sets it to `none`, which an export then names beside its rates. An added connection that charges nothing for a model the price data price answers `warning: paid_model_zeroed` with `zeroed_models` by connection, and its receipt names them. An added repository is kept, and granted, as `private` or `public` by what its git host's name resolves to now, as a new connection's endpoint is: a git host at an address a repository may never be fetched from (loopback, metadata, the installation's own) is 400 `address_not_allowed`, a name that does not resolve is 503 `endpoint_unreachable`, and while the installation's own addresses cannot be told it is 503 `installation_hosts_unavailable` or `installation_hosts_pending`; nothing changes. `dry_run=true` answers the same without writing. A version 2 document moves the other settings too, each entry under the permission its own screen needs. Something held here otherwise is never replaced: a setting of one value is added only while it is still the default here. An added MCP server is `unchecked`: nothing uses it until an admin connects it here. An allowed address is judged as one added by hand, and a private one is left out. Without `skip_conflicts` one entry that cannot be added refuses the whole import with the same 409. With `skip_conflicts=true`, `dry_run=true` answers `plan`: what it would `add`, `keep` and `leave` out, and why; applying then needs that plan's `digest` (400 `digest_required`), leaves those entries out and writes the rest, all or nothing. When the settings here changed since, nothing is written: 409 `settings_changed` with the new `details.plan`. A document of a later version is 400 `invalid_document` with `details.problem: newer_version`. A body over 1 MiB is 413.",
    auth: "session",
    query: "ImportSettingsQuery",
    body: "SettingsDocument",
    requestExample: SETTINGS_DOCUMENT_EXAMPLE,
    success: {
      status: 200,
      schema: "ImportSettingsResponse",
      description: "What was added, and what was there already.",
      example: {
        outcome: "applied",
        added: ["connection:anthropic-console", "repository:docs-site"],
        unchanged: ["connection:anthropic-main"],
        inactive: [],
        needs_value: ["connection:anthropic-console"],
        receipt_ids: [
          "019a0000-0000-7000-8000-0000000000f1",
          "019a0000-0000-7000-8000-0000000000f2",
        ],
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/installation/settings/connections",
    operationId: "listSettingsConnections",
    tag: "Installation settings",
    summary: "The provider connections, from the file and the console",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_LIST} \`refusals\` is what the provider refuses now, and since when: its key (\`model\` null, a 401) or one model to it (a 403). What agents do unasked (summaries, interjections, look-arounds, routines, achievement judgments) does not call it until its key is replaced, a call a person asked for is answered, or an admin has it tried again.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ListSettingsConnectionsResponse",
      description:
        "Every connection of a kind this build accepts, by id. A stored row of a removed kind is left out.",
      example: {
        items: [SETTINGS_CONNECTION_EXAMPLE],
        credential_hosts: null,
        endpoint_defaults: { anthropic: "https://api.anthropic.com" },
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections",
    operationId: "createSettingsConnection",
    tag: "Installation settings",
    summary: "Make a provider connection with a key typed in",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_CREATE} An empty \`endpoint\` is stored as the kind's default from \`endpoint_defaults\`; a kind with none answers \`400\` \`invalid_entry\`. Writes a \`create_connection\` receipt.`,
    auth: "session",
    body: "CreateSettingsConnectionRequest",
    requestExample: {
      id: "anthropic-console",
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth_kind: "api_key",
      value: "example-key",
    },
    success: {
      status: 201,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/installation/settings/model-prices",
    operationId: "listSettingsModelPrices",
    tag: "Installation settings",
    summary: "The price tables this release charges by",
    description: `${SETTINGS_MANAGERS} Every name the platform's Claude, OpenAI, length-tier and route price tables price, in USD per million tokens, with the rates and multiples past the standard ones. The rates an operator set on an enabled connection lead the list, naming the connection.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ListSettingsModelPricesResponse",
      description: "The names and their rates.",
      example: {
        items: [
          {
            model: "claude-sonnet-5-6",
            input: 2,
            output: 10,
            cache_read: 0.1,
            cache_write: 2.5,
            cache_write_long: 4,
            operator_connection: null,
            long_context: [],
            speeds: {},
            us_multiplier: 1.1,
            max_prompt_tokens: null,
          },
        ],
        web_search_usd: 0.01,
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/installation/settings/connections/{id}/impact",
    operationId: "getSettingsConnectionImpact",
    tag: "Installation settings",
    summary: "What disabling a connection would leave without a model",
    description: `${SETTINGS_MANAGERS} Counts, read when the confirmation opens: the active agents whose active settings run on this connection, the sessions not yet failed or stopped that run on it, and whether a workspace's achievement judge setting names the connection. Counts only, no names. Changes nothing; disabling is never blocked by it. \`404\` for an id the console does not hold.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SettingsConnectionImpactResponse",
      description: "The counts for the connection.",
      example: {
        id: "anthropic-console",
        agent_count: 3,
        session_count: 1,
        judge_used: false,
      },
    },
    errors: [401, 403, 404, 503],
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/credential",
    operationId: "setSettingsConnectionCredential",
    tag: "Installation settings",
    summary: "Replace a connection's stored key",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_CREDENTIAL} A stored connection of a kind this release no longer runs is 409 \`kind_unsupported\`.`,
    auth: "session",
    body: "SetSettingsCredentialRequest",
    requestExample: { value: "example-key" },
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/models",
    operationId: "setSettingsConnectionModels",
    tag: "Installation settings",
    summary: "Set the models agents may name on a connection",
    description: `${SETTINGS_MANAGERS} Replaces the connection's \`models\` (at most 64, none repeated). Changes that field only: the connection's definition stays. A body that names \`model_families\` is 400: a model's series is no longer stored. Settings saved afterwards check their card's model against the new list. A session whose model was taken off the list finishes the turn it is running and starts no other: its messages wait, its stream says which model left which connection, and they run, oldest first, only once the model is listed again and one more message is sent to the session. A disabled connection is 409 \`disabled\`, a stored one of a kind this release no longer runs 409 \`kind_unsupported\`. When the connection charges nothing for a listed model the price data price (its definition's \`billing: none\`, or the model's own setting), the answer says \`warning: paid_model_zeroed\` with \`zeroed_models\`, and so does the receipt. Writes a \`set_connection_models\` receipt.`,
    auth: "session",
    body: "SetConnectionModelsRequest",
    requestExample: {
      models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
    },
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-main"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/model-billing",
    operationId: "setSettingsConnectionModelBilling",
    tag: "Installation settings",
    summary: "Set how one model of a connection is charged",
    description: `${SETTINGS_MANAGERS} Sets one of the connection's \`models\` to \`per_token\` or \`none\`, beside its definition as the models are: the list answers it in \`model_billing\` with \`basis: admin\`, who and when. A value the definition already says (its \`billing\`, else \`per_token\`) drops the model's own setting, and the price data decide again. \`none\` is 400 \`invalid_entry\` on a connection that is not on the internal network; \`per_token\` is 400 \`invalid_entry\` for a model the price tables and the LiteLLM snapshot do not price, whose calls could not be charged, unless \`rates\` come with it; a model the connection does not list is 400 \`invalid_entry\`. \`rates\` are the operator's own, in USD per million tokens as decimal strings from \`0\` to \`10000\` with at most 6 decimal places (another value is 400 naming the range): \`input\` and \`output\`, and the cache parts, each left out charged from \`input\`. They come only for a model the price tables do not price (else 400 \`invalid_entry\`), and the list answers them in the model's \`rates\`. With \`none\` nobody is billed: calls take what they would cost at these rates from the agent's monthly budget, and without rates they take nothing (\`priced: false\` in the list); a write without \`rates\` drops the model's rates. A call that asked for the model is priced by them from its next open, recorded \`priced_by: admin\` with \`price_version\` \`admin@<when they were set>\`, even when the answer names a model nothing prices; an answer naming a model the price tables price is charged the dearer of the two. Making a model the price data price cost nothing answers \`warning: paid_model_zeroed\` with \`zeroed_models\`. A call reads the setting from its next open; a session keeps what it shows as unbilled, and its pause after many tokens, from when it was accepted. A disabled connection is 409 \`disabled\`, a stored one of a kind this release no longer runs 409 \`kind_unsupported\`. Writes a \`set_connection_model_billing\` receipt with the model, \`billing\` and the \`previous\` charge, also when the setting is dropped.`,
    auth: "session",
    body: "SetConnectionModelBillingRequest",
    requestExample: { model: "claude-sonnet-5-6", billing: "none" },
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description:
        "The entry's id, the change's receipt, and a warning when a priced model now costs nothing.",
      example: {
        ...SETTINGS_CHANGE_EXAMPLE("lite-internal"),
        warning: "paid_model_zeroed",
        zeroed_models: ["claude-sonnet-5-6"],
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/models/discover",
    operationId: "discoverSettingsConnectionModels",
    tag: "Installation settings",
    summary: "Read the models a connection's provider lists now",
    description: `${SETTINGS_MANAGERS} Asks the provider behind the connection, with the connection's own key, which models it serves: \`GET /v1/models\` on the endpoint (Anthropic page by page with \`anthropic-version\`; LiteLLM as listed). Answers the ids in the provider's order, Anthropic's \`display_name\`, which ones the connection already saves (\`selected\`), and the saved ones the provider no longer lists (\`missing\`). Writes nothing and no receipt: saving stays \`POST /v1/installation/settings/connections/{id}/models\`. The key, the request's headers and the provider's body never come back or reach the log. No env list decides whether the endpoint is called: its registered network does. It must be https unless the connection is registered as private: else 400 \`url_insecure\`; an address the outbound policy refuses, one of the installation's own among them, is 400 \`address_not_allowed\`; for a connection that is not on the internal network, 503 \`installation_hosts_pending\` while the installation's own addresses cannot be told, as a public address may be one of them. The provider refusing the key is 400 \`provider_unauthorized\`; any other non-2xx answer below 500, a redirect included, is 400 \`provider_answered\` (\`details.provider_status\`); a provider that sends the key back is 400 \`credential_reflected\`. Unreachable or 5xx is 503 \`provider_unreachable\`, an unreadable list 503 \`provider_failed\`, a credential this replica has not resolved yet 503 \`credential_unresolved\`. A disabled connection is 409 \`disabled\`, one without its value 409 \`needs_value\`, an \`openai_decisions\` one or a stored one of a kind this release no longer runs 409 \`kind_unsupported\`, before any provider call; an id the console does not hold is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: "DiscoverConnectionModelsResponse",
      description: "The provider's models, marked against the saved list.",
      example: {
        models: [
          {
            id: "claude-sonnet-5-6",
            display_name: "Claude Sonnet 5.6",
            selected: true,
          },
          {
            id: "claude-haiku-5-5",
            display_name: "Claude Haiku 5.5",
            selected: false,
          },
        ],
        missing: ["claude-sonnet-5-5"],
        skipped: 0,
        truncated: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },

  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/disable",
    operationId: "disableSettingsConnection",
    tag: "Installation settings",
    summary: "Disable a provider connection",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_DISABLE_CONNECTION} A connection of a kind this release no longer runs is still disabled, and is not enabled again. Writes a \`disable_connection\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/enable",
    operationId: "enableSettingsConnection",
    tag: "Installation settings",
    summary: "Enable a disabled provider connection again",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_ENABLE_CONNECTION} A stored connection of a kind this release no longer runs is 409 \`kind_unsupported\`: it may only be disabled.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/retry",
    operationId: "retrySettingsConnection",
    tag: "Installation settings",
    summary: "Let agents call a connection its provider refused again",
    description: `${SETTINGS_MANAGERS} Clears the connection's \`refusals\`, so what agents do unasked goes out on it again. Calls no provider: the next call it refuses stops them again. Writes a \`retry_connection\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "post",
    path: "/v1/installation/settings/repositories/{id}/credential",
    operationId: "setSettingsRepositoryCredential",
    tag: "Installation settings",
    summary: "Replace a repository's stored credential",
    description: `Admins (\`workspace.manage\`), signed in; an API key is 403 whatever its scopes. ${SETTINGS_CREDENTIAL} For a repository naming its own GitHub App the value is the App's private key: anything but an RSA private key PEM is 400 \`invalid_private_key\`, and the repository's id, App and installation stay as they are. A repository using the App registered in the console is 404. The value is in no response, log or error.`,
    auth: "session",
    body: "SetSettingsCredentialRequest",
    requestExample: { value: "example-token" },
    success: {
      status: 200,
      schema: "SettingsChangeResponse",
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("platform-app"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  {
    method: "get",
    path: "/v1/limits",
    operationId: "getInstallationLimits",
    tag: "Limits & receipts",
    summary: "Installation limits and installation-wide usage",
    description:
      "Reads the limits this installation runs under (execution slots, storage, turn length, per-session cost and token limits, provider retries) and the usage against the installation-wide ones, summed over every owner. Use it to explain `STORAGE_LIMIT_EXCEEDED` or sessions waiting in `queued` for a slot. `usage.outputs` is the bytes of session outputs kept in the object store, shown beside storage and never enforced. `usage.mentions_waiting` counts the Slack mentions and DMs still waiting for a conversation runtime two minutes after they came in, each thread told its answer runs late, with when the oldest came in (null with none); they wait on, up to 30 minutes with no runtime there. A server older than it leaves it out.\n\n`usage.sessions` counts every owner's sessions not cleaned up, by the status their lists show. `queued`, `running` and `needs_input` are counted to the end. `idle`, `failed`, `stopped` and `total` are exact at this read while each is at most 1,000; past that each is the count the scheduler took in its last minute, and null, meaning more than 1,000, while that count is still at most 1,000 or not taken. A server older than it leaves it out.\n\n`execution_slot_limit` is the count the scheduler last ran under, and `execution_seats_basis` where it came from: `configured` (the operator's `EXECUTION_SLOT_LIMIT`), `default` (10, before any scheduler pass or when the count cannot be read) or `computed` (the server's size). A server older than the basis leaves it out.\n\nWithout `scope`, or with `scope=installation`, only the workspace's admins read it: any other member gets 403.\n\n`scope=me` gives any signed-in member the per-session limits alone (`max_turn_seconds`, `session_cost_limit_usd`, `session_token_limit`), with no `usage`. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "LimitsQuery",
    success: {
      status: 200,
      schema: "LimitsResponse",
      description: "The limits and usage as of `refreshed_at`.",
      example: {
        scope: "installation",
        refreshed_at: "2026-10-11T08:15:43Z",
        limits: {
          execution_slot_limit: 4,
          execution_seats_basis: "configured",
          storage_limit_bytes: 1073741824,
          max_turn_seconds: 3600,
          session_cost_limit_usd: "20",
          session_token_limit: null,
          provider_max_retries: 2,
        },
        usage: {
          execution_slots_used: 1,
          sessions_in_line: 2,
          sessions_waiting_after_slot_return: 1,
          queued_input_count: 3,
          mentions_waiting: {
            count: 1,
            oldest_received_at: "2026-10-11T08:11:02Z",
          },
          storage: {
            used_bytes: 524288,
            accounted_content: ["input_messages"],
            updated_at: "2026-10-11T08:14:00Z",
          },
          outputs: {
            used_bytes: 3145728,
            updated_at: "2026-10-11T08:12:30Z",
            complete: true,
          },
          archived_events: {
            used_bytes: 18712,
            updated_at: "2026-10-05T05:00:12Z",
          },
          sessions: {
            queued: 2,
            running: 1,
            needs_input: 4,
            idle: 14,
            failed: 3,
            stopped: 1412,
            total: 1436,
          },
        },
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/execution-queue",
    operationId: "getExecutionQueueFlow",
    tag: "Limits & receipts",
    summary: "How the execution queue moved over the last hour",
    description: `Only the workspace's admins, signed in, read it, as \`GET /v1/limits\`: any other member gets 403. Every owner's turns count; the window is the ${EXECUTION_QUEUE_WINDOW_SEC} seconds before \`refreshed_at\`.\n\n\`ended_turns\` counts the turns that ended in the window after a worker took them; an input cancelled before any worker took it is not counted.\n\n\`claim_wait_p95_ms\` is the 95th percentile, over the turns a worker took in the window, of the time from when each turn joined the line to when a worker took it. A turn carried on from another (after a park or a stop) joins at the place of the input it runs ahead of. A turn still waiting is in neither figure: \`GET /v1/limits\` gives how many wait (\`usage.queued_input_count\`, \`usage.sessions_in_line\`).\n\nEach figure is null, not 0, when no turn is behind it.\n\n\`history\` is what the scheduler sampled once a minute, on the database's clock, over the last day: entry i of each series is the minute starting \`i * minute_sec\` seconds after \`from\`, the last entry the current minute. \`sessions_in_line\` counts as \`GET /v1/limits\` does, \`execution_slots_used\` is the slots held, and \`execution_slot_limit\` the limit that pass ran under. A minute no scheduling pass finished is null in every series and is never filled in. A server older than it leaves \`history\` out.\n\n\`agents\` lists every agent with a session running, waiting for an answer or idle, or with something waiting in a line now: the longest wait first, then the most sessions running or waiting for an answer. Its \`sessions\` counts every session, whoever may read it; a server older than it leaves \`sessions\` out and lists only the agents that wait.\n\n\`seat_sessions\` names the sessions holding a slot now, the slot held longest first, and only those the caller may read. It never says that others were left out. A server older than it leaves it out.`,
    auth: "session",
    success: {
      status: 200,
      schema: "ExecutionQueueFlow",
      description: "The queue's figures as of `refreshed_at`.",
      example: {
        window_sec: EXECUTION_QUEUE_WINDOW_SEC,
        refreshed_at: "2026-10-11T08:15:43.000Z",
        ended_turns: 42,
        claim_wait_p95_ms: 8150,
        agents: [
          {
            agent: {
              id: "0197e6a0-0000-7000-8000-0000000000a1",
              slug: "reviewer",
              name: "Reviewer",
            },
            sessions: { running: 1, needs_input: 4, idle: 14 },
            seat_line: { waiting: 2, oldest_wait_sec: 95 },
            model_line: null,
          },
        ],
        seat_sessions: [
          {
            session_id: "0197e6a0-0000-7000-8000-000000000001",
            title: "Summarize the week's pull requests",
            agent: {
              id: "0197e6a0-0000-7000-8000-0000000000a1",
              name: "Reviewer",
            },
            created_by: null,
            status: "running",
            held_since: "2026-10-11T08:03:10.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    method: "get",
    path: "/v1/usage/summary",
    operationId: "getUsageSummary",
    tag: "Limits & receipts",
    summary: "Cost, tokens and run time of the sessions created in a period",
    description:
      "Adds up the sessions created in `[since, until)`: how many, their estimated provider cost, their tokens, and how long their turns ran. `since` and `until` take a date (`2026-10-01`, that day's 00:00 UTC) or a timestamp with an offset, which is moved to UTC; without `until` the period ends when the figures are read, so `since` must then be in the past.\n\n- `scope=me`: the sessions the caller started. Sessions shared with the caller are not added.\n- `scope=installation`: every session of every owner. Only the workspace's admins read it: any other member gets 403.\n- `scope=agent` with `agent_id`: the sessions started from any settings of that agent, whoever started them. The workspace's admins, the agent's admins and the current members of its managing team read it; anyone else gets 403, and an agent of another workspace, or none, is 404 for everyone. Of an agent that changed its managing team, a caller who is no workspace admin reads the time of the teams they are in: what was spent and ran while such a team managed the agent, and the sessions made in it. A session that went on after the change is split: what it spent since goes to the present team alone. `agent_id` is required with it and refused with any other scope, and `group_by` is refused with it.\n\n`cost_usd` is the sum of `cost.amount_usd` from `GET /v1/sessions/{id}/usage` over the same sessions: an estimate, not a bill, of the calls whose price is known. `unknown_price` counts the sessions' calls no price is known for (a model neither the price tables nor the LiteLLM snapshot names, or a call outside the entry of one a table names) and their tokens: those calls have no amount and are not in `cost_usd`. `cost_complete: false` means one of them has a turn still open or one that ended without reporting its cost, so the true total is unknown. `run_seconds` is wall-clock turn time, waiting for an answer included; an open turn counts up to `refreshed_at`. Sessions from before tokens were metered count 0 tokens.\n\n`session_by_requester` splits the same `cost_usd` by who started each session, read in the same statement: `person_usd` the sessions a person started, by hand or with an API key, and `agent_usd` those neither did (a routine's run, an allowed Slack bot's request, the agent on its own). The two add up to `cost_usd`. A server from before the split leaves it out.\n\n`group_by=agent` or `group_by=user` adds `groups`: the same sessions, each once, under its agent or the user holding it, largest cost first, read in the same statement as the totals. The groups' `session_count`, `cost_usd` and `run_seconds` add up to the totals (`run_seconds` is the floor of the running total minus the floor of the one before it, so two groups of 1.5 seconds read 1 and 2), and `cost_complete` is false when any group's is. `id` is the agent id or user id; it is null for sessions without an agent, or started by a key no person created. `name` is the agent's name or the user's display name (never an email); under `scope=me` a user other than the caller is null. Without `group_by` there is no `groups`. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageSummaryQuery",
    success: {
      status: 200,
      schema: "UsageSummaryResponse",
      description: "The figures as of `refreshed_at`.",
      example: {
        scope: "me",
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-11T08:15:43.000Z",
        },
        refreshed_at: "2026-10-11T08:15:43.000Z",
        session_count: 12,
        cost_usd: "3.218400",
        cost_complete: false,
        token_count: 1824500,
        unknown_price: { call_count: 3, token_count: 41200 },
        run_seconds: 5410,
        basis: {
          sessions: "created_in_period",
          cost: "provider_usage_estimate",
          run_time: "turn_wall_clock",
        },
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/usage/outcomes",
    operationId: "getUsageOutcomes",
    tag: "Limits & receipts",
    summary:
      "What the sessions created in a period cost and the pull requests they made",
    description:
      "The sessions `GET /v1/usage/summary` would count for the same `scope`, `since`, `until` and `agent_id`, read by the same callers (403 and 404 alike), with the pull requests they opened (`GET /v1/sessions/{id}/outcomes`). Outcomes are counted per session before the sessions are summed, so a session's cost adds once however many pull requests it opened, and a session without one still adds its cost: `cost_usd` is the summary's. `session_count`, `sessions_with_pr` and `sessions_with_merged_pr` do not count preview sessions, whose cost `cost_usd` still holds, so `session_count` can be smaller than the summary's.\n\n`pr_count`, `merged_pr_count` and `closed_pr_count` count the pull requests by their state as last read; `sessions_with_pr` and `sessions_with_merged_pr` count sessions. `conversation_cost_usd` is the calls of the conversation turns (a Slack mention or DM) that opened these sessions, each turn once however many sessions it opened, apart from `cost_usd`; `conversation_cost_complete` is false while one of those calls is not settled. A session no turn opened (one started from the web or the API, or opened before turns recorded the sessions they opened) adds none. A turn's calls count in the period of the session it opened, whenever they were made. `cost_per_merged_pr_usd` is every session's cost plus `conversation_cost_usd`, over `merged_pr_count` (null with none merged), since the sessions without one were spent to get them too; `cost_of_merged_sessions_usd` is only the sessions with a merged pull request. `merged_pr_file_changes` counts the files of the merged pull requests by what each merge did to them, read once when the refresher first saw the merge: `added` (GitHub's `added` and `copied`), `modified` (`modified`, `renamed` and `changed`) and `removed`; an `unchanged` file counts in none. `recorded_pr_count` is how many of `merged_pr_count` have them; one merged before they were recorded, or whose files GitHub could not list whole (over 3,000 files, or a failed read), has none. It is absent from a server older than the field. The period cuts on when each session was created, so a pull request merged after the period still counts in it, and reading the same period later can show more merged. An `unmetered` session costs 0; read `token_count` alongside.\n\n`group_by=agent` adds `groups`, the same figures per agent, largest cost first; `id` and `name` are null for sessions without an agent. It is refused with `scope=agent`. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageOutcomesQuery",
    success: {
      status: 200,
      schema: "UsageOutcomesResponse",
      description: "The figures as of `refreshed_at`.",
      example: {
        scope: "agent",
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-31T00:00:00.000Z",
        },
        refreshed_at: "2026-10-31T00:00:02.000Z",
        session_count: 9,
        cost_usd: "4.120000",
        cost_complete: true,
        token_count: 2104300,
        sessions_with_pr: 3,
        sessions_with_merged_pr: 2,
        pr_count: 4,
        merged_pr_count: 2,
        closed_pr_count: 1,
        merged_pr_file_changes: {
          added: 3,
          modified: 11,
          removed: 2,
          recorded_pr_count: 2,
        },
        cost_of_merged_sessions_usd: "1.380000",
        cost_per_merged_pr_usd: "2.110000",
        conversation_cost_usd: "0.100000",
        conversation_cost_complete: true,
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/usage/achievements",
    operationId: "getUsageAchievements",
    tag: "Limits & receipts",
    summary:
      "What the sessions created in a period cost and the achievements they earned",
    description:
      "The sessions `GET /v1/usage/summary` would count for the same `scope`, `since`, `until` and `agent_id`, read by the same callers (403 and 404 alike), with the achievements the workspace's achievement rules counted for them (`GET /v1/sessions/{id}/achievements`). With `scope=installation` or `me`, `agent_id` narrows the sessions to that agent's. `cost_usd` is the summary's; each session's cost adds once however many achievements it has. `session_count` and `sessions_with_achievement_count` do not count preview sessions, whose cost `cost_usd` still holds, so `session_count` can be smaller than the summary's.\n\n`achievement_count` counts the achievements in force whose review state is `auto` or `confirmed`; `needs_review_count` and `rejected_count` count the others. `cost_per_achievement_usd` is every session's cost, those without an achievement included, over `achievement_count` (null with none). `judge_cost_usd`, `judge_calls` and `judgment_count` are the judge's spend on the same sessions, apart from the sessions' cost; `judgment_count` counts the judgments that called the judge. `judge_estimated_call_count` counts those of `judge_calls` whose usage never came back, counted from an estimate (the request's bytes over four as input tokens, no output tokens); it is absent from a server older than the field.\n\n`type_id` and `category_id` narrow the achievements, never the sessions, their cost or the judge's cost. `by_category`, `by_type` and `by_rule` list the rows with an achievement counted or waiting for review, a category or type under its current name and a rule family once, under its latest version's category, title and `version` and with every version's achievements; `by_agent` lists every agent with a session in the period; `recent` the latest 20 achievements in force, rejected ones included. Every `recent` row carries its rule, type (`type_key`, `type_name`), evidence kind, judge, review state, agent (`agent_id`, `agent_name`, null for a session made without one), its session's cost (`session_cost_usd`) and its session's achievements in force under the same filters (`session_achievement_count`). An achievement of a session the caller may not read has no row, and the 20 are filled without it; the counts and costs include that session whoever asks. `hidden` is always false. A pull request row's `file_changes` counts the files its merge `added`, `modified` and `removed`, as `GET /v1/sessions/{id}/outcomes` gives them; it is null for any other row and for a pull request not merged or not recorded, and absent from a server older than the field. The period cuts on when each session was created. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageAchievementsQuery",
    success: {
      status: 200,
      schema: "UsageAchievementsResponse",
      description: "The figures as of `refreshed_at`.",
      example: {
        scope: "installation",
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-31T00:00:00.000Z",
        },
        refreshed_at: "2026-10-31T00:00:02.000Z",
        session_count: 9,
        sessions_with_achievement_count: 2,
        cost_usd: "4.120000",
        cost_complete: true,
        achievement_count: 2,
        needs_review_count: 0,
        rejected_count: 0,
        judgment_count: 1,
        judge_calls: 2,
        judge_cost_usd: "0.000310",
        judge_estimated_call_count: 1,
        cost_per_achievement_usd: "2.060000",
        by_category: [
          {
            id: "8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
            name: "Development",
            achievement_count: 2,
            needs_review_count: 0,
          },
        ],
        by_type: [
          {
            id: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d",
            key: "pull_request",
            name: "GitHub PR",
            achievement_count: 2,
            needs_review_count: 0,
          },
        ],
        by_rule: [
          {
            id: "2f3e4d5c-6b7a-4980-8b1c-2d3e4f5a6b7c",
            family_id: "2f3e4d5c-6b7a-4980-8b1c-2d3e4f5a6b7c",
            version: 1,
            title: "Merged pull request",
            category_id: "8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
            category_name: "Development",
            type_id: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d",
            type_key: "pull_request",
            achievement_count: 2,
            needs_review_count: 0,
          },
        ],
        by_agent: [
          {
            id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
            name: "backend-fixer",
            session_count: 9,
            cost_usd: "4.120000",
            achievement_count: 2,
            cost_per_achievement_usd: "2.060000",
          },
        ],
        recent: [
          {
            id: "0b1c2d3e-4f5a-4b6c-8d7e-8f9a0b1c2d3e",
            created_at: "2026-10-30T11:03:00.000Z",
            session_id: "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d",
            session_title: "Orders are charged twice when payment fails",
            rule_id: "2f3e4d5c-6b7a-4980-8b1c-2d3e4f5a6b7c",
            rule_title: "Merged pull request",
            title: "acme/shop#412",
            link: "https://github.com/acme/shop/pull/412",
            evidence_kind: "github_pull_request",
            judge: "luna",
            review_state: "auto",
            type_key: "pull_request",
            type_name: "GitHub PR",
            agent_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
            agent_name: "backend-fixer",
            session_cost_usd: "0.840000",
            session_achievement_count: 1,
            file_changes: { added: 1, modified: 2, removed: 0 },
            hidden: false,
          },
        ],
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/usage/series",
    operationId: "getUsageSeries",
    tag: "Limits & receipts",
    summary:
      "The usage summary of a period, one bucket per UTC hour, day or week",
    description:
      "Splits `GET /v1/usage/summary` by the UTC hour, day or week each session was created in: one bucket per span the period `[since, until)` touches, oldest first, empty ones included. `scope`, `since`, `until` and who may read which scope are exactly the summary's; the period spans at most 366 days.\n\n`bucket` is `day` when left out, or `hour`, `week` or `auto`. `hour` takes a period of at most 31 days. Weeks are seven UTC days counted back from the period's last day, so the last week ends at `until` and the first may be shorter (90 days read as 13 weeks, the first of 6 days). `auto` reads hours for a period of up to a day, days up to 31 days and weeks past that. The response's `bucket` is the unit read. Each bucket's `since` and `until` are its span cut to the period, `date` is its first UTC day and `days` the UTC days it touches.\n\nThe buckets of one response add up to the summary of the same period: `session_count`, `cost_usd` and `token_count` sum, and `cost_complete` is false on a bucket whose sessions include one the summary would mark incomplete. `run_seconds` is the floor of the running total of turn time minus the floor of the one before it, so two days of 0.6 seconds read 0 and 1, as the summary reads 1, and weeks add up to the same seconds as days. A long session's cost and time count in the bucket it started in.\n\n`conversation_cost_usd` is the conversation calls (a Slack mention or DM an agent answers, not a session) created in the bucket, apart from `cost_usd`: the bucket's whole spend is the two together. It counts a call as it settled, as `GET /v1/usage/breakdown?by=agent` `conversation` does, under the same `scope` (`me`: the calls asked for by the caller). `conversation_cost_complete` is false on a bucket with a call reserved, in flight, timed out or resolved without a report. A report that came after its call was resolved is added as its adjustment, in the bucket the call was made in.\n\n`by` (`agent`, `model`, `user` or `team`) splits each bucket's whole spend, `cost_usd` plus `conversation_cost_usd`, into the `top` keys (4 when left out, at most 10) and the rest. The keys are picked once, by their spend over the whole period, largest first and then by key with the null key last, so every bucket names the same keys in the same order; the response's `top` lists them with their label, `kind` and period spend. The null key (no agent, no person, no team, or by `model` the spend from before proxy metering) is picked as any other, with `kind` `none`; a deleted agent has `kind` `deleted`, any other key `key`. Each bucket's `top` holds their spend in it, 0 when none, and `rest_cost_usd` the sum of every other key's spend in the bucket, so the two add up to the bucket and neither is below 0. By `model` the spend is read from the per-model record of the calls instead, so where that record differs from the sessions' cost the two do not add up to the bucket. `user` is the person who started a session or asked for a call, `team` the team that managed the agent when it was spent. By `model` a session's spend counts under each model its metered calls used, not the one the session was set to, so a session on two models is split between them; a conversation call counts under the model it called. `top` without `by` is refused.\n\n`unknown_price` is of the whole period, as the summary gives it: the sessions' calls on a model nothing prices, which have no amount and are in no bucket's `cost_usd`. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageSeriesQuery",
    success: {
      status: 200,
      schema: "UsageSeriesResponse",
      description: "The buckets as of `refreshed_at`.",
      example: {
        period: {
          since: "2026-10-09T00:00:00.000Z",
          until: "2026-10-11T08:15:43.000Z",
        },
        refreshed_at: "2026-10-11T08:15:43.000Z",
        bucket: "day",
        unknown_price: { call_count: 3, token_count: 41200 },
        buckets: [
          {
            date: "2026-10-09",
            since: "2026-10-09T00:00:00.000Z",
            until: "2026-10-10T00:00:00.000Z",
            days: 1,
            session_count: 5,
            cost_usd: "1.204100",
            cost_complete: true,
            token_count: 702300,
            run_seconds: 2210,
            conversation_cost_usd: "0.052300",
            conversation_cost_complete: true,
          },
          {
            date: "2026-10-10",
            since: "2026-10-10T00:00:00.000Z",
            until: "2026-10-11T00:00:00.000Z",
            days: 1,
            session_count: 0,
            cost_usd: "0",
            cost_complete: true,
            token_count: 0,
            run_seconds: 0,
            conversation_cost_usd: "0.008100",
            conversation_cost_complete: true,
          },
          {
            date: "2026-10-11",
            since: "2026-10-11T00:00:00.000Z",
            until: "2026-10-11T08:15:43.000Z",
            days: 1,
            session_count: 2,
            cost_usd: "0.381000",
            cost_complete: false,
            token_count: 154200,
            run_seconds: 640,
            conversation_cost_usd: "0.011400",
            conversation_cost_complete: false,
          },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/breakdown",
    operationId: "getUsageBreakdown",
    tag: "Limits & receipts",
    summary: "The usage summary of a period by model or by agent",
    description:
      "Groups the sessions `GET /v1/usage/summary` adds up by the model their metered calls named (`by=model`) or by their agent (`by=agent`), largest cost first, with the input, output, cache read and cache write tokens of those calls. `scope`, `since`, `until` and who may read which scope are exactly the summary's; the period spans at most 366 days.\n\n`token_count` is the four token columns' sum; the 1-hour cache writes are inside `cache_creation_input_tokens`. `totals` is the summary of the same period: its `session_count`, `token_count`, `cost_usd` and `session_by_requester` equal it.\n\n`unknown_price` on each row and on `totals` is `{ call_count, token_count }`: the calls of unknown price (no price could be applied to the call) and their tokens, which `token_count` holds and `cost_usd` does not. A row with no such call carries `{ call_count: 0, token_count: 0 }`. A row with such calls and a known amount of 0 has `cost_usd` null: no amount is known, and 0 would read as free. Summing the rows, a null adds 0. `totals.cost_usd` is never null.\n\n- `by=agent`: each session counts once under its agent (`key` is the agent id, `label` its name), so the rows add up to `totals` in every column. Sessions without an agent are the row whose `key` and `label` are null.\n- `by=model`: a session counts under every model it called, so the rows' `session_count` may add up to more than the totals'. A session's cost its metered calls do not explain, such as an engine's turn totals from before proxy metering, is the row whose `key` and `label` are null, with no tokens.\n- `by=team`: the cost, tokens and run time go to the team that managed the agent when they were spent, and the session itself to the team it was made in, so a team may have cost with a `session_count` of 0. The rows add up to `totals`. A session's own cost (`GET /v1/sessions/{id}/usage`) is its whole cost, so it may differ from what a team's row holds of it.\n\nWith `by=agent` each row and `totals` carry `conversation`: the agent's conversation calls (a Slack mention or DM it answers, not a session) created in the period, apart from the sessions' figures, which they leave unchanged. `scope=installation` counts every call, `scope=me` the calls asked for by the caller. An agent with calls and no session is a row with `session_count` 0, and the rows go largest session plus conversation cost first. A call counts as it settled: `cost_usd` is the settled calls' cost, split in `by_class` into `judgment_usd` (M1's judgment of whether to step in), `turn_usd` (an M2 conversation turn's calls), `summary_usd` (a channel summary's) and `other_usd` (a call from before the class was recorded), which add up to it. A call reserved, in flight (its end unknown included), timed out or resolved without a report adds 0 and makes `cost_complete` false, as an open or unreported turn does to a session; a report that came after its call was resolved is added as its adjustment: the call adds what that report cost (on a budget account, what the resolve charged and the adjustment add up to) and is complete. A released call never ran and adds nothing. `call_count` counts every call but the released ones. `by=model` has no `conversation`.\n\n`by_requester` splits the same `cost_usd` by who started each call's chain (its budget root): `person_usd` a person (root `user`) or a key a person made (`key`), `agent_usd` nobody (`none`, the agent on its own or for its team) or an allowed Slack bot (`slack_bot`). The two add up to `cost_usd`, so a row's or the totals' spend is three parts that add up: `person_usd`, `agent_usd` and the sessions' `cost_usd`. Each part's calls are listed by `GET /v1/agents/{id}/conversation-turns` with `initiator=person` or `initiator=agent`, except M1's judgments (`judgment_usd`), which are no turn: those are in `GET /v1/agents/{id}/slack/judgments`. The person part is split per person by `GET /v1/usage/people`.\n\nIt changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageBreakdownQuery",
    success: {
      status: 200,
      schema: "UsageBreakdownResponse",
      description: "The groups and their totals; this example is `by=model`.",
      example: {
        rows: [
          {
            key: "claude-opus-5-6",
            label: "claude-opus-5-6",
            session_count: 9,
            input_tokens: 182000,
            output_tokens: 64000,
            cache_read_input_tokens: 1210000,
            cache_creation_input_tokens: 96000,
            token_count: 1552000,
            cost_usd: "2.811000",
          },
          {
            key: null,
            label: null,
            session_count: 1,
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            token_count: 0,
            cost_usd: "0.407400",
          },
        ],
        totals: {
          session_count: 10,
          input_tokens: 182000,
          output_tokens: 64000,
          cache_read_input_tokens: 1210000,
          cache_creation_input_tokens: 96000,
          token_count: 1552000,
          cost_usd: "3.218400",
        },
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/agent-costs",
    operationId: "getUsageAgentCosts",
    tag: "Limits & receipts",
    summary: "What each of a page of agents cost in the last 30 days",
    description:
      "For each agent named in `ids` (comma-separated, at most 100), what it cost since `since`, the start of the last 30 UTC days with today the last of them, as the console's usage screen counts 30 days: its sessions created since then (`GET /v1/usage/breakdown` `by=agent`'s `cost_usd`) and its conversation calls made since then (that row's `conversation.cost_usd`), added up in millionths of a dollar (`cost_micros`, so 1.5 USD is 1500000). A call reserved, in flight or timed out adds 0 until it settles; a released call adds nothing. An agent with no session or call since then has `cost_micros` 0.\n\nWho reads which agent is as for `GET /v1/usage/summary` with `scope=agent`: the workspace's admins every agent, an agent's admins and the current members of its managing team that agent. An agent the caller may not read, an agent of another workspace and an id of no agent are left out of `items` alike, with no error, so a list can ask for its whole page. `items` follow the order of `ids`, each agent once. More than 100 ids, or an id that is not a UUID, is 400.\n\nIt changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageAgentCostsQuery",
    success: {
      status: 200,
      schema: "UsageAgentCostsResponse",
      description: "The agents' costs the caller may read.",
      example: {
        since: "2026-11-18T00:00:00.000Z",
        items: [
          {
            agent_id: "019a0000-0000-7000-8000-0000000000c1",
            cost_micros: 96400000,
          },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/people",
    operationId: "getUsagePeople",
    tag: "Limits & receipts",
    summary: "What each person's conversation calls cost in a period",
    description:
      "Splits the person part of the conversation cost (`by_requester.person_usd` of `GET /v1/usage/breakdown`) per person: the conversation calls created in `[since, until)` whose chain a person started (budget root `user`, or `key` for a key a person made), one row per requester, largest cost first. `user_id` is the requester and `label` their display name; a key no person made is the row whose `user_id` and `label` are null. Calls count as the breakdown counts them: `cost_usd` is the settled calls' cost, a call reserved, in flight, timed out or resolved without a report adds 0 and makes `cost_complete` false, a report that came after its call was resolved is added as its adjustment, and a released call is not one. `totals` adds up the rows. `since` and `until` work as in `GET /v1/usage/summary`; the period spans at most 366 days.\n\nWithout `agent_id` it reads the whole workspace, with it that agent's calls; an agent of another workspace, or none, is 404 for everyone. The workspace's admins alone read either: anyone else, an agent's admins included, gets 403; a member reads their own spend with `scope=me` on the other usage reads. Every place's calls count alike, a DM's and a private channel's too: what is returned is who asked and what it cost, never where or what anyone wrote.\n\nIt changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsagePeopleQuery",
    success: {
      status: 200,
      schema: "UsagePeopleResponse",
      description: "Each person's calls and their totals.",
      example: {
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-08T00:00:00.000Z",
        },
        refreshed_at: "2026-10-08T00:00:00.000Z",
        agent_id: null,
        people: [
          {
            user_id: "8f14e45f-ceea-4e67-a2c4-1d7d9a9b0b11",
            label: "Alice",
            call_count: 12,
            cost_usd: "0.184000",
            cost_complete: true,
          },
          {
            user_id: null,
            label: null,
            call_count: 2,
            cost_usd: "0.006000",
            cost_complete: true,
          },
        ],
        totals: { call_count: 14, cost_usd: "0.190000", cost_complete: true },
      },
    },
    errors: [400, 401, 404, 503],
  },
  {
    method: "get",
    path: "/v1/usage/seat-time",
    operationId: "getUsageSeatTime",
    tag: "Limits & receipts",
    summary: "How long workers held execution seats, by team and isolation",
    description:
      "Adds up the time the workspace's session workers held an execution seat within `[since, until)`, one row per managing team and isolation level, most time first. A seat held for one hour is 3600 `seat_seconds`. A seat taken before `since`, given back after `until` or still held counts only the part inside the period. The time is never turned into money and never counts against a budget.\n\n`team` is the team that managed the session's agent while the seat was held; a seat held across a change of managing team counts for each team with its own part. It is null for sessions of no agent, whose `agent_count` is 0. `isolation_level` is the level the worker ran at, which can be lower than the agent's setting. `agent_count` is how many agents held those seats: an agent whose workers ran at two levels counts once in each row. `team_id` and `agent_id` keep that team's and that agent's seats.\n\nCleaning up a session removes its seat records too, so a period longer than the installation keeps unused sessions reads lower than what was used.\n\n`since` and `until` work as in `GET /v1/usage/summary`, and the period spans at most 366 days. The workspace's admins alone read it: anyone else gets 403, for their own team's agents too. It names no session and changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageSeatTimeQuery",
    success: {
      status: 200,
      schema: "UsageSeatTimeResponse",
      description: "Seat time per team and isolation level.",
      example: {
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-08T00:00:00.000Z",
        },
        refreshed_at: "2026-10-08T00:00:00.000Z",
        rows: [
          {
            team: {
              id: "019a0000-0000-7000-8000-0000000000d1",
              name: "Platform",
            },
            isolation_level: "standard",
            agent_count: 3,
            seat_seconds: 151200,
          },
          {
            team: null,
            isolation_level: "highest",
            agent_count: 0,
            seat_seconds: 5400,
          },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/tools",
    operationId: "getUsageTools",
    tag: "Limits & receipts",
    summary: "Calls, failures and time per tool in a period",
    description:
      "Counts the tool calls whose `tool_use` event was stored in `[since, until)`, per tool name, the most-called first and at most 200 names. `scope`, `since` and `until` work as in `GET /v1/usage/summary`; `agent_id` narrows to the sessions pinned to any settings of that agent. Subagent calls count too.\n\nA call is timed from its `tool_use` to the `tool_result` paired with it in the same session and attempt by `tool_use_id`. A call with no result yet, or with either event's time missing, counts in `calls` but in no `_ms` figure. `failed` counts results with `is_error: true`; a result without `is_error` is a success, and one whose `is_error` is not a boolean is neither. `median_ms` is read from a histogram: the middle call's time, or the mean of the two middle calls' for an even count, each read within 5% or 1 ms, except that a call of about 65 minutes or more reads as about 65 minutes, so a median that takes in such a call reads low. It is never above `max_ms`. Over whole UTC days `max_ms` is the largest time a call has had: if an earlier result later replaces a call's time, it does not come down there. Figures come from a table the reconciler fills on each pass, so a call shows up within one pass of being stored, usually seconds. Findings are chosen among every tool called in the period, past the 200 names `tools` lists too: `most_time` the largest `total_ms`, `fails_often` the highest `failed / calls`, `slowest` the largest `median_ms`; a kind no tool qualifies for is left out. A finding's `figures` are its tool's, as a row of `tools` gives them, so a finding naming a tool `tools` leaves out still shows its figures. `description` is the line an MCP server gave its tool when a session in the same scope started, the newest such session's, redacted, on one line and at most 200 characters; built-in tools, and tools no session in scope described, have `null`. The response names tools and figures only, never a session. `per_hour` counts the calls of every tool on each UTC hour the period touches, zeros included, for a period of at most 24 hours. `refreshed_at` is when the figures were read. A server older than these two sends neither. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageToolsQuery",
    success: {
      status: 200,
      schema: "UsageToolsResponse",
      description: "The tools called in the period.",
      example: {
        tools: [
          {
            name: "Bash",
            calls: 1840,
            failed: 21,
            total_ms: 13320000,
            median_ms: 3100,
            max_ms: 298000,
            description: null,
          },
          {
            name: "mcp__linear__get_issue",
            calls: 702,
            failed: 12,
            total_ms: 1620000,
            median_ms: 900,
            max_ms: 14200,
            description: "Retrieve detailed information about an issue by ID",
          },
        ],
        findings: [
          {
            kind: "most_time",
            name: "Bash",
            figures: {
              calls: 1840,
              failed: 21,
              total_ms: 13320000,
              median_ms: 3100,
              max_ms: 298000,
            },
          },
          {
            kind: "fails_often",
            name: "mcp__linear__get_issue",
            figures: {
              calls: 702,
              failed: 12,
              total_ms: 1620000,
              median_ms: 900,
              max_ms: 14200,
            },
          },
          {
            kind: "slowest",
            name: "Bash",
            figures: {
              calls: 1840,
              failed: 21,
              total_ms: 13320000,
              median_ms: 3100,
              max_ms: 298000,
            },
          },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/tools/{name}/calls",
    operationId: "getUsageToolCalls",
    tag: "Limits & receipts",
    summary: "Recent or slowest calls of one tool, and its calls per day",
    description:
      "Lists the calls of the tool `name` whose `tool_use` event was stored in `[since, until)`, with the scopes, period and `agent_id` of `GET /v1/usage/tools`; the period spans at most 366 days. `sort=recent` (the default) lists the latest `occurred_at` first, `sort=slowest` the longest `duration_ms` first with untimed calls last; ties go to the later event. Read the next page with `next_cursor`, which is null on the last page; a cursor from the other sort is 400. `outcome` lists only the calls that ended so (`outcome=failed` for the failed ones); keep it the same from page to page. A server older than the parameter ignores it and lists every call.\n\n`calls` leaves out the calls of a session the caller may not read; `per_day` counts them. `title` is null for a session without a title. `agent` is null for a session made without an agent, and for one of an agent the caller is not told of, which has `agent_hidden`. `outcome` is `unknown` while no result is paired or when the result's `is_error` is not a boolean; `duration_ms` is null without a paired result or with either time missing, and set even when `outcome` is `unknown`. `model_call_id` is the model call that asked for it, for `GET /v1/usage/model-calls/{id}`; it is left out when that call is not known, is one the caller may not open, or the caller is not a signed-in person. `per_day` counts the tool's calls on every UTC date the period touches, zeros included, whatever `outcome` asks for. `per_hour` counts them the same way on every UTC hour, for a period of at most 24 hours; a server older than it sends none. Calls show up within one reconciler pass of being stored. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageToolCallsQuery",
    success: {
      status: 200,
      schema: "UsageToolCallsResponse",
      description: "One page of the tool's calls.",
      example: {
        calls: [
          {
            session_id: EXAMPLE_SESSION_ID,
            title: "Fix the flaky login test",
            agent: "Reviewer",
            occurred_at: "2026-10-24T09:14:03.120Z",
            duration_ms: 3120,
            outcome: "ok",
            model_call_id: EXAMPLE_MODEL_CALL_ID,
          },
          {
            session_id: EXAMPLE_SESSION_ID,
            title: null,
            agent: null,
            occurred_at: "2026-10-24T09:12:41.004Z",
            duration_ms: null,
            outcome: "unknown",
          },
        ],
        next_cursor:
          "eyJzb3J0IjoicmVjZW50IiwiYXQiOiIyMDI2LTEwLTI0IDA5OjEyOjQxLjAwNCswMCIsImlkIjo0MjEsIm9yZCI6MX0",
        per_day: [
          { date: "2026-10-23", calls: 0 },
          { date: "2026-10-24", calls: 2 },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/usage/sessions",
    operationId: "getUsageSessions",
    tag: "Limits & receipts",
    summary: "The sessions that cost the most in a period",
    description:
      "Lists the sessions created in `[since, until)` that cost the most, largest `cost_usd` first. The scopes, period, `team_id` and `agent_id` work as in `GET /v1/usage/breakdown`, and the period spans at most 366 days. `limit` is how many sessions to list at most: 10 by default, up to 50. There is no next page.\n\nA session is listed only when the caller may both open it and read what it cost, which goes for the workspace's admins too. The others are left out of the list but still count in the period's total, so its costs may add up to less than that. A session with no recorded cost is not listed.\n\n`cost_usd`, `token_count` and `run_seconds` cover the whole life of the session, even past `until`; with `team_id`, what of it was spent and ran while that team managed the agent. `cost_complete` is false while a turn has no reported cost, or when a call used a model with no price: the session then cost more than `cost_usd`. `title` is null for a session without a title or whose title is withheld, `agent` for a session of no agent or, with `agent_hidden` true as in `GET /v1/sessions`, of an agent the caller is not told of, and `created_by` when no person started it, as with a routine. It changes nothing.",
    scope: "read",
    auth: "session",
    query: "UsageSessionsQuery",
    success: {
      status: 200,
      schema: "UsageSessionsResponse",
      description: "The costliest sessions the caller may read.",
      example: {
        period: {
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-08T00:00:00.000Z",
        },
        refreshed_at: "2026-10-08T00:00:00.000Z",
        sessions: [
          {
            session_id: EXAMPLE_SESSION_ID,
            title: "Fix the flaky login test",
            agent: {
              id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Reviewer",
            },
            agent_hidden: false,
            created_by: null,
            created_at: "2026-10-04T09:14:03.120Z",
            cost_usd: "14.820000",
            cost_complete: true,
            token_count: 812400,
            run_seconds: 9660,
          },
        ],
      },
    },
    errors: [400, 401, 503],
  },
  {
    method: "get",
    path: "/v1/receipts/{id}",
    operationId: "getReceipt",
    tag: "Limits & receipts",
    summary: "Current outcome of an accepted command",
    description:
      "Reads the current outcome of a command by the `receipt_id` its response returned: `accepted` while it is in progress, then `succeeded`, `failed` (with `error`) or `unknown` (nobody can say; `error` explains). Poll until it leaves `accepted`. `result` depends on `operation`:\n\n- `create_session`, `append_message`: the acceptance response exactly as first returned, never rewritten. The turn's outcome is read from `GET /v1/sessions/{session_id}/turns/{turn_id}` using `target_ref`.\n- `interrupt`: `{turn_id, terminal, no_op}` once settled.\n- `pause`, `resume`: `{resulting_admission_state, checkpoint_revision, queued_turn_count}`.\n- `close`: `{resulting_admission_state, checkpoint_revision, cancelled_turn_count}`; `checkpoint_revision` is null only for a session that never ran a turn, or for a task its closing rules closed while it waited on a recovery decision with no usable checkpoint to restore from.\n- `terminate`: `{execution_gone, checkpoint_revision, unconfirmed_turn_id, external_effects_reverted}`.\n- `recovery_decision`: `{resulting_admission_state, checkpoint_revision, resumable}`.\n- `answer`: null; only `status` and `error` change.\n- `push`: `{verdict, refusal, repository_id, git_commit, target_branch, previous_commit, remote_ref}` and more, one for each branch or tag of a session's `git push`; `verdict` is `allow` or `refuse`, a refused one is `failed` with the reason in `refusal` and `error`, and fields it never read are null. `actor` names who asked for the turn.\n- `request_push`, `resolve_push`, `decide_push`: no longer written, since a session pushes with git; ones written before still read, with `{push_request_id, action | decision, verdict, refusal, repository_id, checkpoint_revision, git_commit, target_branch}`.\n- `open_pull_request`, `update_pull_request`, `comment_pull_request`: `{verdict, refusal, repository_id, number, url, head, base, created}`, and for a comment also `{comment_id, comment_url, marker}`, and for an open or update whose body came from structured fields also `template` (`{commit, path?, blob_sha?, skipped?}`: the default branch's commit read, the template used or the reason one was passed over; never its text); `created` is false when the call answered an open pull request, edited the marked comment, or (always) for `update_pull_request`. That one also has `{state, changed}`: the pull request's state after the call, and whether the call closed or reopened it. A merged pull request is neither closed nor reopened: `pull_request_merged` (`PULL_REQUEST_MERGED`).\n- `close_pull_request`: the same fields, written when an admin closes a frozen session's pull request, and, like `reopen_pull_request`, by the agent's tool of that name in earlier versions.\n- `merge_pull_request`: the same fields as `close_pull_request` plus `{merged, changed, head_sha, merge_commit_sha, method}`, written when the session's agent merges a pull request of the session with the built-in `github` MCP server's `merge_pull_request`; `method` is the one used (`squash`, `merge` or `rebase`), or null when the pull request was already merged on the commit named (`changed` false). A refusal is `failed` with `reason_code` `merge_off` (merging is off in the agent's GitHub settings, the workspace ceiling or both, as `off_in` says; `GITHUB_REFUSED`) before GitHub is called, `not_own_pull_request` (in a repository the session attached, a pull request the platform did not open on GitHub for this session, such as one it found open on the branch; `GITHUB_REFUSED`) or `repository_not_allowed`, or `merge_blocked` (`PULL_REQUEST_MERGE_BLOCKED`), `head_moved` or `pull_request_closed` (`PULL_REQUEST_CLOSED`). A receipt refused with `merge_off` names no connection, App or role.\n- `attach_repository`: `{session_id, attempt_id, agent_id, agent_release_id, repository_id, branch, commit, failure, reason_code}`, written when the session's agent attaches a repository with the built-in `github` MCP server's `attach_repository`. It is `accepted` until the worker reports the fetch, then `succeeded` with `commit` or `failed` with `failure` (`fetch_timeout`, `fetch_too_large`, `fetch_failed`). A refused call is `failed` at once with `reason_code` `repository_not_allowed` (not on the list of the session's agent settings, outside the workspace ceiling, or the agent's GitHub off; `error.code` `GITHUB_REFUSED`), `allowed_in_newer_release` (off the session's settings but allowed by the agent's active settings: the session takes those settings at its next turn and can attach it then, and only a preview session or one those settings could not be applied to needs a new session; `GITHUB_REFUSED`) or `attempt_ended` (`STALE_EPOCH`). `agent_release_id` is the id of the settings whose list allowed it.\n- `set_slack_secret`, `delete_slack_secret`: `{purpose, last4}`; the value itself is never in a receipt.\n- `set_github_app`, `delete_github_app`: `{app_id}`; the private key is never in a receipt.\n- `share_session` written because a session's Slack channel changed between public and private: `{scope, previous_scope, reason, no_install, people_losing, by, run_id | event_id}`, with no `actor`. `reason` is `slack_channel_converted` (`by` `slack_event`), `operator_private_channel_migration` (`operator_cli`, a server command an earlier release had) or `daily_channel_kind_check` (`scheduled_check`, the check an installation setting schedules). `people_losing` is null where it was not counted.\n- `set_slack_allowed_bots`: `{agent_id, added, removed, count_before, count_after, by}`; `by` is `web` for a save in the console (the user is the receipt's `actor`) and `operator_cli` for one made on the server by an earlier release; it is written only when the list changed.\n- `approve_slack_notice`, `revoke_slack_notice`: no longer written, since the Slack notice approval is retired; ones written before still read, with `{agent_id, approval_id, slack_team_id, notice_version, notice_locale}` and `{agent_id, approval_ids, slack_team_ids, notice_versions}`.\n- `set_conversation_rollout`: `{agent_id, before, after, by, reason, buffered_dropped, cancelled_turns, report_modes_kept, untold_threads}`; `by` is `web` (a workspace admin, the receipt's `actor`), `operator_cli` (made on the server by an earlier release) or `shadow_day` (no `actor`: a new agent's switch moving by itself, from `off` to `shadow` when a person first invites it to a channel with no guest or person of another organization, and from `shadow` to `on` a day after that invite, unless a person chose the switch meanwhile), and `reason` is `rollout_lowered` for a change from `on`, null otherwise. `cancelled_turns` counts the Slack conversation turns not taken yet that a change from `on` cancelled, `untold_threads` the Slack threads of those turns (ones with a thread ts) with no Slack app to say the agent is off or whose line saying it could not be queued, and `report_modes_kept` the open threads given the report mode they had; a receipt written before a count was added lacks that count. Receipts written while the approval stood may also say `reason` `notice_revoked` (`by` `web`: a revoke lowered the switch) or `not_approved`, `not_installed` or `no_notice` (`by` `reconciler`: the switch lowered to `off` by itself); no new receipt does. `buffered_dropped` counts the held messages a change to `off` removed.\n- `set_agent_proactive`: `{agent_id, before, after, by, buffered_dropped}`; `before` and `after` are the states `off`, `waiting`, `listening` and `on` of the agent's speaking first, `by` is `web` (the receipt's `actor`), and `buffered_dropped` counts the held messages a turn off removed. A turn on that also raised the conversation switch writes a `set_conversation_rollout` receipt too.\n- `start_slack_app_approval`, `approve_slack_app`: `{slack_app_id, app_id, agent_id, scopes}`: someone went to Slack to approve the agent's app, and Slack's approval was stored; `scopes` are the bot scopes asked for, then the ones granted.\n- `delete_slack_app`:`{slack_app_id, app_id, kind, agent_id, closed, bot_token_unreadable, slack_cleanup}`: a Slack app deleted through the API, by the receipt's `actor`. `closed` counts what the delete closed in Werft (`installations`, `identities`, `bindings`, `outbox` messages cancelled as `app_deleted`, `buffered` messages dropped); `bot_token_unreadable` is true when the stored bot token did not open on this server (another master key, or a damaged stored value), so it was dropped without being revoked in Slack (a receipt written before this field lacks it, and so does the `slack_cleanup` object inside such a receipt); `slack_cleanup` is null until Slack's side was tried, then `{outcome, failed_steps, message, bot_token_unreadable, retrying}` of the last try (a receipt of an earlier release has only the first one's, without `retrying`); `notices_ended` is there, and true, only when the app was the workspace's own and was sending members notices until then. No token is in it.\n- `disconnect_slack_system_app`: `{slack_app_id, app_id}` when an admin, the receipt's `actor`, stopped the workspace's own Slack app from sending notices; `{app_id, team_id, via}` with `via` `slack` and no `actor` when the app was found removed, or its token revoked, in Slack.\n- `recheck_slack_app_delete`:`{slack_app_id, app_id, kind, agent_id, slack_cleanup}`: an admin had a deleted app that was left in Slack checked again. `slack_cleanup` is as above, and later tries are written here instead of to the delete's receipt.\n- `resolve_unknown_budget`: `{call_id, call_kind, session_id, agent_id, conversation_turn_id, account_id, owner_kind, owner_id, period_start, resolution, reason, held_cost_usd, held_tokens, charged_cost_usd, charged_tokens, unknown_at, run_id, by}`, written by the reconciler (`by` `reconciler`, no `actor`) for each budget reservation of unknown end it settles, a day after its end became unknown at the latest; `resolution` is `estimated` (charged at what it held, or at an estimate from the size of the request). An earlier release's server command wrote `spent` (charged at what it held) or `refunded` (charged nothing, with its `reason`), `by` `operator_cli`. `target_ref` is the account's owner (an agent, a person or a team) or, with no account, the workspace.\n- `adjust_unknown_budget`: `{call_id, call_kind, session_id, agent_id, conversation_turn_id, account_id, owner_kind, owner_id, period_start, charged_cost_usd, charged_tokens, reported_cost_usd, reported_tokens, difference_cost_usd, difference_tokens}`, written when the real usage of a call charged by estimate came later, with the difference put on the account it was charged to (negative gives some back). `target_ref` is as above.\n\nAny credential of the same owner can read a receipt, except that a receipt about a session needs that session to be visible to the caller, and one that changed an agent's settings (`target_ref.resource` an agent or one of its Slack bindings, other than a refused `create_session`) is read only by those who read the agent's settings, signed in: its workspace's admins, its admins and the live members of its managing team. A receipt the caller may not read answers 404, as one that does not exist does: one of those settings to anyone else and to every API key, their personal keys included, and to an agent's key every receipt that is not on a session of its agent. A 403 says only that the credential reads no receipt at all. The agent's budget in the `result` of `create_agent` (`monthly_budget_usd`) and `set_agent_budget_limit` (`from`, `to`) is there only for those who may read that budget: the workspace's admins and the agent's. A receipt that names an agent or settings of one (`agent_id`, `agent_ids`, `release_id`, `agent_release_id`, or the agent as `target_ref` or `actor.agent_id`) is shown only with those ids to a reader who may use that agent (`GET /v1/usable-agents`); for anyone else a private agent's ids are left out (a list loses them, a single field is `null`) and a receipt whose target is that agent or any of its settings answers 404, as a receipt that does not exist does. So does one on a person's API key (`create_api_key`, `revoke_api_key`) to anyone but its owner and those who manage members, and one on a workspace's API connection has a null `name` and `hosts` for who does not manage the connections. It changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: "ReceiptRead",
      description: "The receipt as it stands now.",
      example: {
        id: EXAMPLE_RECEIPT_ID,
        operation: "pause",
        target_ref: {
          session_id: EXAMPLE_SESSION_ID,
          turn_id: null,
          request_id: null,
        },
        status: "succeeded",
        result: {
          resulting_admission_state: "paused",
          checkpoint_revision: 3,
          queued_turn_count: 1,
        },
        error: null,
        created_at: "2026-10-11T08:20:00Z",
        updated_at: "2026-10-11T08:20:09Z",
      },
    },
    errors: [401, 404, 503],
  },
  ...MODEL_CALL_ROUTE_DECLARATIONS,
] as const satisfies readonly RouteDeclaration[];

export const OPENAPI_COMPONENT_SCHEMAS: Record<ComponentName, z.ZodType> = {
  ...requestComponents,
  ...responseComponents,
};

export type ApiOperationId =
  (typeof API_ROUTE_DECLARATIONS)[number]["operationId"];

/**
 * The session scope each operation demands, as the API enforces it before
 * reading a body or a resource. Routes without a scope are the
 * probes, the public auth routes and cookie-only logout.
 */
export const DOCUMENTED_ROUTE_SCOPES: ReadonlyArray<{
  method: Uppercase<RouteDeclaration["method"]>;
  path: string;
  scope: SessionScope;
  checkedBy: "api" | "service";
}> = API_ROUTE_DECLARATIONS.flatMap((declaration) => {
  const route: RouteDeclaration = declaration;
  const scope = scopeOf(route);
  return scope
    ? [
        {
          method: route.method.toUpperCase() as Uppercase<
            RouteDeclaration["method"]
          >,
          path: route.path,
          scope,
          checkedBy: route.scopeCheckedBy ?? "api",
        },
      ]
    : [];
});

export const API_ROUTE_SCOPES = DOCUMENTED_ROUTE_SCOPES.filter(
  (route) => route.checkedBy === "api",
).map(({ method, path, scope }) => ({ method, path, scope }));

type JsonSchema = Record<string, unknown>;

function scopeOf(route: RouteDeclaration): SessionScope | undefined {
  return route.scope ? `sessions:${route.scope}` : undefined;
}

function securityFor(route: RouteDeclaration): Array<Record<string, string[]>> {
  if (route.auth === "public") return [];
  if (route.auth === "session") return [{ cookieSession: [] }];
  const scope = scopeOf(route);
  return scope ? [{ bearerApiKey: [scope] }, { cookieSession: [scope] }] : [];
}

function takesIdempotencyKey(route: RouteDeclaration): boolean {
  return route.method !== "get" && route.idempotent !== false;
}

function errorContext(route: RouteDeclaration): ErrorContext {
  return {
    scope: scopeOf(route),
    scopeCheckedBy: route.scopeCheckedBy ?? "api",
    auth: route.auth ?? "any",
    screenPending: route.screenPending === true,
    csrf:
      route.csrf === "always"
        ? "always"
        : takesCookieMutation(route)
          ? "cookie"
          : "none",
    idempotencyKey: takesIdempotencyKey(route),
    lastEventId: route.lastEventId === true,
    body: route.body !== undefined,
    message:
      route.body !== undefined &&
      "message" in requestShape(OPENAPI_COMPONENT_SCHEMAS[route.body]),
    query: route.query !== undefined,
  };
}

function requestShape(schema: z.ZodType): Record<string, unknown> {
  return schema instanceof z.ZodObject ? schema.shape : {};
}

// The /v1 middleware refuses a cookie-authenticated mutation without the
// CSRF header (403), so every such operation documents both; bearer calls
// never send it, hence `required: false`.
function takesCookieMutation(route: RouteDeclaration): boolean {
  return (
    route.method !== "get" &&
    securityFor(route).some((scheme) => "cookieSession" in scheme)
  );
}

function ref(name: ComponentName) {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(name: ComponentName, example?: unknown) {
  return {
    "application/json": {
      schema: ref(name),
      ...(example === undefined ? {} : { example }),
    },
  };
}

function errorCodesFor(
  route: RouteDeclaration,
  status: number,
): readonly ApiErrorCode[] {
  const codes = route.errorCodes?.[status] ?? COMMON_ERROR_CODES[status];
  if (!codes || codes.length === 0) {
    throw new Error(
      `No ApiErrorResponse.code values registered for ${route.method.toUpperCase()} ${route.path} ${status}`,
    );
  }
  return codes;
}

// Retry-After rides on every 429 and on a storage 503 (app.ts), not on the
// readiness probe's NOT_READY.
function responseHeaders(retryAfter = false) {
  return {
    "X-Request-Id": { $ref: "#/components/headers/RequestId" },
    ...(retryAfter
      ? { "Retry-After": { $ref: "#/components/headers/RetryAfter" } }
      : {}),
  };
}

function errorContent(codes: readonly ApiErrorCode[]) {
  return {
    "application/json": {
      schema: {
        allOf: [
          ref("ApiErrorResponse"),
          {
            type: "object",
            properties: {
              error: {
                type: "object",
                properties: {
                  code: { type: "string", enum: codes },
                },
              },
            },
          },
        ],
      },
    },
  };
}

/**
 * What a path parameter names, by the segment before it and its name. The
 * contracts' params schemas carry no descriptions, so the reference would
 * otherwise show a bare `id` on 30 agent operations alike.
 */
const PATH_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "achievement-categories/{id}": "The achievement category's id.",
  "achievement-rules/{family_id}":
    "The rule family's id: every version of one rule shares it.",
  "achievement-types/{id}": "The achievement type's id.",
  "achievements/{id}": "The achievement's id.",
  "admins/{kind}":
    "`users` for an admin who is a member, `teams` for one that is a team.",
  "agents/{id}": "The agent's id.",
  "conversation-runtime-tokens/{token_id}":
    "The token's id, from the list. Not the token.",
  "api-keys/{id}": "The API key's id.",
  "app-pins/{role}": "The GitHub App role the pin is for.",
  "apps/{app_id}": "The Slack app's id.",
  "connections/{id}": "The model connection's id.",
  "events/{agent_id}": "The agent whose Slack app sends the events.",
  "github-apps/{connectionId}": "The GitHub App connection's id.",
  "github-apps/{role}":
    "A GitHub App role, or the id of one connection of a role.",
  "github-repositories/{repositoryId}":
    "The repository's id in the workspace's repository catalog.",
  "held/{document_id}":
    "The memory file's id, as GET /v1/agents/{id}/memory/held gives it.",
  "revisions/{document_id}":
    "The memory file's id, as GET /v1/agents/{id}/memory/held gives it.",
  "identities/{identity_id}": "The agent identity's id.",
  "interactions/{agent_id}":
    "The agent whose Slack app sends the interactions.",
  "invites/{id}": "The invite's id.",
  "linked-accounts/{id}": "The linked account's id.",
  "login-methods/{id}":
    "The id of one of the caller's own ways to sign in, from GET /v1/auth/me/login-methods.",
  "login-sessions/{id}":
    "The id of one of the caller's own live sign-ins, from GET /v1/auth/me/login-sessions.",
  "view-marks/{view}": "The console view: `home`.",
  "login-methods/{provider_id}":
    "The id of a sign-in provider that is on, from `linkable` of GET /v1/auth/me/login-methods.",
  "mcp-servers/{id}": "The MCP server's id.",
  "members/{userId}": "The member's user id.",
  "members/{user_id}": "The member's user id.",
  "messages/{message_id}":
    "The message's `id`, as POST /v1/agents/{id}/dm/messages or a topic's read gives it.",
  "outputs/{path}":
    "The `path` the outputs list gives, percent-encoded as one segment (`out/report.md` is `out%2Freport.md`).",
  "pull-requests/{number}": "The pull request's number on its repository.",
  "receipts/{id}": "The receipt's id.",
  "secrets/{purpose}": "Which of the Slack app's secrets.",
  "sessions/{id}": "The session's id.",
  "skill-repositories/{id}": "The skill repository's id.",
  "skills/{skill_id}":
    "The listed skill directory's id, as the repository's `skills` give it.",
  "skills/{name}": "The skill's name.",
  "slack-bindings/{binding_id}": "The Slack binding's id.",
  "teams/{team_id}": "The team's id.",
  "tools/{name}": "The tool's name as its `tool_use` event recorded it.",
  "topics/{topic_id}":
    "The topic's id, as GET /v1/agents/{id}/dm/topics gives it.",
  "turns/{turn_id}": "The turn's id.",
  "users/{user_id}": "The user's id.",
  "versions/{id}": "The skill version's id.",
  "workflow-runs/{run_id}": "The GitHub Actions workflow run's id.",
  "workspaces/{id}": "The workspace's id.",
  "{document_id}/{revision}": "The revision's number.",
  "{kind}/{subject_id}": "The member's user id or the team's id, by `kind`.",
};

function pathParameterDescription(path: string, name: string) {
  const segments = path.split("/");
  const at = segments.indexOf(`{${name}}`);
  return PATH_PARAMETER_DESCRIPTIONS[`${segments[at - 1]}/{${name}}`];
}

const USAGE_PERIOD_START =
  "Start of the period, inclusive: a date (`2026-10-01`, that day's 00:00 UTC) or a timestamp with an offset, moved to UTC.";
const USAGE_PERIOD_END =
  "End of the period, exclusive, in the same forms as `since`. Without it the period ends when the figures are read.";
const USAGE_SCOPE =
  "Whose sessions to count. The description says who may read each scope.";

/**
 * What a query parameter does, for those whose schema says nothing. A
 * `METHOD path name` key is for one operation; a bare name for every other.
 */
const QUERY_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  cursor: "The `next_cursor` of the page before; omit it for the first page.",
  limit: "How many items a page holds at most.",
  since: USAGE_PERIOD_START,
  until: USAGE_PERIOD_END,
  scope: USAGE_SCOPE,
  agent_id: "Counts only the sessions of this agent, on any of its settings.",
  "GET /v1/limits scope":
    "`installation` (the default) for the limits and the installation-wide usage, `me` for the per-session limits alone.",
  "GET /v1/usage/summary agent_id":
    "With `scope=agent`, the agent whose sessions to count; refused with any other scope.",
  "GET /v1/task-proposals routine_id":
    "Only the proposals this look-around routine's runs made. A routine of an agent the caller is not inside, or none, lists nothing.",
  "GET /v1/usage/outcomes agent_id":
    "With `scope=agent`, the agent whose sessions to count; refused with any other scope.",
  "GET /v1/task-proposals unposted":
    "`true` lists the look-around proposals that never went up in Slack in place of the open ones.",
  "GET /v1/task-proposals agent_id":
    "Lists only this agent's open proposals; one the caller is not inside lists nothing.",
  "GET /v1/usage/summary group_by":
    "Adds `groups`: the same sessions under their agent or the user holding them.",
  "GET /v1/usage/outcomes group_by":
    "`agent` adds `groups`, the same figures per agent.",
  "GET /v1/agents/{id}/slack-channels ids":
    "The Slack channel ids to look up, comma-separated, at most 50.",
  type_id: "Counts only the achievements of this achievement type.",
  category_id: "Counts only the achievements of this category.",
  bucket:
    "The size of one bucket: `hour`, `day`, `week` or `auto`; `day` when left out.",
  by: "Groups by the model the metered calls named, by agent, by the person who started the session, or by the team that managed the agent when it was spent.",
  "GET /v1/usage/series by":
    "Splits each bucket's cost into the `top` keys of the whole period (agent, model, the person who started a session or asked for a call, or the agent's managing team) and the rest.",
  "GET /v1/usage/series top":
    "With `by`, how many keys to name, at most 10; 4 when left out.",
  sort: "`recent` lists the latest call first, `slowest` the longest first.",
  installation_id:
    "The GitHub App installation to list. Required while the role has several connections.",
  page: "The page of GitHub's listing, from 1.",
  per_page: "How many repositories GitHub puts on a page.",
  include: "`summary` adds to each agent what its card shows.",
  dry_run:
    "`true` checks the document and answers as an import would, writing nothing.",
  schedule:
    "`true` holds the call until a push that is not finished yet is pushed, instead of refusing it.",
};

function queryParameters(schema: JsonSchema, operation: string) {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((schema.required ?? []) as string[]);
  return Object.entries(properties).map(([name, property]) => {
    const description =
      property.description === undefined
        ? (QUERY_PARAMETER_DESCRIPTIONS[`${operation} ${name}`] ??
          QUERY_PARAMETER_DESCRIPTIONS[name])
        : undefined;
    return {
      name,
      in: "query",
      required: required.has(name),
      ...(description === undefined ? {} : { description }),
      schema: property,
    };
  });
}

function paramsSchemaFor(path: string): z.ZodObject {
  if (path.startsWith("/v1/workspace/api-connections/{id}"))
    return apiConnectionParamsSchema;
  if (path.startsWith("/v1/agents/{id}/api-connections/{connection_id}"))
    return agentApiConnectionParamsSchema;
  if (path === "/v1/receipts/{id}") return receiptIdParamsSchema;
  if (path.startsWith("/v1/admin/session-cleanups/"))
    return restoreSessionCleanupParamsSchema;
  if (path.includes("/hidden-conversations/{id}"))
    return hiddenConversationParamsSchema;
  if (path.includes("/conversation-hide-requests/{id}"))
    return hiddenConversationParamsSchema;
  if (path.startsWith("/v1/agents/{id}/admins/")) return agentAdminParamsSchema;
  if (path.includes("{binding_id}")) return slackBindingParamsSchema;
  if (
    path.startsWith("/v1/workspace/mcp-servers/{id}") ||
    path.startsWith("/v1/linked-accounts/mcp-servers/{id}")
  )
    return workspaceMcpServerParamsSchema;
  if (path.startsWith("/v1/workspace/egress-destinations/{id}"))
    return egressDestinationParamsSchema;
  if (path.startsWith("/v1/workspace/egress-allow-requests/{id}"))
    return egressAllowRequestParamsSchema;
  if (path.startsWith("/v1/workspace/skill-repositories/{id}/skills/"))
    return skillRepositorySkillParamsSchema;
  if (path.startsWith("/v1/workspace/skill-repositories/{id}"))
    return skillRepositoryParamsSchema;
  if (path.startsWith("/v1/workspace/skills/versions/{id}"))
    return skillVersionParamsSchema;
  if (path.startsWith("/v1/workspace/skills/{name}"))
    return skillNameParamsSchema;
  if (path === "/v1/agents/{id}/skills/{name}") return agentSkillParamsSchema;
  if (path.startsWith("/v1/agents/{id}/mcp/workspace-servers/{server_id}/"))
    return agentWorkspaceMcpToolsParamsSchema;
  if (path === "/v1/agents/{id}/identities/{identity_id}")
    return agentIdentityParamsSchema;
  if (path === "/v1/agents/{id}/memory/held/{document_id}/{revision}")
    return memoryHeldRevisionParamsSchema;
  if (
    path === "/v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase"
  )
    return eraseMemoryRevisionParamsSchema;
  if (path === "/v1/agents/{id}/memory/unplaced/{document_id}")
    return memoryUnplacedFileParamsSchema;
  if (path === "/v1/agents/{id}/dm/topics/{topic_id}") {
    return dmTopicParamsSchema;
  }
  if (path === "/v1/agents/{id}/dm/messages/{message_id}/mirror") {
    return dmMessageParamsSchema;
  }
  if (path === "/v1/agents/{id}/conversation-turns/{turn_id}") {
    return conversationTurnParamsSchema;
  }
  if (path === "/v1/agents/{id}/follow-ups/{follow_up_id}/cancel") {
    return followUpParamsSchema;
  }
  if (path.startsWith("/v1/waits/{wait_id}/")) return waitParamsSchema;
  if (path === "/v1/session-endings/{id}/seen") return endingNoticeParamsSchema;
  if (path === "/v1/task-proposals/{proposal_id}/skip") {
    return skipTaskProposalParamsSchema;
  }
  if (path === "/v1/agents/{id}/task-proposals/{proposal_id}/start") {
    return taskProposalParamsSchema;
  }
  if (path.startsWith("/v1/agents/{id}")) return agentIdParamsSchema;
  if (path.startsWith("/v1/routines/{id}")) return routineIdParamsSchema;
  if (path === "/v1/ownerless-agents/{id}/admins") return agentIdParamsSchema;
  if (path.startsWith("/v1/teams/{team_id}/members/"))
    return teamMemberParamsSchema;
  if (path.startsWith("/v1/teams/{team_id}")) return teamIdParamsSchema;
  if (path.startsWith("/v1/installation/settings/")) {
    return settingsIdParamsSchema;
  }
  if (path.startsWith("/v1/achievement-categories/{id}"))
    return achievementCategoryParamsSchema;
  if (path === "/v1/achievements/{id}/review") return achievementParamsSchema;
  if (path.startsWith("/v1/achievement-types/{id}"))
    return achievementTypeParamsSchema;
  if (path.startsWith("/v1/achievement-rules/{family_id}"))
    return achievementRuleFamilyParamsSchema;
  if (path.startsWith("/v1/workspaces/{id}/members/{userId}"))
    return memberParamsSchema;
  if (path.includes("{app_id}/secrets/{purpose}"))
    return slackAppSecretParamsSchema;
  if (path.includes("{app_id}")) return slackAppParamsSchema;
  if (path === "/v1/invites/{id}") return inviteIdParamsSchema;
  if (path === "/v1/api-keys/{id}") return apiKeyIdParamsSchema;
  if (path === "/v1/members/{user_id}/api-keys/{key_id}/revoke") {
    return memberApiKeyParamsSchema;
  }
  if (path.startsWith("/v1/members/{user_id}")) return memberUserParamsSchema;
  if (path.startsWith("/v1/users/{user_id}")) return memberUserParamsSchema;
  if (
    path === "/v1/workspaces/{id}/github-apps/{role}" ||
    path === "/v1/workspaces/{id}/github-apps/{role}/webhook-secret"
  ) {
    return githubAppRoleParamsSchema;
  }
  if (
    path ===
    "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start"
  ) {
    return githubConnectionParamsSchema;
  }
  if (
    path === "/v1/workspaces/{id}/github-repositories/{repositoryId}" ||
    path === "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins"
  ) {
    return githubRepositoryParamsSchema;
  }
  if (
    path ===
    "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins/{role}"
  ) {
    return githubRepositoryAppPinParamsSchema;
  }
  if (path.startsWith("/v1/workspaces/{id}")) return workspaceParamsSchema;
  if (path.includes("{turn_id}")) return turnIdParamsSchema;
  if (path.startsWith("/v1/sessions/{id}/pull-requests/{number}")) {
    return pullRequestParamsSchema;
  }
  if (path.includes("{run_id}")) return workflowRunParamsSchema;
  if (path === "/v1/sessions/{id}/github/pull-requests/{number}/reviews") {
    return pullRequestReviewParamsSchema;
  }
  if (path === "/v1/sessions/{id}/outputs/{path}") {
    return sessionOutputParamsSchema;
  }
  if (
    path.startsWith("/v1/sessions/{id}") ||
    path.startsWith("/v1/admin/sessions/{id}")
  ) {
    return sessionIdParamsSchema;
  }
  if (path.startsWith("/v1/linked-accounts/{id}"))
    return linkedAccountParamsSchema;
  if (path === "/v1/slack/events/{agent_id}") return slackEventsParamsSchema;
  if (path === "/v1/slack/interactions/{agent_id}") {
    return slackInteractionsParamsSchema;
  }
  if (path === "/v1/usage/tools/{name}/calls") {
    return usageToolCallsParamsSchema;
  }
  if (path === "/v1/usage/model-calls/{id}") return modelCallIdParamsSchema;
  if (
    path.startsWith("/v1/auth/providers/{id}/") ||
    path.startsWith("/v1/login-providers/{id}")
  ) {
    return loginProviderParamsSchema;
  }
  if (path === "/v1/auth/me/login-methods/{id}") {
    return myLoginMethodParamsSchema;
  }
  if (path === "/v1/auth/me/login-sessions/{id}") {
    return loginSessionParamsSchema;
  }
  if (path === "/v1/auth/me/view-marks/{view}") {
    return viewMarkParamsSchema;
  }
  if (path === "/v1/auth/me/login-methods/{provider_id}/link/start") {
    return linkMyLoginMethodParamsSchema;
  }
  if (path.startsWith("/v1/conversation-runtime-tokens/{token_id}")) {
    return conversationRuntimeTokenParamsSchema;
  }
  if (path === "/v1/conversations/{conversation_id}/audit-read") {
    return auditedConversationParamsSchema;
  }
  throw new Error(`No params schema registered for ${path}`);
}

function pathParameters(path: string) {
  const names = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
  if (names.length === 0) return [];
  const schema = paramsSchemaFor(path);
  const properties = (
    z.toJSONSchema(schema as z.ZodType, { io: "input" }) as JsonSchema
  ).properties as Record<string, JsonSchema>;
  return names.map((name) => {
    const property = properties[name as string];
    if (!property) throw new Error(`No params schema for ${name} in ${path}`);
    const description =
      property.description === undefined
        ? pathParameterDescription(path, name as string)
        : undefined;
    return {
      name,
      in: "path",
      required: true,
      ...(description === undefined ? {} : { description }),
      schema: property,
    };
  });
}

function buildSchemas(): Record<string, JsonSchema> {
  const schemas: Record<string, JsonSchema> = {};
  for (const [io, components] of [
    ["input", requestComponents],
    ["output", responseComponents],
  ] as const) {
    const registry = z.registry<{ id: string }>();
    for (const [id, schema] of Object.entries(components)) {
      registry.add(schema, { id });
    }
    const generated = z.toJSONSchema(registry, {
      io,
      uri: (id) => `#/components/schemas/${id}`,
      unrepresentable: "throw",
    }).schemas as Record<string, JsonSchema>;
    for (const [id, generatedSchema] of Object.entries(generated)) {
      const { $schema: _schema, $id: _id, ...schema } = generatedSchema;
      schemas[id] = schema;
    }
  }
  return schemas;
}

const schemas = buildSchemas();

export type ApiRouteConfig = RouteConfig & {
  path: string;
  getRoutingPath(): string;
};

function createApiRouteConfig(route: RouteDeclaration): ApiRouteConfig {
  const parameters: unknown[] = pathParameters(route.path);
  if (route.query) {
    const querySchema = schemas[route.query];
    if (!querySchema) throw new Error(`Missing query schema ${route.query}`);
    parameters.push(
      ...queryParameters(
        querySchema,
        `${route.method.toUpperCase()} ${route.path}`,
      ),
    );
  }
  if (takesIdempotencyKey(route)) {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: IDEMPOTENCY_KEY_DESCRIPTION,
      schema: { type: "string", minLength: 1, maxLength: 255 },
    });
  }
  if (route.ifMatch !== undefined) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: `The \`${route.ifMatch}\` last read, as a number (an entity tag's quotes are allowed). A different one answers \`412 VERSION_MISMATCH\`; none answers \`428 PRECONDITION_REQUIRED\`.`,
      schema: { type: "string", minLength: 1 },
    });
  }
  if (route.ifMatchSent !== undefined) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: false,
      description: route.ifMatchSent,
      schema: { type: "string", minLength: 1 },
    });
  }
  if (route.lastEventId) {
    parameters.push({
      name: "Last-Event-ID",
      in: "header",
      required: false,
      description: LAST_EVENT_ID_DESCRIPTION,
      schema: { type: "string", minLength: 1 },
    });
  }
  const csrf = route.csrf === "always" || takesCookieMutation(route);
  if (csrf) {
    parameters.push({
      name: "X-Requested-With",
      in: "header",
      required: route.csrf === "always",
      description:
        route.csrf === "always"
          ? "Always required: the literal `werft-web`."
          : "Required with a cookie session: the literal `werft-web`.",
      schema: { type: "string", enum: ["werft-web"] },
    });
  }
  const success = route.success;
  const responses: Record<string, unknown> = {
    [success.status]:
      success.status === 204
        ? {
            description: success.description ?? "No content",
            headers: responseHeaders(),
          }
        : "download" in success
          ? {
              description: success.description,
              headers: {
                ...responseHeaders(),
                "Content-Disposition": {
                  description:
                    "Always `attachment`, with the file's name as `filename*` (RFC 6266, UTF-8) and an ASCII `filename` fallback.",
                  schema: { type: "string" },
                },
                ...(success.download === true && {
                  "Content-Length": {
                    description: "The file's size in bytes.",
                    schema: { type: "integer" },
                  },
                }),
              },
              content: Object.fromEntries(
                [
                  success.download === true
                    ? "application/octet-stream"
                    : success.download,
                ].map((contentMediaType) => [
                  contentMediaType,
                  { schema: { type: "string", contentMediaType } },
                ]),
              ),
            }
          : "image" in success
            ? {
                description: success.description,
                headers: responseHeaders(),
                content: Object.fromEntries(
                  success.image.map((contentMediaType) => [
                    contentMediaType,
                    { schema: { type: "string", contentMediaType } },
                  ]),
                ),
              }
            : {
                description:
                  success.description ??
                  (success.sse ? "Event stream" : "Success"),
                headers: responseHeaders(),
                content: success.sse
                  ? {
                      "text/event-stream": {
                        schema: ref(success.schema),
                        ...(success.example === undefined
                          ? {}
                          : { example: success.example }),
                      },
                    }
                  : {
                      ...jsonContent(success.schema, success.example),
                      ...(success.ndjson === undefined
                        ? {}
                        : {
                            "application/x-ndjson": {
                              schema: ref(success.ndjson),
                            },
                          }),
                    },
              },
  };
  if ("never" in success) delete responses[success.status];
  const errors = new Set<number>(route.errors);
  if (csrf || route.scope) errors.add(403);
  if (route.method !== "get") errors.add(408);
  const context = errorContext(route);
  for (const status of [...errors].sort((a, b) => a - b)) {
    const codes = errorCodesFor(route, status);
    responses[status] = {
      description: errorResponseDescription(codes, context, route.errorNotes),
      headers: responseHeaders(
        status === 429 ||
          (status === 503 && codes.includes("BACKEND_UNAVAILABLE")),
      ),
      content: errorContent(codes),
    };
  }
  responses[500] = { $ref: "#/components/responses/InternalError" };

  return createRoute({
    method: route.method,
    path: route.path,
    operationId: route.operationId,
    tags: [route.tag],
    summary: route.summary,
    description: [
      route.description,
      accessNote(errorContext(route), route.method),
    ]
      .filter(Boolean)
      .join("\n\n"),
    ...(route.scope ? { "x-scope": scopeOf(route) } : {}),
    ...(route.deprecated ? { deprecated: true } : {}),
    security: securityFor(route),
    parameters,
    ...(route.body
      ? {
          request: {
            body: {
              required: true,
              content: route.form
                ? {
                    "application/x-www-form-urlencoded": {
                      schema: ref(route.body),
                      ...(route.requestExample === undefined
                        ? {}
                        : { example: route.requestExample }),
                    },
                  }
                : jsonContent(route.body, route.requestExample),
            },
          },
        }
      : {}),
    responses,
  } as RouteConfig & { path: string }) as ApiRouteConfig;
}

const routeConfigs = new Map<ApiOperationId, ApiRouteConfig>(
  API_ROUTE_DECLARATIONS.map((route) => [
    route.operationId,
    createApiRouteConfig(route),
  ]),
);

export function apiRouteConfig(
  operationId: ApiOperationId,
  basePath = "",
): ApiRouteConfig {
  const route = routeConfigs.get(operationId);
  if (!route) throw new Error(`Unknown API operation ${operationId}`);
  if (!basePath) return route;
  if (route.path !== basePath && !route.path.startsWith(`${basePath}/`)) {
    throw new Error(`${route.path} is not under ${basePath}`);
  }
  const path = route.path.slice(basePath.length) || "/";
  return createRoute({ ...route, path }) as ApiRouteConfig;
}

export function buildOpenApiDocument() {
  const registry = new OpenAPIHono();
  for (const route of API_ROUTE_DECLARATIONS) {
    // A config found by operation id has no per-route type to infer from.
    registry.openapi(
      apiRouteConfig(route.operationId) as never,
      (() => new Response()) as never,
    );
  }
  const generated = registry.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Werft API",
      version: OPENAPI_VERSION,
      description: API_INFO_DESCRIPTION,
    },
  });

  return {
    openapi: generated.openapi,
    info: generated.info,
    tags: OPENAPI_TAGS,
    "x-tagGroups": OPENAPI_TAG_GROUPS,
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: "http",
          scheme: "bearer",
          description: SECURITY_SCHEME_DESCRIPTIONS.bearerApiKey,
        },
        cookieSession: {
          type: "apiKey",
          in: "cookie",
          name: WEB_SESSION_COOKIE_NAME,
          description: SECURITY_SCHEME_DESCRIPTIONS.cookieSession,
        },
      },
      headers: RESPONSE_HEADERS,
      schemas,
      responses: {
        InternalError: {
          description:
            "- `INTERNAL_ERROR`: An unexpected server failure. Report it with the `X-Request-Id`.",
          headers: responseHeaders(),
          content: errorContent(["INTERNAL_ERROR"]),
        },
      },
    },
    paths: generated.paths ?? {},
  };
}

export function renderOpenApiDocument(): string {
  return `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
}
