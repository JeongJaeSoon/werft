# 역할마다 되는 일과 안 되는 일

HTTP API의 모든 동작을 누가 부를 수 있는지 적은 표다. `apps/control-host/src/api/role-access.part-1.test.ts`부터 `part-3`까지가 역할을 나눠 맡아, 실제 API 서버를 칸마다 그 역할로 부르고 답을 견준다. `role-access.test.ts`는 모든 동작이 표에 있는지, 표가 공개 문서의 [모든 동작][all-actions] 표와 API 설명에 맞는지 본다. 표는 사람이 쓰며 코드에서 만들지 않는다. 기대하는 답은 공개 문서와 정해진 사양에서 적고, 줄마다 그 출처를 적는다.

요청을 보낸 뒤 처리하는 사이에 권한이 바뀌는 것, 턴이 누구의 권한으로 도는지, Slack에서 들어온 말과 단추는 이 표가 보지 않는다.

## 읽는 법

| 칸 | 누구인가 |
| --- | --- |
| 프라이머리 | 프라이머리 오너 |
| 오너 | 프라이머리가 아닌 워크스페이스 오너 |
| 관리자 | 기본 역할이 멤버이고, 에이전트의 담당 팀에서 팀 관리자인 사람. 그래서 그 에이전트의 관리자다 |
| 팀 멤버 | 기본 역할이 멤버이고, 같은 담당 팀의 팀 멤버인 사람 |
| 멤버 | 그 팀에 들지 않은 멤버. 에이전트 멤버가 "워크스페이스 모두"이므로 에이전트를 쓸 수는 있다 |
| 게스트 | 위의 멤버와 같지만 연결한 Slack 계정이 게스트인 사람 |
| 로그인 안 함 | 쿠키도 키도 보내지 않은 요청 |
| 개인 키 | 프라이머리 오너가 만든, scope를 모두 가진 개인 키. 이 키가 못 하는 일은 어느 개인 키도 못 한다 |
| 에이전트 키 | 그 에이전트의, scope를 모두 가진 에이전트 키 |

- `예`는 권한으로 거절하지 않는다는 뜻이다. 그 뒤에 값이나 상태 때문에 `400`, `409`로 답할 수는 있다.
- `—`는 `401`, `403`, `404`로 거절한다는 뜻이다. 볼 수 없는 것은 없는 것과 똑같이 `404`로 답한다.
- **대상**은 그 동작을 무엇에 하는지다. 비어 있으면 워크스페이스나 위의 에이전트다. 같은 동작도 대상에 따라 답이 다르면 줄을 나눈다.
- **출처**의 "API"는 공개 문서의 [HTTP API 레퍼런스](../../apps/docs/content/docs/reference/api-guide.mdx)에서 그 동작을 설명한 글이다.

## 새 API를 더할 때

새 동작의 `operationId`를 아래 표의 알맞은 줄, **API** 칸에 적는다. 알맞은 줄이 없으면 줄을 더하고, 공개 문서에서 답을 찾아 아홉 칸과 출처를 적는다. 답이 문서에 없으면 문서를 먼저 정한다. 경로에 이 시험이 모르는 번호가 있거나 본문을 스키마에서 만들 수 없으면 시험이 무엇을 더하라고 말한다.

## 로그인하기 전

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 서버 상태와 API 문서 보기 | | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | [API 가이드][common-rules], API | `getHealth` `getReady` `getOpenApiDocument` |
| 로그인하기 | | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | API | `listLoginMethods` `login` `startProviderLogin` |
| 비밀번호 다시 정하기 | 받은 링크 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | [로그인 복구][recover], API | `checkPasswordReset` `resetPassword` |
| 첫 오너 만들기 | 살아 있는 오너가 있는 설치 | — | — | — | — | — | — | — | — | — | [로그인 복구][recover], API | `checkSetupLink` `bootstrap` |
| 로그인 마치기 | 시작하지 않은 로그인 | — | — | — | — | — | — | — | — | — | API | `providerLoginCallback` |
| 초대 받기 | | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | 예 | [초대 수락하기][accepting-an-invite] | `checkInvite` `acceptInvite` `startProviderInvite` |
| 서명 없이 Slack과 GitHub의 이벤트 보내기 | | — | — | — | — | — | — | — | — | — | API | `receiveSlackEvent` `receiveSlackInteraction` `receiveGitHubWebhook` |

## 내 계정

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 로그인이나 키 확인하기 | | 예 | 예 | 예 | 예 | 예 | 예 | — | 예 | 예 | [API 키][issue-an-api-key] | `getApiRoot` `getAuthMe` |
| 이름, 로그인 방법, 로그인한 기기 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [다른 기기의 로그인 끊기][login-sessions], [이름과 사진][name-and-photo] | `logout` `updateAuthMe` `listMyLoginMethods` `startMyLoginMethodLink` `unlinkMyLoginMethod` `startReauth` `listLoginSessions` `revokeLoginSession` `revokeOtherLoginSessions` `readViewMark` `markViewSeen` |
| 개인 키 발급, 보기, 폐기 | 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [모든 동작][all-actions], [API 키][api-keys] | `createApiKey` `listApiKeys` `revokeApiKey` |
| 계정 연동 | 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [모든 동작][all-actions], [MCP 서버의 내 계정][my-mcp] | `startSlackLink` `slackLinkCallback` `startGitHubLink` `githubLinkCallback` `listLinkedAccounts` `unlinkAccount` `listPersonalMcpConnections` `putPersonalMcpBearerToken` `startPersonalMcpOAuth` `completePersonalMcpOAuth` `refreshPersonalMcpTools` `turnOnPersonalMcpTools` `disconnectPersonalMcpConnection` |
| 나에게 온 알림 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | API | `listSystemNotices` `markSystemNoticesRead` |

## 워크스페이스

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 워크스페이스 보기 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [모든 동작][all-actions], API | `getMemberPhoto` `listTeams` `listMyTeams` `getTeam` `getGitHubSettings` `getMemoryCeiling` `listConnectionOptions` `listImagePackages` `getWorkspaceMcpServerIcon` `listWorkspaceAutoModeAllowRules` `listAchievementCategories` `listAchievementTypes` `listAchievementRules` `getAchievementJudge` `listSkills` |
| 워크스페이스 설정 변경 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], [외부 접속][network-access], [웹 읽기][web-reading], [기억][memory] | `renameWorkspace` `setWebFetchPreflight` `setWebSearch` `setPublicWebRead` `setNewAgentPackages` `setGitHubSetupSkipped` `setChannelReading` `setSharedChannels` `putMemoryCeiling` `addWorkspaceAutoModeAllowRule` `editWorkspaceAutoModeAllowRule` `deleteWorkspaceAutoModeAllowRule` |
| 워크스페이스 긴급 정지와 풀기 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions] | `emergencyStopWorkspace` `reenableWorkspace` |
| 감사 기록 목록과 내보내기 | | 예 | 예 | — | — | — | — | — | — | — | [감사 기록][audit-log], [모든 동작][all-actions] | `listAuditEvents` `countAuditEvents` `listAuditActors` |
| 감사 기록 표시 기간, 감사 보기의 Slack 원문 가림, 결과물 삭제 기간 | | 예 | — | — | — | — | — | — | — | — | [프라이머리 오너][primary-owner] | `setAuditRetention` `setAuditSlackText` `setOutputRetention` `countUnusedSessions` |
| 프라이머리 오너 넘기기 | | 예 | — | — | — | — | — | — | — | — | [프라이머리 오너][primary-owner] | `transferPrimaryOwner` |
| 감사 보기 대상 찾기 | | 예 | — | — | — | — | — | — | — | — | [감사 보기][audit-view] | `listAuditTargets` |
| 로그인 방법 보기 | | 예 | 예 | — | — | — | — | — | — | — | API | `listLoginProviders` `getLoginDirectory` `getLoginSettings` `discoverLoginProvider` |
| 로그인 방법 변경 | | 예 | — | — | — | — | — | — | — | — | [프라이머리 오너][primary-owner] | `createLoginProvider` `setLoginJoin` `updateLoginProvider` `refreshLoginProviderDiscovery` `setLoginProviderSecret` `startLoginProviderTest` `enableLoginProvider` `disableLoginProvider` `deleteLoginProvider` `createLoginDirectoryToken` `startLoginDirectoryConnect` `finishLoginDirectoryConnect` `confirmLoginDirectory` `disconnectLoginDirectory` `updateLoginSettings` |
| 설치 설정 관리 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], [로그인과 키의 최대 수명][credential-lifetimes] | `getCredentialLifetimes` `updateCredentialLifetimes` `previewCredentialLifetimeApply` `applyCredentialLifetimes` `getSlackSettings` `updateSlackSettings` `retrySlackEventsUpdates` `getGitHubWebhookSettings` `updateGitHubWebhookSettings` `retryGitHubWebhookUpdates` `getMonitoring` `connectMonitoring` `disconnectMonitoring` `testMonitoring` `connectEngineMonitoring` `disconnectEngineMonitoring` `testEngineMonitoring` `getInstallationConfig` `updateInstallationConfig` `listLostCheckpointNotices` `closeLostCheckpointNotices` `getInstallationStatus` `listConversationRuntimeTokens` `revokeConversationRuntimeToken` `deleteConversationRuntimeToken` |
| 모델 연결과 설정 내보내기·가져오기 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], API | `exportInstallationSettings` `countInstallationSettingsExport` `listInstallationSettingsTodo` `importInstallationSettings` `listSettingsConnections` `createSettingsConnection` `listSettingsModelPrices` `getSettingsConnectionImpact` `setSettingsConnectionCredential` `setSettingsConnectionModels` `setSettingsConnectionModelBilling` `discoverSettingsConnectionModels` `disableSettingsConnection` `enableSettingsConnection` `retrySettingsConnection` `listSettingsRepositories` `setSettingsRepositoryCredential` |
| 워크스페이스의 Slack 연결 | | 예 | 예 | — | — | — | — | — | — | — | [Slack][slack], API | `getSlackConfigToken` `putSlackConfigToken` `deleteSlackConfigToken` `getSlackOverduePurges` `listWorkspaceSlackApps` `recheckDeletedSlackApp` `getSlackSystemApp` `startSlackSystemAppInstall` `completeSlackSystemAppInstall` `disconnectSlackSystemApp` `testSlackSystemApp` |
| 워크스페이스의 GitHub 연결 | | 예 | 예 | — | — | — | — | — | — | — | [GitHub][github], API | `getWorkspaceGitHubApp` `putWorkspaceGitHubApp` `startGitHubAppManifest` `completeGitHubAppManifest` `startGitHubInstallation` `completeGitHubInstallation` `putWorkspaceGitHubAppWebhookSecret` `receiveWorkspaceGitHubAppWebhook` `deleteWorkspaceGitHubApp` `listWorkspaceGitHubApps` `addWorkspaceGitHubApp` `listGitHubRepositories` `updateGitHubRepository` `getGitHubRepositoryAppPins` `putGitHubRepositoryAppPin` `putGitHubSettings` `putGitHubOAuthClientSecret` `putGitHubUserLinkApp` |
| 워크스페이스의 MCP 서버 | | 예 | 예 | — | — | — | — | — | — | — | [MCP 서버][mcp-servers], API | `listWorkspaceMcpServers` `discoverWorkspaceMcpServer` `createWorkspaceMcpServer` `deleteWorkspaceMcpServer` `putWorkspaceMcpBearerToken` `putWorkspaceMcpServiceAccount` `listWorkspaceMcpFolders` `listWorkspaceMcpFolderChoices` `getWorkspaceMcpDefaultFolder` `putWorkspaceMcpDefaultFolder` `getWorkspaceMcpImpact` `putWorkspaceMcpOAuthClient` `startWorkspaceMcpOAuth` `completeWorkspaceMcpOAuth` `disconnectWorkspaceMcpServer` `connectWorkspaceMcpServer` `refreshWorkspaceMcpTools` `putWorkspaceMcpTools` `putWorkspaceMcpConnectionLayers` `putWorkspaceMcpAcceptedAuthKinds` |
| API 연결 관리 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], [비밀 값][secrets] | `createApiConnection` `putApiConnectionKey` `updateApiConnection` `deleteApiConnection` `listApiConnections` |
| 허용 주소 관리 | | 예 | 예 | — | — | — | — | — | — | — | [외부 접속][network-access] | `listEgressDestinations` `createEgressDestination` `deleteEgressDestination` `getEgressCa` `rotateEgressCa` `listEgressAllowRequests` `decideEgressAllowRequest` `returnOpenEgressAllowRequests` |
| 워크스페이스 전체의 접속 기록 | | 예 | 예 | — | — | — | — | — | — | — | [접속 기록][network-access], [비밀 값][secrets] | `listWorkspaceEgressAccesses` `listWorkspaceEgressRequests` `downloadWorkspaceEgressRequests` `listWorkspaceEgressLog` `listWorkspaceEgressDenials` |
| 스킬 등록과 승인 | | 예 | 예 | — | — | — | — | — | — | — | [스킬][skills], API | `registerSkill` `revertSkill` `getSkillVersionFiles` `reviewSkillVersion` `archiveSkillVersion` `putWorkspaceSkillAttachment` `deleteWorkspaceSkillAttachment` `listSkillRepositories` `registerSkillRepository` `getSkillRepository` `removeSkillRepository` `checkSkillRepository` `putSkillRepositoryRef` `setSkillRepositoryAccess` `putSkillRepositorySkillSwitch` `getSkillRepositoryUsage` |
| 성과 규칙 관리 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions] | `createAchievementCategory` `updateAchievementCategory` `archiveAchievementCategory` `createAchievementType` `updateAchievementType` `archiveAchievementType` `createAchievementRule` `createAchievementRuleVersion` `disableAchievementRule` `enableAchievementRule` `putAchievementJudge` |
| 패키지 보안 | | 예 | 예 | — | — | — | — | — | — | — | [웹 읽기][web-reading] | `listRepositoryUpdates` `getRepositoryUpdate` `startRepositoryUpdate` `listPackageAlerts` `resolvePackageAlert` `listPackageBlocks` `getPackageBlock` `listPackageInstalls` `getPackageInstall` `allowPackage` `endPackageAllowance` |

## 멤버와 팀

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 멤버 관리 | 다른 멤버 | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], [멤버와 팀][members] | `issuePasswordReset` `createInvite` `listInvites` `revokeInvite` `listMembers` `updateMember` `disableMember` `enableMember` `getMemberDeparture` `unblockMember` `confirmMemberTokenRevoked` `disableUser` `enableUser` `listFrozenSessions` `listMemberApiKeys` `revokeMemberApiKey` |
| 역할과 권한 바꾸기 | | 예 | 예 | — | — | — | — | — | — | — | [콘솔에서 바꾸기][permissions-console] | `getWorkspacePermissions` `previewWorkspacePermissions` `replaceWorkspacePermissions` `exportWorkspacePermissions` `getEffectivePermissions` |
| 팀 만들기와 삭제 | | 예 | 예 | — | — | — | — | — | — | — | [팀 관리하기][teams] | `createTeam` `deleteTeam` |
| 팀의 사람과 이름 관리 | 담당 팀 | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `updateTeam` `listTeamMemberCandidates` `addTeamMember` `removeTeamMember` `setTeamMemberRole` |
| 팀의 Slack 채널 정하기 | 담당 팀 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `searchTeamSlackChannels` `setTeamManagingChannel` |

## 에이전트

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 내가 쓰거나 맡은 에이전트 목록 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | API | `listAgents` `countAgents` `listAssignedAgents` `listShadowDayResults` `listRepositoryDockerNotices` `listAgentBudgetAlerts` `listTaskProposals` `getAssistant` |
| 다시 승인할 Slack 앱 목록 | | 예 | 예 | 예 | — | — | — | — | — | — | API | `listSlackAppApprovals` |
| 일을 맡길 수 있는 에이전트 목록 | | 예 | 예 | 예 | 예 | 예 | — | — | 예 | 예 | [API 가이드][common-rules], [게스트][guest-use], API | `listUsableAgents` |
| 에이전트 만들기 | 자기 팀 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions], [에이전트 만들기][create] | `createAgent` |
| 에이전트와 설정 보기 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [에이전트와의 관계][agent-relations], API | `getAgent` `getAgentBuiltinTools` `listAgentVersions` `listAgentSettingsHistory` `listAgentManagers` `listAgentAdditionalTeams` `getAgentManagingTeamReview` `listAgentSkills` `listAgentIdentities` `listSlackBindings` `getSlackAppManifest` `getSlackAppBots` `getSlackApp` `getSlackConversation` `getAgentProactive` `getAgentGitHub` `getAgentGitHubActivity` `listAgentWorkspaceMcpServers` `getAgentWebSearch` `getAgentChannelSearch` `getAgentPublicWebRead` `getAgentRoutineDigest` `listAgentAutoModeAllowRules` `listAgentAutoModeAllowRuleChanges` `listAgentEgressDestinations` `listAgentRoutines` `listAgentFollowUps` |
| 설정 바꾸기 | | 예 | 예 | 예 | — | — | — | — | — | — | [에이전트와의 관계][agent-relations], API | `updateAgent` `saveAgentSettings` `putAgentBuiltinTools` `activateAgent` `deleteAgent` `putAgentDmSettings` `getAgentMemoryAccess` `putAgentMemoryAccess` `putAgentSkillAttachment` `deleteAgentSkillAttachment` `getAgentCallerLimits` `putAgentCallerLimits` `setAgentProactive` `putAgentRoutineDigest` |
| 긴급 정지 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `previewAgentEmergencyStop` `emergencyStopAgent` |
| 긴급 정지 풀기 | | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `reenableAgent` |
| 에이전트 관리자 지정 | | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `listAgentManagerCandidates` `addAgentManager` `removeAgentManager` `removeAgentAdditionalTeam` |
| 담당 팀 바꾸기 | 자기 팀 | 예 | 예 | 예 | — | — | — | — | — | — | [담당 팀을 바꾸면][change-team] | `setAgentManagingTeam` `previewAgentManagingTeamChange` `reviewAgentManagingTeamChange` |
| 팀 추가하기 | | 예 | 예 | — | — | — | — | — | — | — | [에이전트 관리자][agent-administrators] | `addAgentAdditionalTeam` |
| 관리자 없는 에이전트의 관리자 지정 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions] | `listAgentsWithoutManager` `assignAgentManager` |
| 에이전트 사용 대상 관리 | | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `getAgentUsage` `putAgentUsage` |
| 에이전트 예산 보기 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `getAgentBudgetLimit` |
| 에이전트 예산 설정 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions], [예산과 사용량][usage-and-limits] | `putAgentBudgetLimit` `listAgentBudgets` |
| 에이전트 키 발급과 폐기 | 에이전트 키 | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions], [API 키][api-keys] | `createApiKey` `revokeApiKey` |
| 오너만 정하는 웹 검색, 공개 웹 읽기, 허용 규칙 | | 예 | 예 | — | — | — | — | — | — | — | [웹 읽기][web-reading], [허용 규칙][allow-rules], API | `putAgentWebSearch` `putAgentChannelSearch` `putAgentPublicWebRead` `addAgentAutoModeAllowRule` `editAgentAutoModeAllowRule` `deleteAgentAutoModeAllowRule` `setSlackConversationRollout` |
| 비서 켜기와 설정 | | 예 | 예 | — | — | — | — | — | — | — | [Werft 비서][assistant] | `turnOnAssistant` `updateAssistant` |

### 연결

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Slack 앱과 채널 연결 | 공개 채널 | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions], [Slack][slack], API | `createSlackApp` `putSlackAppBots` `recheckSlackAppEvents` `startSlackAppApproval` `startSlackInstall` `completeSlackInstall` `deleteSlackApp` `revokeAgentIdentity` `putSlackBinding` `patchSlackBinding` `removeSlackBinding` `emergencyStopSlackBinding` `searchSlackChannels` `getSlackInstructionsHead` |
| 연결된 채널의 이름 보기 | 공개 채널 | 예 | 예 | 예 | 예 | — | — | — | — | — | API | `lookupSlackChannels` |
| 연결 승인 | 비공개 채널 | — | — | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `approveSlackBinding` `rejectSlackBinding` |
| 채널 연결 다시 켜기 | 들어가 있지 않은 비공개 채널 | — | — | — | — | — | — | — | — | — | [모든 동작][all-actions] | `reenableSlackBinding` |
| 에이전트의 GitHub | | 예 | 예 | 예 | — | — | — | — | — | — | [GitHub][github], API | `listAgentGitHubRepositories` `pickAgentGitHubRepository` `putAgentGitHubSettings` `putAgentGitHubRepositoryAccess` `putAgentGitHubEnabled` |
| 에이전트의 MCP 서버 | | 예 | 예 | 예 | — | — | — | — | — | — | [MCP 서버][mcp-servers], API | `putAgentWorkspaceMcpServers` `putAgentWorkspaceMcpTools` `putAgentMcpToken` `putAgentMcpServiceAccount` `listAgentMcpFolders` `listAgentMcpFolderChoices` `getAgentMcpDefaultFolder` `putAgentMcpDefaultFolder` `getAgentMcpImpact` `startAgentMcpOAuth` `completeAgentMcpOAuth` `refreshAgentMcpTools` `disconnectAgentMcp` |
| 에이전트의 비밀 값 | | 예 | 예 | 예 | — | — | — | — | — | — | [비밀 값][secrets], API | `listAgentApiConnections` `createAgentApiConnection` `putAgentApiConnectionKey` `deleteAgentApiConnection` |
| 외부 접속 요청 | 막힌 주소 | 예 | 예 | 예 | — | — | — | — | — | — | [모든 동작][all-actions] | `createEgressAllowRequest` |

### 기록

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 외부 접속 기록과 요청 보기 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions], [접속 기록][network-access] | `listAgentEgressAccesses` `listAgentEgressRequests` `downloadAgentEgressRequests` `listAgentEgressLog` `listAgentEgressDenials` `listAgentEgressAllowRequests` |
| 판정 기록과 대화 처리 기록 보기 | 공개 채널 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `getSlackJudgments` `getAgentSpokeFirst` `listConversationTurns` `readConversationTurn` |
| 시킨 사람이 떠난 세션 보기 | | 예 | 예 | 예 | 예 | — | — | — | — | — | API | `listDepartedRequesterSessions` |
| 성과 검토 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `reviewAchievement` |

### 기억

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 저장 안 된 기억과 지난 판 | | 예 | 예 | 예 | — | — | — | — | — | — | [기억][memory], API | `listMemoryHarvestRefusals` `listMemoryHeldRevisions` `getMemoryHeldRevision` `getMemoryIndex` `eraseMemoryRevision` |
| 기억 파일 읽고 고치기 | "모두" 폴더의 파일 | 예 | 예 | 예 | — | — | — | — | — | — | [기억 파일][memory-files] | `getMemoryFile` `getMemoryFileChange` `revertMemoryFile` `editMemoryFile` `deleteMemoryFileLines` `getMemoryUnplacedFile` `moveMemoryFiles` `moveMemoryFilesBack` `deleteMemoryFiles` |
| 볼 수 있는 기억 파일의 목록 | | 예 | 예 | 예 | 예 | — | — | — | — | — | [기억 파일][memory-files], API | `listMemoryFiles` `listMemoryUnplacedFiles` `previewMemoryFiles` |
| 한 대화가 적은 기억 찾기 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [에이전트의 기억][conversation-memory], API | `listConversationMemory` |

### 루틴과 제안

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 루틴 만들기 | 공개 채널 | 예 | 예 | 예 | 예 | — | — | — | — | — | [루틴][routines] | `previewAgentRoutine` `createAgentRoutine` |
| 루틴 보기 | 다른 사람이 만든 루틴 | 예 | 예 | 예 | 예 | — | — | — | — | — | [에이전트와의 관계][agent-relations], API | `getRoutine` |
| 루틴 멈추기 | 다른 사람이 만든 루틴 | 예 | 예 | 예 | 예 | — | — | — | — | — | [루틴][routines] | `pauseRoutine` |
| 루틴 고치기, 지금 실행, 다시 켜기, 삭제 | 다른 사람이 만든 루틴 | 예 | 예 | 예 | — | — | — | — | — | — | [루틴][routines] | `resumeRoutine` `setRoutineChannels` `saveRoutineInstructions` `editRoutine` `runRoutine` `deleteRoutine` |
| 루틴 고치기, 지금 실행, 다시 켜기, 삭제 | 팀 멤버가 만든 루틴 | 예 | 예 | 예 | 예 | — | — | — | — | — | [루틴][routines] | `pauseRoutine` `resumeRoutine` `setRoutineChannels` `saveRoutineInstructions` `editRoutine` `runRoutine` `deleteRoutine` |
| 제안 시작하기와 넘기기 | 공개 채널의 제안 | 예 | 예 | 예 | 예 | — | — | — | — | — | [시작하거나 넘기기][proposals] | `startTaskProposal` `skipTaskProposal` |
| 대화가 정한 확인 취소하기 | 공개 채널 | 예 | 예 | 예 | 예 | — | — | — | — | — | [기다리기][waiting], API | `cancelAgentFollowUp` |
| 비서의 내 루틴 만들기, 고치기, 시작 | 자기 것 | 예 | 예 | 예 | 예 | 예 | — | — | — | — | [Werft 비서][assistant], [게스트][guest-use] | `createMyRoutine` `editMyRoutine` `startMyRoutine` |
| 비서의 내 루틴 보기, 멈춤, 삭제 | 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [Werft 비서][assistant], [게스트][guest-use] | `listMyRoutines` `pauseMyRoutine` `deleteMyRoutine` |

## 대화

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 에이전트와의 개인 대화 | 자기 것 | 예 | 예 | 예 | 예 | 예 | — | — | — | — | [개인 대화][dm], [게스트][guest-use] | `readDmAgent` `readDmTopic` `postDmMessage` `resendDmMirror` `moveDmMessage` `startDmTaskDraft` |
| 에이전트와의 개인 대화 목록. 게스트에게는 비어 있다 | 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [에이전트 멤버][agent-members], [게스트][guest-use], API | `listDmTopics` `readDmTalk` `listDmThreads` `listDmMessages` |
| 담당 팀과 에이전트의 대화 | 자기 것 | 예 | 예 | 예 | 예 | — | — | — | — | — | API | `readTeamTalk` `listTeamThreads` `postTeamTalkMessage` `startTeamTalkTaskDraft` |
| 다른 사람의 대화를 감사 보기로 읽기 | 다른 사람의 개인 대화 | 예 | — | — | — | — | — | — | — | — | [감사 보기][audit-view] | `auditReadConversation` |
| 숨긴 대화의 목록과 안내 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [숨기고 삭제할 수 있는 사람][hidden-who], API | `listHiddenConversations` `getConversationHiding` |
| 숨기거나 삭제하면 달라지는 것 미리 보기 | 담당 팀의 대화 | 예 | 예 | 예 | 예 | — | — | — | — | — | API | `previewConversationHiding` |
| 팀이 보는 대화 숨기기와 다시 보이기 | 담당 팀의 대화 | 예 | 예 | — | — | — | — | — | — | — | [숨기고 삭제할 수 있는 사람][hidden-who] | `hideConversation` `getHiddenConversation` `restoreHiddenConversation` |
| 대화 삭제와 삭제 취소 | 담당 팀의 대화 | 예 | 예 | — | — | — | — | — | — | — | [숨기고 삭제할 수 있는 사람][hidden-who] | `deleteConversation` `cancelConversationDeletion` |

## 세션

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 새 세션 시작 | | 예 | 예 | 예 | 예 | 예 | — | — | 예 | 예 | [에이전트와의 관계][agent-relations], [게스트][guest-use], [API 키][personal-keys] | `createSession` |
| 세션 목록 | | 예 | 예 | 예 | 예 | 예 | 예 | — | 예 | — | [API 키][api-keys] | `listSessions` |
| 콘솔의 첫 화면과 수신함 | | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [세션 시작하기][session-start], API | `countSessions` `readOverview` `listConversationReplies` `readTimeline` `streamConsoleEvents` `listAnswerablePendingRequests` `listWatches` |
| 메시지에 붙일 파일 올리기 | 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [파일 붙이기][attachments] | `uploadFile` |
| 관리용 세션 목록 보기 | | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions] | `listAdminSessions` |
| 사유를 적고 종료, 복구, 실행 막기 | 다른 사람이 혼자 보는 세션 | 예 | 예 | — | — | — | — | — | — | — | [공유 범위 밖의 세션][outside-share-scope], [모든 동작][all-actions] | `adminTerminateSession` `adminDecideSessionRecovery` `adminRevokeSessionExecution` `adminRestoreSessionExecution` |
| 사유를 적고 PR 닫기 | 요청한 사람이 떠나 멈춘 세션 | 예 | 예 | — | — | — | — | — | — | — | [공유 범위 밖의 세션][outside-share-scope], API | `adminCloseSessionPullRequests` |
| 공유 밖 세션의 감사 보기 | 다른 사람이 혼자 보는 세션 | 예 | — | — | — | — | — | — | — | — | [감사 보기][audit-view] | `auditReadSession` `auditReadSessionToolCalls` |

### 세션 보기

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 세션 읽기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [세션을 볼 수 있는 사람][session-viewers], [관계가 여는 것][view-relations], [API 키][personal-keys] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `getSessionUsage` `listSessionOutputs` `downloadSessionOutput` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` |
| 이어 할 때 가져갈 말 미리 읽기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | — | [이어 하기][carry], API | `previewSessionCarry` |
| 이어 할 때 가져갈 말 미리 읽기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | 예 | — | [이어 하기][carry], API | `previewSessionCarry` |
| 세션 읽기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | 예 | 예 | [관계가 여는 것][view-relations], [게스트][guest-use] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `listSessionOutputs` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` |
| 세션 읽기 | 다른 사람이 혼자 보는 세션 | — | — | — | — | — | — | — | — | — | [세션을 볼 수 있는 사람][session-viewers] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `getSessionUsage` `listSessionOutputs` `downloadSessionOutput` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` `previewSessionCarry` |
| 콘솔의 세션 화면 읽기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [관계가 여는 것][view-relations], API | `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `readSessionConversation` `listSessionTurnToolCalls` `getSessionGitHubAttribution` `listSessionGitHubRefusals` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listSessionRefusedAddresses` `listRoutineCards` `getWorkflowRun` |
| 콘솔의 세션 화면 읽기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | — | — | [관계가 여는 것][view-relations], API | `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `readSessionConversation` `listSessionTurnToolCalls` `getSessionGitHubAttribution` `listSessionGitHubRefusals` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listSessionRefusedAddresses` `listRoutineCards` `listSessionOwnAccountWork` |
| 콘솔의 세션 화면 읽기 | 다른 사람이 혼자 보는 세션 | — | — | — | — | — | — | — | — | — | [세션을 볼 수 있는 사람][session-viewers] | `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `readSessionConversation` `listSessionTurnToolCalls` `getSessionGitHubAttribution` `listSessionGitHubRefusals` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listSessionRefusedAddresses` `listRoutineCards` `getWorkflowRun` |
| 세션 읽기 | 보기만 하는 세션 | 예 | 예 | 예 | 예 | 예 | 예 | — | 예 | — | [공유 범위][share-scopes], [게스트][guest-use], [API 키][personal-keys] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `listSessionOutputs` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` `previewSessionCarry` |
| 콘솔의 세션 화면 읽기 | 보기만 하는 세션 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [공유 범위][share-scopes], API | `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `listSessionTurnToolCalls` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listRoutineCards` `listSessionOwnAccountWork` |
| 세션 읽기 | 들어가 있는 비공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | — | — | [공유 범위][share-scopes], [게스트][guest-use] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `listSessionOutputs` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` `previewSessionCarry` `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `readSessionConversation` `listSessionTurnToolCalls` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listRoutineCards` `listSessionOwnAccountWork` |
| 세션 읽기 | 들어가 있지 않은 비공개 채널의 세션 | — | — | — | — | — | — | — | — | — | [공유 범위][share-scopes] | `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `getSessionUsage` `listSessionOutputs` `downloadSessionOutput` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` `previewSessionCarry` `getSessionShare` `listSessionCheckpoints` `listSessionHandoffs` `readSessionConversation` `listSessionTurnToolCalls` `getSessionGitHubAttribution` `listSessionGitHubRefusals` `listSessionOutcomes` `listSessionAchievements` `listSessionRestarts` `listSessionRefusedAddresses` `listRoutineCards` `getWorkflowRun` `listSessionLaunchRecords` `listSessionEgressAccesses` `listSessionEgressDenials` |
| 세션의 비용 보기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [세션의 비용][session-cost] | `getSessionUsage` |
| 실행 기록과 접속 기록 보기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `listSessionLaunchRecords` `listSessionEgressAccesses` `listSessionEgressDenials` |

### 세션에서 하는 일

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 글 보내기, 도는 턴 중단 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [세션을 본 사람이 할 수 있는 일][session-acts], [API 키][personal-keys] | `appendSessionMessage` `continueSessionTurn` `interruptSession` |
| 글 보내기, 도는 턴 중단 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | 예 | 예 | [세션을 본 사람이 할 수 있는 일][session-acts], [게스트][guest-use] | `appendSessionMessage` `interruptSession` |
| 글 보내기, 도는 턴 중단 | 다른 사람이 혼자 보는 세션 | — | — | — | — | — | — | — | — | — | [세션을 볼 수 있는 사람][session-viewers] | `appendSessionMessage` `continueSessionTurn` `interruptSession` |
| 일시 정지, 재개, 종료, 닫기, 다시 시작 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [세션을 본 사람이 할 수 있는 일][session-acts], [API 키][personal-keys] | `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` |
| 일시 정지, 재개, 종료, 닫기, 다시 시작 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [관계가 여는 것][view-relations] | `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` |
| 일시 정지, 재개, 종료, 닫기, 다시 시작 | 다른 사람이 혼자 보는 세션 | — | — | — | — | — | — | — | — | — | [세션을 볼 수 있는 사람][session-viewers] | `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` |
| 복구(결과를 모르는 턴 포기) | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [세션을 본 사람이 할 수 있는 일][session-acts], [API 키][personal-keys] | `decideSessionRecovery` |
| 제목 바꾸기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts], [이름 바꾸기][rename] | `updateSession` |
| 제목 바꾸기 | 공개 채널의 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions], [이름 바꾸기][rename] | `updateSession` |
| 공유 바꾸기 | 담당 팀이 보는 세션 | — | — | — | — | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts] | `setSessionShare` `getSessionShareAccess` |
| 공유 바꾸기 | 에이전트 키가 시작한 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts] | `setSessionShare` `getSessionShareAccess` |
| 새 세션에서 이어 하기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | — | [이어 하기][carry] | `carrySession` |
| 승인 요청과 질문에 답하기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [승인 요청에 답할 수 있는 사람][approvals] | `answerPendingRequest` |
| 승인 요청과 질문에 답하기 | 보기만 하는 세션 | 예 | 예 | 예 | — | — | — | — | — | — | [승인 요청에 답할 수 있는 사람][approvals], [공유 범위][share-scopes] | `answerPendingRequest` |
| 승인 요청과 질문에 답하기 | 다른 사람이 혼자 보는 세션 | — | — | — | — | — | — | — | — | — | [승인 요청에 답할 수 있는 사람][approvals] | `answerPendingRequest` |
| 글 보내기, 제어, 제목과 공유 바꾸기 | 보기만 하는 세션 | — | — | — | — | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts] | `appendSessionMessage` `interruptSession` `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` `decideSessionRecovery` `updateSession` `setSessionShare` |
| 새 세션에서 이어 하기 | 보기만 하는 세션 | 예 | 예 | 예 | 예 | 예 | — | — | 예 | — | [세션을 본 사람이 할 수 있는 일][session-acts], [이어 하기][carry], [게스트][guest-use] | `carrySession` |
| PR 열기, 고치기, 코멘트 | 보기만 하는 세션 | — | — | — | — | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts], [API 키][personal-keys] | `openPullRequest` `updatePullRequest` `commentPullRequest` |
| 글 보내기와 제어 | 들어가 있는 비공개 채널의 세션 | 예 | 예 | 예 | 예 | 예 | — | — | — | — | [관계가 여는 것][view-relations], [게스트][guest-use] | `appendSessionMessage` `interruptSession` `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` |
| 승인 요청과 질문에 답하기 | 들어가 있는 비공개 채널의 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [승인 요청에 답할 수 있는 사람][approvals] | `answerPendingRequest` |
| 세션에서 하는 모든 일 | 들어가 있지 않은 비공개 채널의 세션 | — | — | — | — | — | — | — | — | — | [공유 범위][share-scopes], [승인 요청에 답할 수 있는 사람][approvals] | `appendSessionMessage` `interruptSession` `pauseSession` `resumeSession` `terminateSession` `closeSession` `restartSession` `decideSessionRecovery` `updateSession` `setSessionShare` `carrySession` `answerPendingRequest` `openPullRequest` `updatePullRequest` `commentPullRequest` `continueSession` `endSessionPush` `dispatchWorkflow` `rerunWorkflow` `submitPullRequestReview` |
| PR 열기와 코멘트 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | 예 | 예 | [API 키][personal-keys], [일반 세션의 승인][tool-permissions] | `openPullRequest` `updatePullRequest` `commentPullRequest` |
| 콘솔에서 이어 쓰기, GitHub 작업 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [세션을 본 사람이 할 수 있는 일][session-acts], API | `continueSession` `endSessionPush` `rearmSessionWait` `dispatchWorkflow` `rerunWorkflow` `submitPullRequestReview` |
| 성과 다시 판정하기 | 담당 팀이 보는 세션 | 예 | 예 | — | — | — | — | — | — | — | [성과][achievements] | `rejudgeSession` |
| 루틴 카드의 단추 누르기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [루틴][routines], API | `pressRoutineCard` |
| 기다리기 끄기 | 담당 팀이 보는 세션 | 예 | 예 | 예 | 예 | — | — | — | — | — | [기다리기][waiting] | `cancelWait` |
| 나에게 온 표시를 봤다고 하거나 답하기 | 다른 사람의 것 | — | — | — | — | — | — | — | — | — | API | `markWaitSeen` `markSessionEndingSeen` `answerAccountAsk` |

## 사용량

| 하는 일 | 대상 | 프라이머리 | 오너 | 관리자 | 팀 멤버 | 멤버 | 게스트 | 로그인 안 함 | 개인 키 | 에이전트 키 | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 사용량 보기 | 자기 사용량 | 예 | 예 | 예 | 예 | 예 | 예 | — | — | — | [예산과 사용량][usage-and-limits] | `getInstallationLimits` `getUsageSummary` `getUsageOutcomes` `getUsageAchievements` `getUsageSeries` `getUsageBreakdown` `getUsageAgentCosts` `getUsageTools` `getUsageToolCalls` `getUsageSessions` `getModelCallSummary` `getModelCallDuration` `getModelCallConnections` `getModelCallBusy` `findModelCalls` `downloadModelCalls` `listModelCalls` |
| 사용량 보기 | 에이전트 하나 | 예 | 예 | 예 | 예 | — | — | — | — | — | [모든 동작][all-actions] | `getUsageSummary` |
| 사용량 보기 | 워크스페이스 전체 | 예 | 예 | — | — | — | — | — | — | — | [모든 동작][all-actions] | `getInstallationLimits` `getExecutionQueueFlow` `getUsageSummary` `getUsageSeries` `getUsageBreakdown` `getUsageTools` `getUsagePeople` `getUsageSeatTime` |
| 모델 호출 하나 보기 | 에이전트의 공개 채널 | 예 | 예 | 예 | 예 | — | — | — | — | — | [예산과 사용량][usage-and-limits] | `getModelCall` |

## 키의 scope

위의 두 키 칸은 scope를 모두 가진 키다. 아래는 scope를 하나만 가진 개인 키가 담당 팀이 보는 세션에 하는 일이다.

| 하는 일 | 대상 | read | write | control | approve | recover | 출처 | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 키 확인하기 | | 예 | — | — | — | — | API | `getApiRoot` `getAuthMe` |
| 세션, 턴, 이벤트, 사용량, 영수증 읽기 | 담당 팀이 보는 세션 | 예 | — | — | — | — | [API 키][personal-keys] | `listSessions` `getSession` `listSessionTurns` `getSessionTurn` `listSessionPushes` `listPullRequests` `getSessionUsage` `listSessionOutputs` `downloadSessionFile` `listCarriedTurns` `streamSessionEvents` `listPendingRequests` `getReceipt` `previewSessionCarry` |
| 세션 생성, 메시지 전송 | 담당 팀이 보는 세션 | — | 예 | — | — | — | [API 키][personal-keys] | `createSession` `appendSessionMessage` |
| 중단, 일시 정지, 재개, 닫기, 종료 | 담당 팀이 보는 세션 | — | — | 예 | — | — | [API 키][personal-keys] | `interruptSession` `pauseSession` `resumeSession` `closeSession` `terminateSession` |
| 그만두는 복구 결정(`abandon`) | 담당 팀이 보는 세션 | — | 예 | — | — | 예 | API | `decideSessionRecovery` |
| 그 밖의 복구 결정 | 담당 팀이 보는 세션을 닫는 결정 | — | — | — | — | 예 | [API 키][personal-keys], API | `decideSessionRecovery` |
| 다른 사람의 세션에서 PR 열기, 고치기, 코멘트 | 담당 팀이 보는 세션 | — | 예 | — | 예 | — | [API 키][personal-keys], [PR 열기][push-records] | `openPullRequest` `updatePullRequest` `commentPullRequest` |

[common-rules]: ../../apps/docs/content/docs/reference/api-guide.mdx#common-rules
[attachments]: ../../apps/docs/content/docs/reference/api-guide.mdx#attachments
[recover]: ../../apps/docs/content/docs/run-server/self-hosting/recover.mdx
[accepting-an-invite]: ../../apps/docs/content/docs/members.mdx#accepting-an-invite
[members]: ../../apps/docs/content/docs/members.mdx#offboarding
[teams]: ../../apps/docs/content/docs/members.mdx#teams
[api-keys]: ../../apps/docs/content/docs/api-keys.mdx
[personal-keys]: ../../apps/docs/content/docs/api-keys.mdx#personal-keys
[issue-an-api-key]: ../../apps/docs/content/docs/api-keys.mdx#issue-an-api-key
[credential-lifetimes]: ../../apps/docs/content/docs/api-keys.mdx#credential-lifetimes
[push-records]: ../../apps/docs/content/docs/integrations/github-work.mdx#push-records
[login-sessions]: ../../apps/docs/content/docs/my-account.mdx#login-sessions
[name-and-photo]: ../../apps/docs/content/docs/my-account.mdx#name-and-photo
[my-mcp]: ../../apps/docs/content/docs/my-account.mdx#mcp
[all-actions]: ../../apps/docs/content/docs/roles-and-permissions.mdx#all-actions
[primary-owner]: ../../apps/docs/content/docs/roles-and-permissions.mdx#primary-owner
[agent-relations]: ../../apps/docs/content/docs/roles-and-permissions.mdx#agent-relations
[session-viewers]: ../../apps/docs/content/docs/roles-and-permissions.mdx#session-viewers
[session-acts]: ../../apps/docs/content/docs/roles-and-permissions.mdx#session-acts
[approvals]: ../../apps/docs/content/docs/roles-and-permissions.mdx#approvals
[permissions-console]: ../../apps/docs/content/docs/roles-and-permissions.mdx
[audit-log]: ../../apps/docs/content/docs/audit.mdx#audit-log
[audit-view]: ../../apps/docs/content/docs/audit.mdx#audit-view
[outside-share-scope]: ../../apps/docs/content/docs/audit.mdx#outside-share-scope
[hidden-who]: ../../apps/docs/content/docs/hidden-conversations.mdx#who
[conversation-memory]: ../../apps/docs/content/docs/hidden-conversations.mdx#memory
[usage-and-limits]: ../../apps/docs/content/docs/usage-and-limits.mdx
[achievements]: ../../apps/docs/content/docs/achievements.mdx
[agent-administrators]: ../../apps/docs/content/docs/agents/managers.mdx#agent-administrators
[agent-members]: ../../apps/docs/content/docs/agents/managers.mdx
[change-team]: ../../apps/docs/content/docs/agents/managers.mdx#change-team
[assistant]: ../../apps/docs/content/docs/agents/assistant.mdx
[create]: ../../apps/docs/content/docs/agents/create.mdx
[dm]: ../../apps/docs/content/docs/agents/dm.mdx
[mcp-servers]: ../../apps/docs/content/docs/agents/mcp-servers.mdx
[memory]: ../../apps/docs/content/docs/agents/memory.mdx
[memory-files]: ../../apps/docs/content/docs/agents/memory.mdx#memory-files
[network-access]: ../../apps/docs/content/docs/agents/network-access.mdx
[allow-rules]: ../../apps/docs/content/docs/agents/permissions.mdx#allow-rules
[tool-permissions]: ../../apps/docs/content/docs/agents/permissions.mdx#approval-only-a-person-answers
[secrets]: ../../apps/docs/content/docs/agents/secrets.mdx
[skills]: ../../apps/docs/content/docs/agents/skills.mdx
[web-reading]: ../../apps/docs/content/docs/agents/web-reading.mdx
[proposals]: ../../apps/docs/content/docs/autonomy/proposals.mdx#start
[routines]: ../../apps/docs/content/docs/autonomy/routines.mdx
[waiting]: ../../apps/docs/content/docs/autonomy/waiting-and-handoffs.mdx
[github]: ../../apps/docs/content/docs/integrations/github.mdx
[slack]: ../../apps/docs/content/docs/integrations/slack.mdx
[guest-use]: ../../apps/docs/content/docs/integrations/slack.mdx#guest-use
[rename]: ../../apps/docs/content/docs/sessions/lifecycle.mdx#rename
[carry]: ../../apps/docs/content/docs/sessions/lifecycle.mdx
[session-start]: ../../apps/docs/content/docs/sessions/start.mdx
[share-scopes]: ../../apps/docs/content/docs/sessions/start.mdx#공유-범위
[view-relations]: view-permissions.md#에이전트와의-관계가-여는-것
[session-cost]: view-permissions.md#세션의-비용은-누가-보나
