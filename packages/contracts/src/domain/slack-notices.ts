import type { UserLocale } from "../access-control/auth.ts";
import type {
  AuthorizationDecision,
  AuthorizationReason,
} from "../access-control/authorization-requests.ts";
import type { SlackSurfaceAction } from "../agents/surfaces.ts";
import {
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_WORKER_GONE_REASON,
} from "../worker-protocol/turn-reasons.ts";
import {
  type NamedAdmins,
  namedAdminsText,
  withNamedAdmins,
} from "./budget.ts";
import { AGENT_BUDGET_NOTICE_MESSAGES } from "./slack-budget-notices.ts";
import { SLACK_CODE_CHANNEL_NOTICES } from "./slack-code-channel-notices.ts";
import { SLACK_THREAD_NOTICES } from "./slack-thread-notices.ts";

// What the person a Slack decision refused sees, only them and once per
// thread. Product copy: plain words, no internal module names.
const SLACK_NOTICE_MESSAGES_KO = {
  connect: "웹에서 Slack 계정을 연결해 주세요",
  noRequestRight: "이 채널에서 이 에이전트에게 요청할 권한이 없어요",
  noApproveRight: "이 요청을 승인할 권한이 없어요",
  memberApprovalOnly:
    "이 승인은 구성원만 할 수 있어요. 구성원에게 부탁해 주세요.",
  restrictedByAdmin:
    "워크스페이스 어드민이 이 일을 할 권한을 제한했어요. 필요하면 어드민에게 문의하세요",
  guestDisabled: "이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않아요",
  membersOnly: "이 에이전트는 이 워크스페이스 구성원만 쓸 수 있어요",
  outOfShare:
    "이 세션은 공유 범위 밖이라 요청할 수 없어요. 세션을 시작한 사람에게 공유를 요청하세요",
  credentialUnbound:
    "연결 설정이 바뀌어 시작하지 못했어요. 에이전트 관리자에게 문의하세요",
  failed: "지금은 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요",
  continueEdited:
    "원래 글이 바뀌어 이어서 할 수 없어요. 필요한 내용을 새로 적어 주세요.",
  continueDeleted:
    "원래 글이 지워져 이어서 할 수 없어요. 필요한 내용을 새로 적어 주세요.",
  capacityWait: "서버에 빈 곳을 기다리는 중이에요. 빈 곳이 나면 바로 시작해요",
  // A notify_only thread's one start line, never edited.
  workStarted: "작업을 시작했어요",
  // A person needed where no card asks: a request the thread
  // shows no card for, and a recovery decision.
  needsPersonInput: "답이 필요한 요청이 있어요. 세션에서 답해 주세요",
  needsPersonRecovery:
    "작업을 이어 가려면 사람의 결정이 필요해요. 세션에서 정해 주세요",
  noCapacity: "지금 자리가 없어 시작하지 못했어요. 잠시 뒤 다시 요청해 주세요",
  noCapacityPaused:
    "자리가 없어 다시 시작하지 못했어요. 세션은 일시 정지 상태로 두었으니 잠시 뒤 다시 시작해 주세요",
  // A turn its tool call limit ended; the session takes the next reply.
  toolCallLimit:
    "도구를 너무 많이 불러 이번 턴을 멈췄어요. 이어서 하려면 답글을 주세요",
  // A turn that went too long with no activity; the session takes the next reply.
  turnStalled:
    "이번 턴은 오래 아무 진행이 없어 멈췄어요. 이어서 하려면 답글을 주세요",
  ownershipLost:
    "작업이 중간에 끊겼어요. 서버 연결이 잠시 끊겼어요. 마지막 저장 지점 뒤에 한 일은 확인이 필요해요.",
  ownershipLostContinue: "이어서 하기",
  ownershipLostContinued: "마지막 저장 지점에서 이어서 하고 있어요",
  // A turn whose worker went away. The owner fixed these two lines as
  // written (spec-no-deploy-p2a.md, "P2b에서 쓸 것"): they keep their own
  // sentence ending, unlike the lines around them.
  workerGone: "하던 턴이 끊겼습니다.",
  workerGoneNote: "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
  // A turn its worker ended because the object store stayed unreachable.
  // The bracketed word is `ownershipLostContinue`, the button under it.
  storageUnavailable:
    "저장 서버에 닿지 못해 이번 요청을 끝내지 못했어요. 이 요청에서 바뀐 파일은 저장되지 않았어요. [이어서 하기]를 누르면 이 요청부터 다시 해요.",
  // A cut-off turn the platform runs again by itself, said once per request,
  // and the last such run that did not get it going. Drafts in the same
  // sentence ending as workerGone, until the owner fixes them.
  cutTurnRetrying: "하던 턴이 끊겨 다시 시도합니다.",
  cutTurnGaveUp: "하던 턴이 끊겨 다시 시도했지만 이어 가지 못했습니다.",
  // Whose routine's run was cut off, after the routine's name.
  cutRoutineOfGuest: "게스트가 마지막으로 저장한 루틴의 작업이에요",
  cutRoutineUnconfirmed:
    "구성원으로 확인되지 않은 사람이 마지막으로 저장한 루틴의 작업이에요",
  // A session that stopped before it answered: the thread's next message
  // starts it over, and its first answer opens with what became of the earlier
  // attempt.
  startFresh:
    "답하기 전에 작업이 끊겼어요. 이 스레드에 이어서 말하면 새로 시작해요.",
  startedFresh:
    "앞의 시도는 답하기 전에 끊겼어요. 이 스레드를 읽고 새로 시작했어요.",
  startedFreshOutsideUnknown: "바깥에 한 일이 있는지는 확인하지 못했어요.",
  // Whoever presses the button an earlier release put on that notice.
  startFreshPressed: "이 스레드에 이어서 말하면 새로 시작해요",
  startFreshGoneOn: "이 작업은 이미 이어졌어요",
  startFreshEnded: "이 작업은 이미 끝났어요",
  repositoryRequired:
    "이 에이전트가 쓸 수 있는 저장소가 없거나(저장소를 고르지 않았거나, 카탈로그에서 빠졌거나, 워크스페이스 상한이 허용하지 않아요) 에이전트의 GitHub 설정을 읽을 수 없어 시작하지 못했어요. 에이전트 관리자가 웹 콘솔에서 GitHub 설정을 확인하고, 저장소가 필요하면 골라 저장해야 해요",
  // The thread's connect card for a start a missing GitHub piece refused:
  // what is missing, who can connect it, and to mention again after, over
  // the [connectInConsole] button. The unknown one says the line above.
  githubAppMissing:
    "PR을 열려면 이 저장소에 GitHub App이 필요해요. 연결은 워크스페이스 어드민이 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
  githubRepositoryNotChosen:
    "이 에이전트가 쓸 저장소가 아직 골라지지 않았어요. 저장소는 에이전트 관리자가 고를 수 있어요. 연결한 뒤 다시 불러 주세요.",
  githubSetupUnknown:
    "이 에이전트가 쓸 수 있는 저장소가 없거나(저장소를 고르지 않았거나, 카탈로그에서 빠졌거나, 워크스페이스 상한이 허용하지 않아요) 에이전트의 GitHub 설정을 읽을 수 없어 시작하지 못했어요. 연결은 워크스페이스 어드민이나 에이전트 관리자가 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
  connectInConsole: "콘솔에서 연결",
  releaseUnavailable:
    "이 에이전트가 쓰는 모델 연결이 꺼졌거나 그 모델이 연결 목록에서 빠져 시작하지 못했어요. 에이전트 관리자가 웹 콘솔의 에이전트 설정에서 쓸 수 있는 연결과 모델을 골라 저장해야 해요",
  releaseUnreadable:
    "에이전트의 지금 설정을 이 판이 읽지 못해 시작하지 못했어요. 워크스페이스 어드민이 새 판으로 올리거나, 에이전트 관리자가 웹 콘솔의 변경 이력에서 다른 설정을 써야 해요",
  noActiveRelease:
    "이 에이전트는 아직 게시되지 않았어요. 웹 콘솔에서 미리 써 본 뒤 게시하면 Slack에서 쓸 수 있어요",
  // A mention the agent does not hear (handling table rows 1 and 7, and
  // section 10's agent stops), once a day per person in the channel.
  channelOff: "이 채널에서는 꺼져 있어요",
  // A person's DM to an agent with one-to-one conversations off, once a day
  // per person; also a DM turn's thread that the turning off ended unanswered.
  dmOff: "이 에이전트는 지금 개인 대화를 받지 않아요",
  // Also a DM's, once a day per person and pause.
  agentInactive:
    "이 에이전트는 지금 멈춰 있어요. 에이전트 관리자에게 문의하고, 다시 켜진 뒤에 다시 말해 주세요",
  agentDeleted: "이 에이전트는 삭제됐어요. 이 작업은 시작할 수 없어요.",
  // A mention while the agent's whole workspace is emergency-stopped.
  workspaceStopped:
    "워크스페이스 어드민이 이 워크스페이스를 긴급 정지했어요. 다시 켤 때까지 새 요청을 받지 않아요. 워크스페이스 어드민에게 문의하세요",
  // A mention in a channel the agent has no binding for, once a day per
  // person in the channel; only that person sees it.
  channelUnbound:
    "이 채널은 아직 이 에이전트에 연결되지 않았어요. 워크스페이스 어드민에게 에이전트의 Slack 탭에서 이 채널을 연결해 달라고 요청하세요",
  pendingApproval:
    "이 채널은 승인을 기다리고 있어요. 이 에이전트의 관리자가 웹 콘솔의 Slack 탭에서 승인하면 답해요.",
  callerLimitedRepository:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없어요",
  callerLimitedCredential:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없어요",
  callerLimitedMcpServer:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없어요",
  callerLimitedTool:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없어요",
  ...SLACK_THREAD_NOTICES.ko,
  ...SLACK_CODE_CHANNEL_NOTICES.ko,
  taskCloseNotPermitted: "이 작업을 닫을 권한이 없어요",
  // A press whose value is not of the message pressed (surface_mismatch).
  pressMismatch: "이 메시지에서는 그 요청을 처리할 수 없어요",
  // The admins let no agent answer in channels other organizations share.
  sharedChannelOff:
    "이 채널에서는 답하지 않도록 설정되어 있어요. 저와의 1:1 대화에서 말씀해 주세요.",
  // The same refusal on a card that cannot be tied to its message: posted
  // by an earlier version, or its post never came back.
  pressEarlierCard:
    "이 카드는 이전 판에서 올라와 처리할 수 없어요. 웹 콘솔에서 답하거나 새 요청을 기다려 주세요",
  // A question pressed in a DM, of a session more than its person sees.
  sharedAnswerOnWeb:
    "이 세션은 다른 사람도 볼 수 있어 DM에서는 답을 받지 않아요. 웹에서 답해 주세요",
  // A DM thread whose next message opens another session: with the session
  // before it, for who may read that one, and without.
  threadMovedOn:
    "이 대화는 새 세션에서 이어 가요. 앞 대화는 웹의 이전 세션에 있어요.",
  threadMovedOnAlone: "이 대화는 새 세션에서 이어 가요.",
  // A channel thread whose work goes on without it. Said to all: it tells
  // neither why nor who.
  threadEndedHere:
    "이 대화는 여기서 끝났어요. 다시 부르면 새 세션으로 시작해요.",
  // A thread that does not show all its work says. Said to all, as above.
  continuesOnWeb: "이 작업은 웹에서 이어서 볼 수 있어요.",
  // An allow-with-instruction button on a card posted before it was retired.
  noteRetired:
    "지시와 함께 허용은 더 이상 제공하지 않아요. 카드의 허용이나 거부를 눌러 주세요",
  // A budget account's refusal, never the session's own limit: whose
  // monthly limit it is, as the ledger charged the call.
  budgetAccountUser:
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요",
  budgetAccountTeam:
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  budgetAccountAgent:
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ...AGENT_BUDGET_NOTICE_MESSAGES.ko,
  // The call's model has no known price, or a call of the account (with
  // none, the agent's) this month had a cost that could not be counted: no
  // limit lifts that.
  unknownPriceTokens:
    "비용을 셀 수 없어 모델을 부르지 않았어요. 요청한 모델의 단가를 모르거나, 이번 달 이 예산에 비용을 셀 수 없는 호출이 있었기 때문이에요. 앞의 경우는 단가를 아는 모델로 바꾸거나 워크스페이스 어드민에게 문의해 주세요. 뒤의 경우는 다음 달 1일(UTC)에 풀려요",
  // The account's limit refused it too: raising the limit alone does not
  // lift it.
  budgetAccountUserAndUnknownPrice:
    "요청한 사람의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀려요. 단가를 모르는 모델이면 단가를 아는 모델로 바꿔 주세요",
  budgetAccountTeamAndUnknownPrice:
    "에이전트 팀의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀리고, 예산 한도는 그 전에 워크스페이스 어드민이 올릴 수 있어요. 단가를 모르는 모델이면 단가를 아는 모델로 바꾸거나 워크스페이스 어드민에게 문의해 주세요",
  budgetAccountAgentAndUnknownPrice:
    "에이전트의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀리고, 예산 한도는 그 전에 워크스페이스 어드민이 올릴 수 있어요. 단가를 모르는 모델이면 단가를 아는 모델로 바꾸거나 워크스페이스 어드민에게 문의해 주세요",
  // A session calls no model of unknown price, and none after an answer
  // named one: no month ends it and no limit lifts it.
  sessionLimitUnknownPrice:
    "비용을 셀 수 없어 모델을 부르지 않았어요. 요청한 모델에 이 호출에 맞는 단가가 없거나, 이 작업의 앞선 호출 중 비용을 셀 수 없는 호출이 있었기 때문이에요(앞선 호출 때문이면 이 작업에서는 모델을 더 부르지 않아요). 단가를 아는 모델로 새 작업을 맡기거나 워크스페이스 어드민에게 문의해 주세요",
  sessionLimitSpend:
    "이번 호출의 예상 사용량을 더하면 이 세션의 비용 또는 토큰 한도에 닿아 모델을 부르지 못했어요. 워크스페이스 어드민이 세션 규칙에서 닿은 한도를 모두('세션 하나의 비용 최대치', '세션 하나의 토큰 최대치' 가운데 하나나 둘 다) 올리면 풀려요",
  // A task a conversation turn would start. The three refusals
  // go to the requester alone and name no permission; the rest are the
  // thread's.
  taskConnect: "작업을 시작하려면 웹 콘솔에서 Slack 계정을 연결해 주세요.",
  taskChannel: "이 채널에서는 작업을 시작할 수 없어요",
  taskNoRight: "이 요청으로는 작업을 시작할 권한이 없어요",
  taskFailed: "작업을 시작하지 못했어요.",
  // Replies that waited too long on a task still opening. {people} are their
  // writers' mentions.
  replyUndelivered: "{people} 메시지를 전달하지 못했어요. 다시 보내 주세요.",
  // A mention in a task's thread while the task wraps up (closing): taken
  // up once it is done, said once per closing.
  taskClosingWait: "작업을 마무리하고 있어요. 끝나면 이 글에 이어서 답할게요.",
  // A mention in the thread of work that ended by itself, where the
  // installation keeps ended work's threads.
  workEnded: "이 스레드의 작업은 끝났습니다. 새 스레드에서 불러 주세요",
  // A post in the thread of work that is stopped or paused (admission): no
  // turn is made of it. Said in the thread once a stop for an unmentioned
  // reply, and to whoever mentioned the agent alone when the mention does
  // not resume the work. A pause says why and where it is lifted, by its
  // pause_reason. None is said while an emergency stop holds in the channel,
  // so the emergency stop's line is read once the channel is on again; none
  // is said for a post already deleted either.
  workStopped:
    "이 작업은 멈춰 있어요. 이어서 하려면 저를 멘션하거나 웹에서 다시 시작하세요.",
  workPaused:
    "이 작업은 일시 정지되어 있어요. 웹의 세션에서 다시 시작해야 이어져요. 멘션으로는 풀리지 않아요.",
  workPausedAwaitingInput:
    "이 작업은 답을 기다리다 일시 정지됐어요. 웹의 세션에서 요청에 답하면 이어져요. 멘션으로는 풀리지 않아요.",
  workPausedInputHeld:
    "이 메시지를 받아 뒀어요. 이 작업은 답을 기다리다 일시 정지돼 있어요. 웹의 세션에서 요청에 답하면 그 답부터 반영하고, 이 메시지를 이어서 처리해요.",
  // The channel's one line when an admin emergency-stops the agent there.
  emergencyStop: "에이전트 관리자나 어드민이 이 에이전트를 멈췄어요",
  workPausedEmergencyStop:
    "에이전트 관리자나 어드민이 이 채널의 에이전트를 멈췄을 때 이 작업도 일시 정지됐어요. 웹의 세션에서 다시 시작해야 이어져요. 멘션으로는 풀리지 않아요.",
  // Paused for heavy token use: a person's mention carries it on, unless its
  // spend is past the session's limits; then whoever mentioned it first in
  // that pause is told why, alone.
  workPausedHeavyTokenUse: "토큰을 많이 썼어요. 계속하려면 한 줄 남겨 주세요",
  workPausedOverBudget:
    "어드민이 정한 이 작업의 한도에 닿아 이어 갈 수 없어요. 어드민에게 한도를 올려 달라고 해 주세요.",
  taskRepository:
    "고른 저장소는 이 에이전트가 쓸 수 없어서 작업을 시작하지 않았어요",
  // A message a conversation turn hands to an open task. The two
  // refusals go to the requester alone and name no permission; the failure
  // and the pointer to the task's thread are the thread's.
  routeConnect:
    "작업에 이어서 맡기려면 웹 콘솔에서 Slack 계정을 연결해 주세요.",
  routeNoRight: "이 작업에 이어서 맡길 권한이 없어요",
  routeFailed: "작업에 넘기지 못했어요.",
  // A task asked for that an emergency stop met before it started, in the
  // words a request's card closes with: of the agent, of its workspace, or of
  // the agent in the channel.
  taskAgentStopped: "에이전트가 긴급 정지되어 취소됨",
  taskWorkspaceStopped: "워크스페이스가 긴급 정지되어 취소됨",
  taskChannelStopped: "이 채널에서 에이전트가 긴급 정지되어 취소됨",
  // The same line sent once every one of those stops has ended.
  taskStopOver:
    "에이전트가 잠시 멈춰 있어서 이 부탁을 끝내지 못했어요. 지금은 다시 쓸 수 있으니, 필요하면 다시 말해 주세요.",
  routeMirror: "원래 스레드에서 이어서 할게요 ↗",
  // A DM's message handed to its person's standalone session.
  routeStandalone: "작업으로 시작했어요",
  // A mention's turn that ended with no decision: said once as it
  // is tried again, and once when its last try ends with none either.
  mentionRetrying: "지금 답하지 못했어요. 다시 해 볼게요",
  mentionFailed: "시도했지만 답하지 못했어요. 잠시 뒤 다시 불러 주세요",
  // Its call was larger than all its provider gives: no try again follows.
  mentionTooLarge: "요청이 이 모델의 한도보다 커서 처리할 수 없어요",
  // Its provider refused the connection's key, or its model to it. Neither
  // that nor the connection is named: those are for the admins to read.
  // Where not only members are known to read it, the short line below.
  mentionProviderRefused:
    "모델 연결에 문제가 있어 답할 수 없어요. 워크스페이스 어드민에게 알려 주세요",
  // A mention's try no runtime took for its whole wait: said once to its
  // caller, with no try after it. The short one is for a guest, and for a
  // channel not known to be free of another organization.
  mentionExpired:
    "지금은 답할 수 없습니다. 잠시 뒤 다시 불러 주세요. 계속되면 워크스페이스 어드민에게 알려 주세요.",
  mentionExpiredShort: "지금은 답할 수 없습니다. 잠시 뒤 다시 불러 주세요.",
  // Once for a mention whose turn has waited a while for its slot.
  mentionWaiting: "앞선 요청을 처리하고 있어요. 곧 답할게요",
  // Once for a mention still waiting a while after that: no button, it
  // waits on; and once when it is taken after it.
  mentionLate: "답이 늦어지고 있어요. 차례가 오면 이 스레드에 이어서 답할게요",
  mentionResumed: "기다려 주셔서 고마워요. 이제 이어서 답할게요",
  // A mention's turn its writer never queued: ended, with nothing to try
  // again from.
  mentionUnfinished: "답을 마치지 못했어요. 다시 보내 주세요",
  storageLimit:
    "이 설치의 저장 한도에 남은 자리가 모자라 이 요청을 받지 못했어요. 어드민에게 한도를 올려 달라고 요청하세요",
  // Once in each thread whose turns not started yet were cancelled as the
  // agent's conversation switch left on.
  rolloutLowered: "이 에이전트가 지금 꺼져 있어 요청을 처리하지 못했어요.",
  // To whoever asked for a turn, once: the workspace's MCP servers were not
  // used where another organization or a guest takes part.
  workspaceToolsSharedChannel:
    "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았어요",
  // To whoever asked for an open task, once: its channel became shared.
  taskChannelShared:
    "이 작업은 이제 여기에 올리지 않고 웹에서 이어 가요. 작업을 시작한 뒤에 이 채널에 다른 조직이 들어왔거나 초대받았기 때문이에요. 여기서 새로 시작하려면 저를 다시 불러 주세요.",
  // What other agents wrote back, kept from a thread Slack never told of.
  returnsUnconfirmed:
    "다른 에이전트에게 맡긴 일의 결과를 여기에 올리지 못했어요. 이 채널을 다른 조직과 함께 쓰는지 Slack에서 확인하지 못했기 때문이에요. 새 스레드에서 이어 가 주세요.",
  // To each admin of the agent, as the same share stopped what it did there.
  channelSharedAdmin:
    "다른 조직이 새로 들어왔거나 초대받은 채널이 있어요. 그 채널로 보내는 루틴은 멈춰 있고, 연결한 도구 쓰기와 파일 올리기는 꺼져 있어요. 그 조직 사람이 봐도 되는지 확인한 뒤 이 에이전트의 루틴과 채널 설정에서 다시 켤 수 있어요",
  workspaceToolsRequester:
    "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았어요",
  // Slack could not tell whether the place is shared, or who asked.
  workspaceToolsUnconfirmed:
    "Slack에서 이 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았어요",
  // Such a person asked for another turn of the same work; never says who.
  workspaceToolsEarlierRequester:
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
  // The same, under a turn no person started.
  workspaceToolsAgentTurn:
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 이번 일에서는 연결된 도구를 쓰지 않았어요. 구성원이 글을 쓰면 이어서 할 수 있어요",
  // A GitHub tool refused for the same people; never says who.
  githubRefused:
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 GitHub 도구(PR, 이슈, 리뷰, CI, push, workflow)를 쓰지 않았어요. 워크스페이스 구성원이 이어서 요청하면 쓸 수 있어요",
  // Where a person's own MCP account would have come first
  // (ownAccountsUnusedText).
  ownAccountSignInAgent:
    "{servers}: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
  ownAccountSignInWorkspace:
    "{servers}: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
  ownAccountNone: "{servers}: 에이전트 계정으로 했어요",
  // With no other account; {account} is ownAccountPage, linked where it can be.
  ownAccountSignIn:
    "{servers}에 다시 로그인해야 해요. 웹 콘솔의 {account}에서 로그인하면 다음 메시지부터 쓸 수 있어요",
  ownAccountPage: "내 계정",
  // Under a turn's answer, once: the addresses the egress refused in it
  // (egressDeniedText).
  egressDenied:
    "막힌 주소: {hosts}. 워크스페이스 어드민만 열 수 있고, 에이전트 관리자는 허용을 요청할 수 있어요",
  egressDeniedMore: "{hosts} 외 {count}곳",
  // Instead of egressDenied where someone outside the company may read it.
  egressDeniedWithheld:
    "막힌 바깥 주소가 있어요. 에이전트 관리자가 콘솔의 막힌 기록에서 볼 수 있어요.",
  // Once per person and thread, as Slack's not telling who wrote a post
  // ends its last try with no turn made.
  authorUnconfirmed:
    "Slack에서 보낸 사람을 확인하지 못해 이 메시지를 처리하지 못했어요. 잠시 뒤 다시 멘션해 주세요",
  // Once per request no one may answer where it was asked: in a private
  // channel no one in it may, elsewhere the agent has no one to.
  noApprover:
    "이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요.",
  noApproverChannel:
    "이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다. 에이전트 관리자가 이 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
  // Once per change of the agent's managing team that cancelled what the
  // thread's session was waiting on.
  requestsCancelledTeamChanged:
    "에이전트의 담당 팀이 바뀌어, 답을 기다리던 요청을 취소했습니다. 아직 필요하면 다시 요청해 주세요.",
  // A parked turn's approval wait: the line when it parks, the reminders
  // its approvers get later and the one the day before it lapses, with
  // where the work goes on after it (approvalWaitText). None names the
  // agent or the product.
  approvalWaitParked:
    "승인을 기다리다 작업을 일시 정지했어요. 웹의 세션에서 요청에 답하면 이어져요. {time}까지 답이 없어도 작업은 멈춘 채로 기다려요. 그 뒤에도 답하면 이어지고, {continue}",
  approvalWaitReminder:
    "이 작업이 승인을 기다리며 멈춰 있어요. 웹의 세션에서 요청에 답하면 이어져요. {time}까지 답이 없어도 멈춘 채로 답을 기다려요.",
  approvalWaitLastDay:
    "이 작업이 승인을 기다리며 멈춰 있어요. 내일 {time}에 요청이 만료돼도 작업은 멈춘 채로 기다려요. 그 뒤에도 답하면 이어지고, {continue}",
  approvalWaitContinueThread:
    "같은 스레드에서 이어 말하면 요청을 거절로 보고 이어 가요.",
  approvalWaitContinueWeb:
    "웹의 세션에서 이어 말하면 요청을 거절로 보고 이어 가요.",
  // Its group lapsed unanswered: the session stays paused on it, and an
  // answer or a person's input carries it on.
  approvalWaitExpired:
    "승인 요청의 기한이 지나 작업을 일시 정지했어요. 지금 요청에 답하면 이어지고, {continue}",
  // One that could not pause on it ended there, taking no answer any more.
  approvalWaitEnded:
    "답이 없이 요청의 기한이 지나 작업을 멈췄어요. 세션에서 이어 말하면 다시 이어 가요.",
  // The same, when it cut off work outside that nobody could confirm.
  approvalWaitCut:
    "답을 기다리던 요청이 만료되어 하던 일이 끊겼어요. 하던 일이 밖에 이미 반영됐을 수 있어요. 끝났는지는 확인하지 못했어요. 세션에서 이어 말하면 다시 이어 가요.",
  // A task the agent proposed on its own: its [Start] button, and what the
  // presser alone is told when the press starts nothing.
  proposalStart: "시작",
  proposalExpired:
    "이 제안은 기한이 지나 닫혔어요. 필요하면 저를 멘션해 다시 요청해 주세요",
  proposalAlreadyStarted:
    "이 제안은 이미 시작됐어요. 스레드의 진행 글을 봐 주세요",
  proposalUnavailable:
    "지금은 이 제안을 시작할 수 없어요. 잠시 뒤 다시 눌러 주세요",
  // What pressing again would not change.
  proposalThreadTaken:
    "이 스레드에는 이미 다른 작업이 열려 있어요. 새 스레드에서 저를 멘션해 다시 요청해 주세요",
  proposalTooMuchText:
    "제안에 담긴 글이 너무 많아 시작할 수 없어요. 저를 멘션해 작업을 다시 요청해 주세요",
  proposalRecordsGone:
    "이 제안을 만든 기록이 정리되어 시작할 수 없어요. 저를 멘션해 작업을 다시 요청해 주세요",
  proposalNotStarted:
    "작업을 시작하지 못했어요. 에이전트 관리자에게 문의해 주세요",
  // To its starter alone, when the task's session could not open yet.
  proposalStartUnfinished:
    "지금은 시작을 마치지 못했어요. 잠시 뒤 다시 누르면 이어서 열어요",
  // A look-around proposal's issue or pull request, read again at the press.
  proposalTargetGone: "원본이 없어져 시작하지 않았어요",
  proposalTargetClosed: "그사이 닫혀서 시작하지 않았어요",
  proposalTargetUnread: "지금 확인할 수 없어요. 잠시 뒤 다시 눌러 주세요",
  // To a guest, or one whose kind is not known, alone: the proposal's
  // look-around watched other channels.
  proposalMembersOnly: "이 제안은 워크스페이스 구성원만 시작할 수 있어요",
  // To its starter alone, when the reply it started with could not be read
  // again for the task's first turn.
  proposalStartWordsUnread:
    "처음 답에 쓴 말을 다시 읽지 못해서, 그 말을 빼고 초안만으로 작업을 열었어요",
  // To its presser alone, when what was said in the thread after the card
  // could not be read. A mention there surely reaches the work; a reply
  // without one is judged first.
  proposalLaterPostsUnread:
    "카드 뒤에 스레드에서 한 말을 읽지 못해서, 제안에 있던 내용만으로 시작했어요. 바뀐 것이 있으면 이 스레드에서 멘션해 다시 써 주세요",
  // The same where nothing said in the thread is read: another organization
  // shares the channel.
  proposalLaterPostsNotRead:
    "이 채널에서는 스레드에서 한 말을 읽지 않아서, 제안에 있던 내용만으로 시작했어요. 더할 것이 있으면 이 스레드에서 멘션해 써 주세요.",
  // A look-around run's post over what it proposed, `{name}` its routine and
  // `{count}` the proposals, each a card in its thread.
  lookAroundPostHeading:
    "'{name}' 둘러보기에서 할 만한 일을 {count}개 찾았어요. 스레드의 제안마다 [시작]을 누르면 작업을 열어요.",
  // Werft's post a task started from a card in a look-around run's list
  // works under.
  lookAroundStartPost:
    "둘러보기 제안에서 작업을 시작했어요. 이 스레드에서 진행해요.",
  // Once per notice in the thread of a session long unused, its {days} the
  // days unused it was told at, {time} the earliest it goes (cleanupNoticeText).
  // It is gone from then on, not on the dot, and a person's post keeps it.
  cleanupNoticeTask:
    "이 작업 세션은 {days}일 동안 쓰지 않았어요. {time} 이후에 지워져요(작업 공간의 파일 포함). 계속 두려면 이 스레드에 말을 걸어 주세요.",
  cleanupNoticeSession:
    "이 세션은 {days}일 동안 쓰지 않았어요. {time} 이후에 지워져요(작업 공간의 파일 포함). 계속 두려면 이 스레드에 말을 걸어 주세요.",
  // Once per deletion in the thread of a session the cleanup hides, for the
  // first post there since: {time} the last moment it may be restored. It
  // names nothing of the session, as anyone's post may bring it.
  cleanupHiddenTask:
    "이 작업 세션은 오래 쓰지 않아 지워졌어요. {time}까지는 어드민이 되살릴 수 있어요.",
  cleanupHiddenSession:
    "이 세션은 오래 쓰지 않아 지워졌어요. {time}까지는 어드민이 되살릴 수 있어요.",
  // Once in a thread an admin hid, to whoever writes there next: why is not
  // said, since all in the thread read it.
  writeInNewThread: "새 스레드에서 말해 주세요.",
  // Once per deletion in the thread of a deleted session put back as its
  // restore days ran out, a push request or recovery decision still open.
  cleanupDeferredTask: "이 작업 세션은 정할 일이 남아 정리를 미뤘어요.",
  cleanupDeferredSession: "이 세션은 정할 일이 남아 정리를 미뤘어요.",
  // Werft's lines about a routine, where its runs go (routineNoticeText):
  // a run's first line and its [Pause], and the grey lines after.
  routineLabel: "루틴",
  routinePause: "멈춤",
  routineResume: "다시 켜기",
  routineSkipsContinue:
    "'{name}' 루틴의 회차를 {count}번 이어서 건너뛰었어요. 이대로 이어지면 스스로 멈춰요.",
  routinePausedMissed:
    "'{name}' 루틴을 멈췄어요. 회차가 {count}번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedIgnored:
    "'{name}' 둘러보기를 멈췄어요. 제안을 낸 회차가 {count}번 이어서 아무도 시작하지 않은 채 기한이 지났어요. [다시 켜기]로 다시 켤 수 있어요.",
  routinePausedRunTokenMax:
    "'{name}' 루틴을 멈췄어요. 앞 회차가 한 회차 최대 토큰을 넘겨 멈춘 채 {count}번 건너뛰었어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedThreadGone:
    "'{name}' 루틴을 멈췄어요. 만든 스레드를 찾을 수 없어 회차가 {count}번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedMakerUnseen:
    "'{name}' 루틴을 멈췄어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routineSkippedMakerUnseen:
    "'{name}' 루틴의 회차를 건너뛰었어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 한 번짜리 실행이라 다시 돌지 않아요.",
  routineRunInterrupted:
    "'{name}' 루틴의 이번 회차가 중간에 끊겼어요. 끊긴 턴에서 [이어서 하기]를 누르거나 작업을 닫아 주세요. 그때까지 다음 회차는 건너뛰어요.",
  routineRunTokenMax:
    "이 회차가 한 회차 최대 토큰({tokens})을 넘겨 멈췄어요. 이어 가려면 이 스레드에 한 줄 남겨 주세요.",
  routineServerDown:
    "서버가 쉬는 동안 '{name}' 루틴의 회차 {count}번이 지나가 건너뛰었어요. 다음 회차는 정해진 시각에 돌아요.",
  // A follow-up the agent set in the thread, whose time the server let pass.
  followUpServerDown:
    "서버가 쉬는 동안 이 스레드를 다시 확인하기로 한 때가 지나가 건너뛰었어요. 아직 필요하면 다시 요청해 주세요.",
  // The agent tried to wait for a pull request in a DM.
  waitNotInDm:
    "DM에서는 PR 소식을 기다렸다가 이어서 할 수 없어요. 작업으로 맡겨 달라고 하면 그 작업이 기다렸다가 이어서 해요.",
  followUpCancelled: "이 스레드의 예약한 확인을 취소했어요.",
  // A reminder held for a person: it stays in the console's list.
  followUpHeldQuiet:
    "7일 동안 이 스레드에 새 글이 없어 리마인드를 멈췄어요. 목록에는 '멈춤'으로 남아 있어요. 이어서 보려면 저를 불러 주세요.",
  followUpHeldSame:
    "같은 답이 세 번 이어져 리마인드를 멈췄어요. 목록에는 '멈춤'으로 남아 있어요. 이어서 보려면 저를 불러 주세요.",
  // What the presser of [Pause] alone is told.
  routinePaused: "루틴을 멈췄어요. 웹 콘솔에서 다시 켤 수 있어요",
  routineAlreadyPaused: "이 루틴은 이미 멈춰 있어요",
  routineDeleted: "이 루틴은 삭제됐어요",
  routinePauseNoRight: "이 루틴을 멈출 권한이 없어요",
  routinePauseUnavailable:
    "지금은 루틴을 멈추지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // What the presser of a routine draft's [Start] alone is told, besides the
  // proposal's own expired and unavailable lines.
  routineProposalAlreadyStarted: "이 루틴은 이미 켜졌어요",
  routineProposalNoRight:
    "이 채널에서 루틴을 켤 권한이 없어요. 이 에이전트의 담당 팀에 켜 달라고 부탁해 주세요",
  routineProposalSharingUnconfirmed:
    "채널이 다른 조직과 공유됐는지 확인하지 못했어요. 잠시 뒤 다시 해 주세요",
  routinePauseRunOver: "이미 끝난 회차예요",
  // [Block] on the notice that a repository file turned Docker on.
  dockerBlock: "막기",
  dockerBlockAlready: "이미 막혀 있습니다",
  dockerBlockNoRight: "이 에이전트의 docker를 막을 권한이 없어요",
  dockerBlockUnavailable:
    "지금은 docker를 막지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // What the presser of [Turn back on] alone is told.
  routineResumed: "루틴을 다시 켰어요",
  routineAlreadyOn: "이 루틴은 이미 켜져 있어요",
  routineResumeNoRight: "이 루틴을 다시 켤 권한이 없어요",
  routineResumeUnlinked:
    "Slack 계정을 연결한 사람만 다시 켤 수 있어요. 웹 콘솔에서 Slack 계정을 연결해 주세요",
  routineResumeInactive: "계정이나 그 연결이 비활성이라 다시 켤 수 없어요",
  routineResumeUnavailable:
    "지금은 루틴을 다시 켜지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // What the presser of [Stop] on a look back alone is told.
  followUpStopped: "한 번 다시 보기로 한 일을 멈췄어요",
  followUpStopRefused: "권한이 없거나 이미 끝난 일이라 멈추지 못했어요",
  followUpStopUnlinked: "Slack 계정을 연결한 사람만 멈출 수 있어요",
  followUpStopUnavailable: "지금은 멈추지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // The line that takes [Pause]'s place under a run's first line.
  routineRunEnded: "이 회차는 끝났어요",
  routineRunStopped: "이 회차는 멈췄어요",
  routineRunFailed: "이 회차는 실패했어요",
  routineRunSkipped: "이 회차는 건너뛰었어요",
  // What the presser alone is told when a press of the card that asks which
  // account to try an MCP server with again chose nothing.
  mcpAskExpired: "이 물음은 기한이 지나 닫혔어요. 필요하면 다시 요청해 주세요",
  mcpAskAlreadyChosen: "이 물음에는 이미 답했어요",
  mcpAskNotYours: "이 물음은 요청한 사람만 답할 수 있어요",
  mcpAskChanged: "이 버튼은 처리할 수 없어요. 다시 요청해 주세요",
  // A channel that turned public, its `{count}` sessions now seen more widely.
  channelNowPublic:
    "이 채널이 공개로 바뀌어, 이 채널의 세션 {count}개를 이제 이 에이전트를 쓸 수 있는 사람이 웹 콘솔에서 볼 수 있습니다.",
  // A proposal's second button, the line it leaves in the thread (its {person}
  // the one who pressed, its {bot} the bot to mention), the line added when
  // that is undone, and what the presser alone is told when nothing changed.
  listenMentionOnly: "이 채널에서는 부를 때만 답",
  listenUndo: "되돌리기",
  listenChanged:
    "{person} 님이 이 채널을 '부를 때만 답'으로 바꿨어요. 이제 이 채널에서는 먼저 제안하지 않아요. {bot}에게 말을 걸면 그대로 답할게요.",
  listenUndone: "{person} 님이 되돌렸어요 · 이 채널에서 다시 먼저 제안해요",
  listenUndoneAgentOff:
    "{person} 님이 되돌렸어요 · 에이전트의 먼저 제안하기가 꺼져 있어 제안은 나가지 않아요",
  listenNoRight: "에이전트 관리자나 워크스페이스 어드민만 바꿀 수 있어요.",
  listenAlready: "이 채널에서는 이미 먼저 제안하지 않아요",
  listenUndoAlready: "이 채널의 설정이 이미 바뀌어 있어서 되돌릴 것이 없어요",
  listenUndoShared:
    "다른 조직에 공유했거나 초대 중인 채널이라 여기서는 되돌릴 수 없어요",
  listenUnavailable:
    "지금은 채널 설정을 바꾸지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // A guest paused the channel's agent account: the channel's line, then
  // each admin's direct messages, which link the agent's Slack settings (a
  // row with no session may not name another channel). Guests leaving do not
  // end the pause; an admin turning it on does.
  agentAccountGuestPaused:
    "이 채널에 게스트나 다른 조직 사람이 있어 에이전트 계정으로 도구를 쓰는 것을 멈췄어요. 에이전트 관리자나 어드민이 다시 켤 때까지 멈춰 있어요",
  agentAccountGuestPausedAdmin:
    "채널에 게스트나 다른 조직 사람이 들어와 그 채널의 에이전트 계정 쓰기를 멈췄어요. 모두 나가도 저절로 다시 켜지지 않아요. 다시 켜려면 이 에이전트의 채널 설정에서 에이전트 계정을 켜세요",
  agentAccountGuestsLeftAdmin:
    "에이전트 계정 쓰기를 멈췄던 채널에서 게스트와 다른 조직 사람이 모두 나갔어요. 다시 켜려면 이 에이전트의 채널 설정에서 에이전트 계정을 켜세요",
} as const;

export type SlackNoticeMessage = keyof typeof SLACK_NOTICE_MESSAGES_KO;

export const SLACK_NOTICE_MESSAGES: Readonly<
  Record<UserLocale, Readonly<Record<SlackNoticeMessage, string>>>
> = {
  ko: SLACK_NOTICE_MESSAGES_KO,
  ja: {
    connect: "WebでSlackアカウントを連携してください",
    noRequestRight:
      "このチャンネルでこのエージェントにリクエストする権限がありません",
    noApproveRight: "このリクエストを承認する権限がありません",
    memberApprovalOnly:
      "この承認はメンバーだけができます。メンバーに依頼してください。",
    restrictedByAdmin:
      "ワークスペースの管理者がこの操作の権限を制限しています。必要な場合は管理者にお問い合わせください",
    guestDisabled:
      "このワークスペースでは、ゲストによるエージェントの利用が許可されていません",
    membersOnly:
      "このエージェントはこのワークスペースのメンバーのみ利用できます",
    outOfShare:
      "このセッションは共有範囲外のため、リクエストできません。セッションを開始した人に共有を依頼してください",
    credentialUnbound:
      "接続設定が変更されたため、開始できませんでした。エージェントの管理者にお問い合わせください",
    failed:
      "現在リクエストを処理できませんでした。しばらくしてからもう一度お試しください",
    continueEdited:
      "元のメッセージが編集されたため、続けられません。必要な内容を新しく送ってください。",
    continueDeleted:
      "元のメッセージが削除されたため、続けられません。必要な内容を新しく送ってください。",
    capacityWait: "サーバーの空きを待っています。空きが出しだい始めます",
    workStarted: "作業を始めました",
    needsPersonInput:
      "回答が必要なリクエストがあります。セッションで回答してください",
    needsPersonRecovery:
      "作業を続けるには人の判断が必要です。セッションで決めてください",
    noCapacity:
      "今は空きがなく開始できませんでした。しばらくしてからもう一度リクエストしてください",
    noCapacityPaused:
      "空きがなく再開できませんでした。セッションは一時停止のままにしてあるので、しばらくしてからもう一度再開してください",
    toolCallLimit:
      "ツールを呼び出しすぎたため、このターンを止めました。続けるには返信してください",
    turnStalled:
      "このターンは長い間進みがなかったため、止めました。続けるには返信してください",
    ownershipLost:
      "作業が途中で途切れました。サーバーとの接続が一時的に切れました。最後の保存地点より後に行ったことは確認が必要です。",
    ownershipLostContinue: "続きから進める",
    ownershipLostContinued: "最後の保存地点から続けています",
    workerGone: "作業中のターンが途切れました。",
    workerGoneNote: "最後の保存の後に行った作業は残っている場合があります。",
    storageUnavailable:
      "保存サーバーに接続できず、この依頼を完了できませんでした。この依頼で変更したファイルは保存されていません。[続きから進める]を押すと、この依頼からやり直します。",
    cutTurnRetrying: "作業中のターンが途切れたため、再試行します。",
    cutTurnGaveUp:
      "作業中のターンが途切れ、再試行しましたが続けられませんでした。",
    cutRoutineOfGuest: "ゲストが最後に保存したルーティンの作業です",
    cutRoutineUnconfirmed:
      "メンバーと確認できていない人が最後に保存したルーティンの作業です",
    startFresh:
      "返答する前に作業が中断されました。このスレッドに続けて書くと、新しく始めます。",
    startedFresh:
      "前回は返答する前に中断されました。このスレッドを読んで、新しく始めました。",
    startedFreshOutsideUnknown:
      "それまでに外部で何か行ったかどうかは確認できませんでした。",
    startFreshPressed: "このスレッドに続けて書くと、新しく始めます",
    startFreshGoneOn: "この作業はすでに続きが始まっています",
    startFreshEnded: "この作業はすでに終了しています",
    repositoryRequired:
      "このエージェントが使えるリポジトリがないか(リポジトリが選ばれていない、カタログから外れている、またはワークスペースの上限が許可していません)、エージェントのGitHub設定を読み取れないため、開始できませんでした。エージェントの管理者がWebコンソールでGitHub設定を確認し、リポジトリが必要なら選んで保存する必要があります",
    githubAppMissing:
      "PRを開くには、このリポジトリにGitHub Appが必要です。接続はワークスペースの管理者ができます。接続したあと、もう一度呼んでください。",
    githubRepositoryNotChosen:
      "このエージェントが使うリポジトリがまだ選ばれていません。リポジトリはエージェントの管理者が選べます。接続したあと、もう一度呼んでください。",
    githubSetupUnknown:
      "このエージェントが使えるリポジトリがないか(リポジトリが選ばれていない、カタログから外れている、またはワークスペースの上限が許可していません)、エージェントのGitHub設定を読み取れないため、開始できませんでした。接続はワークスペースの管理者かエージェントの管理者ができます。接続したあと、もう一度呼んでください。",
    connectInConsole: "コンソールで接続",
    releaseUnavailable:
      "このエージェントが使うモデル接続が無効になったか、そのモデルが接続の一覧から外れたため、開始できませんでした。エージェントの管理者がWebコンソールのエージェント設定で、使える接続とモデルを選んで保存する必要があります",
    releaseUnreadable:
      "このバージョンではエージェントの現在の設定を読み取れないため、開始できませんでした。新しいバージョンに上げるか、エージェントの管理者がWebコンソールの変更履歴から別の設定を使う必要があります",
    noActiveRelease:
      "このエージェントはまだ公開されていません。Webコンソールで試してから公開すると、Slackで使えるようになります",
    channelOff: "このチャンネルではオフになっています",
    dmOff: "このエージェントは現在、1対1の会話を受け付けていません",
    agentInactive:
      "このエージェントは現在停止しています。エージェントの管理者に問い合わせ、再開後にもう一度話しかけてください",
    agentDeleted:
      "このエージェントは削除されたため、この作業は開始できません。",
    workspaceStopped:
      "ワークスペースの管理者がこのワークスペースを緊急停止しました。再開されるまで新しい依頼は受け付けません。ワークスペースの管理者にお問い合わせください",
    channelUnbound:
      "このチャンネルはまだこのエージェントに接続されていません。ワークスペースの管理者に、エージェントのSlackタブでこのチャンネルを接続してもらってください",
    pendingApproval:
      "このチャンネルは承認を待っています。このエージェントの管理者がWebコンソールのSlackタブで承認すると応答します。",
    callerLimitedRepository:
      "このエージェントを使う人に設定された制限のため、このリポジトリでは開始できません",
    callerLimitedCredential:
      "このエージェントを使う人に設定された制限のため、このエージェントの認証情報設定は使えません",
    callerLimitedMcpServer:
      "このエージェントを使う人に設定された制限のため、このセッションのMCPサーバーは使えません",
    callerLimitedTool:
      "このエージェントを使う人に設定された制限のため、このセッションが使うツールは使えません",
    ...SLACK_THREAD_NOTICES.ja,
    ...SLACK_CODE_CHANNEL_NOTICES.ja,
    taskCloseNotPermitted: "この作業を閉じる権限がありません",
    pressMismatch: "このメッセージからはその操作はできません",
    sharedChannelOff:
      "このチャンネルでは返信しないように設定されています。私との1対1の会話で話しかけてください。",
    pressEarlierCard:
      "このカードは以前のバージョンで投稿されたため処理できません。Webコンソールで回答するか、新しいリクエストをお待ちください",
    sharedAnswerOnWeb:
      "このセッションは他の人も見られるため、DMでは回答を受け付けません。Webで回答してください。",
    threadMovedOn:
      "この会話は新しいセッションで続けます。これまでの会話はWebの前のセッションにあります。",
    threadMovedOnAlone: "この会話は新しいセッションで続けます。",
    threadEndedHere:
      "この会話はここで終わりました。もう一度呼びかけると、新しいセッションで始めます。",
    continuesOnWeb: "この作業の続きはWebで見られます。",
    noteRetired:
      "「指示を付けて許可」は提供を終了しました。カードの「許可」か「拒否」を押してください",
    budgetAccountUser:
      "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます",
    budgetAccountTeam:
      "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
    budgetAccountAgent:
      "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
    ...AGENT_BUDGET_NOTICE_MESSAGES.ja,
    unknownPriceTokens:
      "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルの単価が分からないか、今月この予算に費用を数えられない呼び出しがあったためです。前者の場合は、単価が分かるモデルに替えるか、ワークスペースの管理者に問い合わせてください。後者は来月1日（UTC）に解除されます",
    budgetAccountUserAndUnknownPrice:
      "依頼した人の今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除されます。単価が分からないモデルなら、単価が分かるモデルに替えてください",
    budgetAccountTeamAndUnknownPrice:
      "エージェントのチームの今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除され、予算上限はそれより前にワークスペースの管理者が上げられます。単価が分からないモデルなら、単価が分かるモデルに替えるか、ワークスペースの管理者に問い合わせてください",
    budgetAccountAgentAndUnknownPrice:
      "エージェントの今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除され、予算上限はそれより前にワークスペースの管理者が上げられます。単価が分からないモデルなら、単価が分かるモデルに替えるか、ワークスペースの管理者に問い合わせてください",
    sessionLimitUnknownPrice:
      "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルにこの呼び出しに合う単価がないか、この作業の前の呼び出しに費用を数えられないものがあったためです（後者の場合、この作業ではこれ以上モデルを呼び出しません）。単価が分かるモデルで新しい作業を依頼するか、ワークスペースの管理者に問い合わせてください",
    sessionLimitSpend:
      "この呼び出しの見込み使用量を加えると、このセッションの費用またはトークンの上限に達するため、モデルを呼び出せませんでした。ワークスペースの管理者が「セッションルール」で、達した上限をすべて(「1セッションの最大コスト」「1セッションの最大トークン数」のどちらか、または両方)上げると解除されます",
    taskConnect:
      "作業を始めるには、Webコンソールで Slack アカウントを連携してください。",
    taskChannel: "このチャンネルでは作業を始められません",
    taskNoRight: "このリクエストでは作業を始める権限がありません",
    taskFailed: "作業を始められませんでした。",
    replyUndelivered:
      "{people} メッセージをお届けできませんでした。もう一度送ってください。",
    taskClosingWait:
      "作業をまとめています。終わったら、この投稿に続けて返信します。",
    workEnded:
      "このスレッドの作業は終了しました。新しいスレッドで呼んでください",
    workStopped:
      "この作業は停止しています。続けるには、私をメンションするか、Webで再開してください。",
    workPaused:
      "この作業は一時停止しています。Webのセッションで再開すると続きます。メンションでは再開できません。",
    workPausedAwaitingInput:
      "この作業は回答を待ったまま一時停止しました。Webのセッションでリクエストに答えると続きます。メンションでは再開できません。",
    workPausedInputHeld:
      "このメッセージを受け取りました。この作業は回答を待ったまま一時停止しています。Webのセッションでリクエストに答えると、その回答を先に反映してから、このメッセージを処理します。",
    emergencyStop: "エージェント管理者か管理者がこのエージェントを停止しました",
    workPausedEmergencyStop:
      "エージェント管理者か管理者がこのチャンネルのエージェントを停止したときに、この作業も一時停止しました。Webのセッションで再開すると続きます。メンションでは再開できません。",
    workPausedHeavyTokenUse:
      "トークンを多く使いました。続けるには一言残してください。",
    workPausedOverBudget:
      "管理者が設定したこの作業の上限に達したため、続けられません。管理者に上限を上げるよう依頼してください。",
    taskRepository:
      "選ばれたリポジトリはこのエージェントでは使えないため、作業を始めませんでした",
    routeConnect:
      "作業に続けて任せるには、Webコンソールで Slack アカウントを連携してください。",
    routeNoRight: "この作業に続けて任せる権限がありません",
    routeFailed: "作業に引き継げませんでした。",
    taskAgentStopped: "エージェントが緊急停止されたため取り消し",
    taskWorkspaceStopped: "ワークスペースが緊急停止されたため取り消し",
    taskChannelStopped:
      "このチャンネルでエージェントが緊急停止されたため取り消し",
    taskStopOver:
      "エージェントが一時停止していたため、このご依頼を完了できませんでした。現在は再び利用できます。必要であれば、もう一度お声がけください。",
    routeMirror: "元のスレッドで続けます ↗",
    routeStandalone: "作業として始めました",
    mentionRetrying: "今はお答えできませんでした。もう一度やってみます",
    mentionFailed:
      "試しましたが、お答えできませんでした。しばらくしてからもう一度呼んでください",
    mentionTooLarge:
      "リクエストがこのモデルの上限より大きいため、処理できません",
    mentionProviderRefused:
      "モデル接続に問題があるため、お答えできません。ワークスペース管理者に知らせてください",
    mentionExpired:
      "今はお答えできません。しばらくしてからもう一度呼んでください。続く場合はワークスペースの管理者に知らせてください。",
    mentionExpiredShort:
      "今はお答えできません。しばらくしてからもう一度呼んでください。",
    mentionWaiting: "先の依頼を処理しています。まもなくお答えします",
    mentionLate:
      "お答えが遅れています。順番が来たらこのスレッドで続けてお答えします",
    mentionResumed: "お待たせしました。続けてお答えします",
    mentionUnfinished: "回答を終えられませんでした。もう一度送ってください",
    storageLimit:
      "この環境の保存容量の上限に空きが足りず、このリクエストを受け付けられませんでした。管理者に上限を上げるよう依頼してください",
    rolloutLowered:
      "このエージェントは現在オフになっているため、リクエストを処理できませんでした。",
    workspaceToolsSharedChannel:
      "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
    taskChannelShared:
      "この作業はここにはもう投稿せず、Webで続けます。作業を始めたあとに、このチャンネルに他の組織が参加したか招待されたためです。ここで新しく始めるには、もう一度呼びかけてください。",
    returnsUnconfirmed:
      "ほかのエージェントに任せた作業の結果を、ここに投稿できませんでした。このチャンネルを他の組織と共有しているか、Slackで確認できなかったためです。新しいスレッドで続けてください。",
    channelSharedAdmin:
      "このエージェントのチャンネルの1つに、他の組織が参加したか招待されました。そのチャンネルに投稿するルーティンは停止中で、接続したツールの使用とファイルのアップロードはオフになっています。その組織の人が見てもよいか確認したうえで、このエージェントのルーティンとチャンネル設定からもう一度オンにできます",
    workspaceToolsRequester:
      "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
    workspaceToolsUnconfirmed:
      "Slackでこのチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
    workspaceToolsEarlierRequester:
      "この作業にゲストまたは確認できない人が参加したため、接続されたツールを一時的に使えません。しばらくしてからもう一度呼び出すか、新しい作業として始めてください",
    workspaceToolsAgentTurn:
      "この作業にゲストまたは確認できない人が参加したため、エージェントが自分で続けた今回の作業では、接続されたツールを使いませんでした。メンバーが書き込むと続けられます",
    githubRefused:
      "この作業にゲストまたは確認できない人が参加したため、GitHub のツール (PR、イシュー、レビュー、CI、push、workflow) は使いませんでした。ワークスペースのメンバーが続けて依頼すれば使えます",
    ownAccountSignInAgent:
      "{servers}: 個人のアカウントに再ログインが必要なため、エージェントのアカウントで行いました。Webコンソールの「アカウント」から再ログインできます",
    ownAccountSignInWorkspace:
      "{servers}: 個人のアカウントに再ログインが必要なため、ワークスペースのアカウントで行いました。Webコンソールの「アカウント」から再ログインできます",
    ownAccountNone: "{servers}: エージェントのアカウントで行いました",
    ownAccountSignIn:
      "{servers}に再ログインが必要です。Webコンソールの{account}からログインすると、次のメッセージから使えます",
    ownAccountPage: "「アカウント」",
    egressDenied:
      "ブロックされた宛先: {hosts}。開けるのはワークスペースの管理者だけで、エージェントの管理者は許可を依頼できます",
    egressDeniedMore: "{hosts} ほか{count}件",
    egressDeniedWithheld:
      "ブロックされた外部の宛先があります。エージェント管理者がコンソールの「拒否の記録」で確認できます。",
    authorUnconfirmed:
      "Slackで送信した人を確認できなかったため、このメッセージを処理できませんでした。しばらくしてからもう一度メンションしてください",
    noApprover:
      "このリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者を指定してください。",
    noApproverChannel:
      "このチャンネルにはこのリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者にこのチャンネルへの参加とSlackアカウントの連携を依頼してください。",
    requestsCancelledTeamChanged:
      "エージェントの担当チームが変わったため、回答を待っていたリクエストを取り消しました。まだ必要な場合は、もう一度依頼してください。",
    approvalWaitParked:
      "承認を待ったまま作業を一時停止しました。Webのセッションでリクエストに答えると続きます。{time}までに回答がなくても、作業は停止したまま待ちます。その後に答えても続き、{continue}",
    approvalWaitReminder:
      "この作業は承認を待って停止しています。Webのセッションでリクエストに答えると続きます。{time}までに回答がなくても、停止したまま回答を待ちます。",
    approvalWaitLastDay:
      "この作業は承認を待って停止しています。明日の{time}にリクエストの期限が切れても、作業は停止したまま待ちます。その後に答えても続き、{continue}",
    approvalWaitContinueThread:
      "同じスレッドで続けて話すと、リクエストを拒否として扱って再開します。",
    approvalWaitContinueWeb:
      "Webのセッションで続けて話すと、リクエストを拒否として扱って再開します。",
    approvalWaitExpired:
      "承認リクエストの期限が切れたため、作業を一時停止しました。今リクエストに答えると続き、{continue}",
    approvalWaitEnded:
      "回答がないままリクエストの期限が切れたため、作業を止めました。セッションで続けて話すと再開します。",
    approvalWaitCut:
      "回答を待っていたリクエストの期限が切れたため、作業が途中で止まりました。進行中の作業がすでに外部に反映されている可能性があります。終わったかどうかは確認できませんでした。セッションで続けて話すと再開します。",
    proposalStart: "開始",
    proposalExpired:
      "この提案は期限が切れたため閉じました。必要なら私をメンションしてもう一度依頼してください",
    proposalAlreadyStarted:
      "この提案はすでに始まっています。スレッドの進行メッセージをご覧ください",
    proposalUnavailable:
      "今はこの提案を開始できません。しばらくしてからもう一度押してください",
    proposalThreadTaken:
      "このスレッドでは別の作業がすでに開いています。新しいスレッドで私をメンションして、もう一度依頼してください",
    proposalTooMuchText:
      "この提案に含まれる内容が多すぎて開始できません。私をメンションして、もう一度作業を依頼してください",
    proposalRecordsGone:
      "この提案の元になった記録が整理されたため、開始できません。私をメンションして、もう一度作業を依頼してください",
    proposalNotStarted:
      "作業を始められませんでした。エージェント管理者に連絡してください",
    proposalStartUnfinished:
      "今は開始を完了できませんでした。しばらくしてからもう一度押すと、続きから開きます",
    proposalTargetGone: "元の項目がなくなったため、開始しませんでした",
    proposalTargetClosed: "その間に閉じられたため、開始しませんでした",
    proposalTargetUnread:
      "今は確認できません。しばらくしてからもう一度押してください",
    proposalMembersOnly:
      "この提案を開始できるのは、ワークスペースのメンバーだけです",
    proposalStartWordsUnread:
      "最初の返信をもう一度読めなかったため、その言葉を除いて下書きだけで作業を開きました",
    proposalLaterPostsUnread:
      "カードのあとにスレッドで書かれた内容を読めなかったため、提案の内容だけで始めました。変わったことがあれば、このスレッドでメンションしてもう一度書いてください",
    proposalLaterPostsNotRead:
      "このチャンネルではスレッドで書かれた内容を読まないため、提案の内容だけで始めました。付け加えることがあれば、このスレッドでメンションして書いてください。",
    lookAroundPostHeading:
      "「{name}」の見回りで、取り組めそうなことが{count}件見つかりました。スレッドの提案ごとに［開始］を押すと作業を開きます。",
    lookAroundStartPost:
      "見回りの提案から作業を始めました。このスレッドで進めます。",
    cleanupNoticeTask:
      "この作業セッションは{days}日間使われていません。{time}以降に削除されます（作業スペースのファイルを含む）。残すには、このスレッドで話しかけてください。",
    cleanupNoticeSession:
      "このセッションは{days}日間使われていません。{time}以降に削除されます（作業スペースのファイルを含む）。残すには、このスレッドで話しかけてください。",
    cleanupHiddenTask:
      "この作業セッションは長く使われなかったため削除されました。{time}まで管理者が復元できます。",
    cleanupHiddenSession:
      "このセッションは長く使われなかったため削除されました。{time}まで管理者が復元できます。",
    writeInNewThread: "新しいスレッドで話しかけてください。",
    cleanupDeferredTask:
      "この作業セッションには決めることが残っているため、整理を延期しました。",
    cleanupDeferredSession:
      "このセッションには決めることが残っているため、整理を延期しました。",
    routineLabel: "ルーティン",
    routinePause: "停止",
    routineResume: "再開",
    routineSkipsContinue:
      "ルーティン「{name}」の実行を{count}回続けてスキップしました。このまま続くと自動で停止します。",
    routinePausedMissed:
      "ルーティン「{name}」を停止しました。{count}回続けて実行できませんでした。Webコンソールで再開できます。",
    routinePausedIgnored:
      "見回り「{name}」を停止しました。提案を出した回が{count}回続けて、誰も開始しないまま期限が過ぎました。[再開]で再開できます。",
    routinePausedRunTokenMax:
      "ルーティン「{name}」を停止しました。前の実行が1回あたりの最大トークンを超えて止まったまま、{count}回スキップしました。Webコンソールで再開できます。",
    routinePausedThreadGone:
      "ルーティン「{name}」を停止しました。作成したスレッドが見つからず、{count}回続けて実行できませんでした。Webコンソールで再開できます。",
    routinePausedMakerUnseen:
      "ルーティン「{name}」を停止しました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。Webコンソールで再開できます。",
    routineSkippedMakerUnseen:
      "ルーティン「{name}」の実行をスキップしました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。1回だけの実行なので、もう実行されません。",
    routineRunInterrupted:
      "ルーティン「{name}」の今回の実行が途中で途切れました。途切れたターンで［続きから進める］を押すか、作業を閉じてください。それまで次の実行はスキップします。",
    routineRunTokenMax:
      "この実行は1回あたりの最大トークン（{tokens}）を超えたため止まりました。続けるには、このスレッドに一言書いてください。",
    routineServerDown:
      "サーバーが止まっていた間に、ルーティン「{name}」の実行{count}回が過ぎたためスキップしました。次の実行は予定の時刻に行います。",
    followUpServerDown:
      "サーバーが止まっていた間に、このスレッドをあとで確認する予定の時刻が過ぎたためスキップしました。まだ必要な場合は、もう一度依頼してください。",
    waitNotInDm:
      "DMでは、PRの動きを待ってから続けることができません。タスクとして任せると伝えれば、そのタスクが待ってから続けます。",
    followUpCancelled: "このスレッドで予定していた確認を取り消しました。",
    followUpHeldQuiet:
      "7 日間このスレッドに新しい投稿がないため、リマインドを止めました。一覧には「停止中」として残っています。続けて確認するには、私を呼んでください。",
    followUpHeldSame:
      "同じ返答が 3 回続いたため、リマインドを止めました。一覧には「停止中」として残っています。続けて確認するには、私を呼んでください。",
    routinePaused: "ルーティンを停止しました。Webコンソールで再開できます",
    routineAlreadyPaused: "このルーティンはすでに停止しています",
    routineDeleted: "このルーティンは削除されています",
    routinePauseNoRight: "このルーティンを停止する権限がありません",
    routinePauseUnavailable:
      "今はルーティンを停止できませんでした。しばらくしてからもう一度押してください",
    routineProposalAlreadyStarted: "このルーティンはすでに開始されています",
    routineProposalNoRight:
      "このチャンネルでルーティンを開始する権限がありません。このエージェントの担当チームに開始を依頼してください",
    routineProposalSharingUnconfirmed:
      "チャンネルが他の組織と共有されているか確認できませんでした。しばらくしてからもう一度お試しください",
    routinePauseRunOver: "この回はすでに終了しています",
    dockerBlock: "ブロック",
    dockerBlockAlready: "すでにブロックされています",
    dockerBlockNoRight:
      "このエージェントのDockerをブロックする権限がありません",
    dockerBlockUnavailable:
      "今はDockerをブロックできませんでした。しばらくしてからもう一度押してください",
    routineResumed: "ルーティンを再開しました",
    routineAlreadyOn: "このルーティンはすでに動いています",
    routineResumeNoRight: "このルーティンを再開する権限がありません",
    routineResumeUnlinked:
      "Slackアカウントを連携した人だけが再開できます。WebコンソールでSlackアカウントを連携してください",
    routineResumeInactive: "アカウントまたはその連携が無効なため再開できません",
    routineResumeUnavailable:
      "今はルーティンを再開できませんでした。しばらくしてからもう一度押してください",
    followUpStopped: "一度だけの見直しを停止しました",
    followUpStopRefused:
      "権限がないか、すでに終了しているため、停止できませんでした",
    followUpStopUnlinked: "Slackアカウントを連携した人だけが停止できます",
    followUpStopUnavailable:
      "今は停止できませんでした。しばらくしてからもう一度押してください",
    routineRunEnded: "この回は終了しました",
    routineRunStopped: "この回は停止しました",
    routineRunFailed: "この回は失敗しました",
    routineRunSkipped: "この回はスキップしました",
    mcpAskExpired:
      "この質問は期限が過ぎたため閉じました。必要な場合は、もう一度依頼してください",
    mcpAskAlreadyChosen: "この質問にはすでに答えています",
    mcpAskNotYours: "この質問には依頼した人だけが答えられます",
    mcpAskChanged: "このボタンは処理できません。もう一度依頼してください",
    channelNowPublic:
      "このチャンネルが公開になったため、このチャンネルのセッション{count}件をこのエージェントを使える人が Web コンソールで見られるようになりました。",
    listenMentionOnly: "このチャンネルでは呼ばれた時だけ答える",
    listenUndo: "元に戻す",
    listenChanged:
      "{person}さんがこのチャンネルを「呼ばれた時だけ答える」に変えました。ここでは先に提案しません。{bot}と呼べばこれまで通り答えます。",
    listenUndone:
      "{person}さんが元に戻しました · このチャンネルでまた先に提案します",
    listenUndoneAgentOff:
      "{person}さんが元に戻しました · エージェントの先に提案する設定がオフのため、提案は出ません",
    listenNoRight:
      "エージェント管理者かワークスペース管理者だけが変えられます。",
    listenAlready: "このチャンネルでは、すでに先に提案しない設定です",
    listenUndoAlready:
      "このチャンネルの設定はすでに変わっているため、元に戻すものがありません",
    listenUndoShared:
      "他の組織と共有中、または招待中のチャンネルのため、ここでは元に戻せません",
    listenUnavailable:
      "今はチャンネルの設定を変更できませんでした。しばらくしてからもう一度押してください",
    agentAccountGuestPaused:
      "このチャンネルにゲストか他の組織の人がいるため、エージェントのアカウントでツールを使うのを停止しました。エージェント管理者か管理者が再びオンにするまで停止したままです",
    agentAccountGuestPausedAdmin:
      "チャンネルにゲストか他の組織の人が参加したため、そのチャンネルでのエージェントのアカウント利用を停止しました。全員が退出しても自動ではオンに戻りません。再開するには、このエージェントのチャンネル設定でエージェントのアカウントをオンにしてください",
    agentAccountGuestsLeftAdmin:
      "エージェントのアカウント利用を停止していたチャンネルから、ゲストと他の組織の人が全員退出しました。再開するには、このエージェントのチャンネル設定でエージェントのアカウントをオンにしてください",
  },
  en: {
    connect: "Link your Slack account on the web",
    noRequestRight:
      "You don't have permission to make requests to this agent in this channel",
    noApproveRight: "You don't have permission to approve this request",
    memberApprovalOnly:
      "Only a member can give this approval. Ask a member to approve it.",
    restrictedByAdmin:
      "A workspace admin restricted your permission to do this. Contact an admin if you need it",
    guestDisabled: "This workspace doesn't allow guests to use agents",
    membersOnly: "Only members of this workspace can use this agent",
    outOfShare:
      "This session isn't shared with you, so you can't make requests in it. Ask the person who started the session to share it",
    credentialUnbound:
      "The connection settings changed, so the agent couldn't start. Contact the agent's admin",
    failed: "We couldn't process the request right now. Try again shortly",
    continueEdited:
      "The original message was edited, so it can't be continued. Send what you need as a new message.",
    continueDeleted:
      "The original message was deleted, so it can't be continued. Send what you need as a new message.",
    capacityWait:
      "Waiting for free server capacity. It starts as soon as capacity frees up",
    workStarted: "Started working on this",
    needsPersonInput:
      "A request is waiting for your answer. Answer it in the session",
    needsPersonRecovery:
      "This task needs a person's decision to go on. Decide in the session",
    noCapacity:
      "There was no room to start this right now. Please ask again in a little while",
    noCapacityPaused:
      "There was no room to resume this. The session stays paused; please resume it again in a little while",
    toolCallLimit:
      "This turn called tools too many times, so it was stopped. Reply to continue",
    turnStalled:
      "This turn made no progress for too long, so it was stopped. Reply to continue",
    ownershipLost:
      "The work was cut off partway. The connection to the server dropped for a moment. What it did after the last save point needs checking.",
    ownershipLostContinue: "Continue",
    ownershipLostContinued: "Continuing from the last save point",
    workerGone: "The turn was cut off.",
    workerGoneNote: "Work done after the last save may still be there.",
    storageUnavailable:
      "Couldn't reach the storage server, so this request didn't finish. Files changed in it weren't saved. Press [Continue] to pick it up again from this request.",
    cutTurnRetrying: "The turn was cut off. Trying again.",
    cutTurnGaveUp:
      "The turn was cut off, and trying again did not get it going.",
    cutRoutineOfGuest: "Work of a routine a guest last saved",
    cutRoutineUnconfirmed:
      "Work of a routine last saved by someone not confirmed to be a member",
    startFresh:
      "The work was cut off before I could answer. Write in this thread and I will start again.",
    startedFresh:
      "The earlier attempt was cut off before it answered. I read this thread and started again.",
    startedFreshOutsideUnknown:
      "I could not confirm whether it had already done anything outside.",
    startFreshPressed: "Write in this thread and I will start again",
    startFreshGoneOn: "This work has already gone on",
    startFreshEnded: "This work has already ended",
    repositoryRequired:
      "The agent couldn't start because it has no repository it can use (none was chosen, it was removed from the catalog, or the workspace ceiling does not allow it) or its GitHub settings can't be read. An agent admin needs to check the GitHub settings in the web console and, if a repository is needed, choose one and save",
    githubAppMissing:
      "Opening a pull request needs the GitHub App on this repository. A workspace admin can connect it. Mention me again once it is connected.",
    githubRepositoryNotChosen:
      "No repository has been chosen for this agent yet. An agent admin can choose one. Mention me again once it is connected.",
    githubSetupUnknown:
      "The agent couldn't start because it has no repository it can use (none was chosen, it was removed from the catalog, or the workspace ceiling does not allow it) or its GitHub settings can't be read. A workspace admin or an agent admin can connect it. Mention me again once it is connected.",
    connectInConsole: "Connect in the console",
    releaseUnavailable:
      "The agent couldn't start because its model connection was disabled or its model left the connection's list. An agent admin needs to choose an available connection and model in the agent's settings in the web console and save",
    releaseUnreadable:
      "The agent couldn't start because this version can't read its current settings. Upgrade to a newer version, or have an agent admin use other settings from the change history in the web console",
    noActiveRelease:
      "This agent is not published yet. Try it in the web console and publish it to use it in Slack",
    channelOff: "This agent is turned off in this channel",
    dmOff: "This agent is not taking one-to-one conversations right now",
    agentInactive:
      "This agent is stopped right now. Contact the agent's admin, and write again once it is back on",
    agentDeleted: "This agent was deleted, so this task can't be started.",
    workspaceStopped:
      "A workspace admin emergency-stopped this workspace. It takes no new requests until it is turned on again. Contact a workspace admin",
    channelUnbound:
      "This channel isn't connected to this agent yet. Ask a workspace admin to connect it in the agent's Slack tab",
    pendingApproval:
      "This channel is waiting for approval. The agent replies once one of its admins approves the channel in the agent's Slack tab in the web console.",
    callerLimitedRepository:
      "A limit set on the people who use this agent doesn't allow starting with this repository",
    callerLimitedCredential:
      "A limit set on the people who use this agent doesn't allow this agent's credential settings",
    callerLimitedMcpServer:
      "A limit set on the people who use this agent doesn't allow this session's MCP server",
    callerLimitedTool:
      "A limit set on the people who use this agent doesn't allow a tool this session uses",
    ...SLACK_THREAD_NOTICES.en,
    ...SLACK_CODE_CHANNEL_NOTICES.en,
    taskCloseNotPermitted: "You don't have permission to close this task",
    pressMismatch: "That request can't be made from this message",
    sharedChannelOff:
      "I'm set not to answer in this channel. Please send me a direct message instead.",
    pressEarlierCard:
      "This card was posted by an earlier version and can't be handled. Answer in the web console or wait for a new request",
    sharedAnswerOnWeb:
      "Others can see this session, so it can't take answers from a DM. Please answer on the web.",
    threadMovedOn:
      "This conversation continues in a new session. The earlier conversation is in the previous session on the web.",
    threadMovedOnAlone: "This conversation continues in a new session.",
    threadEndedHere:
      "This conversation ended here. Mention me again to start a new session.",
    continuesOnWeb: "You can keep following this work on the web.",
    noteRetired:
      "Allow with instruction is no longer offered. Press Allow or Deny on the card",
    budgetAccountUser:
      "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC)",
    budgetAccountTeam:
      "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit",
    budgetAccountAgent:
      "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit",
    ...AGENT_BUDGET_NOTICE_MESSAGES.en,
    unknownPriceTokens:
      "The cost can't be counted, so the model was not called: the requested model has no known price, or this budget had a call this month whose cost could not be counted. In the first case, switch to a model with a known price or ask a workspace admin. The second case lifts on the 1st of next month (UTC)",
    budgetAccountUserAndUnknownPrice:
      "The requester's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC). If the model has no known price, switch to one with a known price",
    budgetAccountTeamAndUnknownPrice:
      "The agent team's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace admin can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace admin",
    budgetAccountAgentAndUnknownPrice:
      "The agent's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace admin can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace admin",
    sessionLimitUnknownPrice:
      "The cost can't be counted, so the model was not called: the requested model has no known price for this call, or an earlier call in this task had a cost that could not be counted (in that case this task calls no further model). Start a new task on a model with a known price or ask a workspace admin",
    sessionLimitSpend:
      "With this call's expected usage, this session would reach its cost or token limit, so the model could not be called. It lifts when a workspace admin raises every limit reached (“Most one session may cost”, “Most tokens one session may use”, or both) under Session rules",
    taskConnect: "To start a task, link your Slack account in the web console.",
    taskChannel: "Tasks can't be started in this channel",
    taskNoRight: "This request doesn't have permission to start a task",
    taskFailed: "The task couldn't be started.",
    replyUndelivered:
      "{people} Your message couldn't be delivered. Please send it again.",
    taskClosingWait:
      "I'm wrapping up the task. Once it's done, I'll reply to this message.",
    workEnded: "The task in this thread has ended. Call me in a new thread",
    workStopped:
      "This task is stopped. To continue, mention me or resume it on the web.",
    workPaused:
      "This task is paused. It continues once it's resumed from its session on the web. A mention won't resume it.",
    workPausedAwaitingInput:
      "This task paused while waiting for an answer. It continues once the request is answered in its session on the web. A mention won't resume it.",
    workPausedInputHeld:
      "I've kept this message. This task is paused while it waits for an answer. Once the request is answered in its session on the web, I apply the answer first and then take this message.",
    emergencyStop: "An agent admin or an admin stopped this agent",
    workPausedEmergencyStop:
      "This task was paused when an agent admin or an admin stopped the agent in this channel. It continues once it's resumed from its session on the web. A mention won't resume it.",
    workPausedHeavyTokenUse:
      "This work has used a lot of tokens. Reply here to keep going.",
    workPausedOverBudget:
      "This work has reached the limit an admin set, so it can't continue. Ask an admin to raise the limit.",
    taskRepository:
      "The chosen repository isn't one this agent can use, so the task wasn't started",
    routeConnect:
      "To hand this to the task, link your Slack account in the web console.",
    routeNoRight: "This request doesn't have permission to add to that task",
    routeFailed: "This couldn't be handed to the task.",
    taskAgentStopped: "Cancelled: the agent was emergency-stopped",
    taskWorkspaceStopped: "Cancelled: the workspace was emergency-stopped",
    taskChannelStopped:
      "Cancelled: the agent was emergency-stopped in this channel",
    taskStopOver:
      "The agent was stopped for a while, so it didn't finish this request. It's available again now. If you still need this, just ask again.",
    routeMirror: "Continuing in the original thread ↗",
    routeStandalone: "Started this as a task",
    mentionRetrying: "I couldn't answer just now. I'll try again.",
    mentionFailed:
      "I tried but couldn't answer. Please mention me again in a moment.",
    mentionTooLarge:
      "This request is larger than this model's limit, so it can't be processed.",
    mentionProviderRefused:
      "There's a problem with the model connection, so I can't answer. Please let a workspace admin know.",
    mentionExpired:
      "I can't answer right now. Please call me again in a moment. If this keeps happening, tell your workspace admin.",
    mentionExpiredShort:
      "I can't answer right now. Please call me again in a moment.",
    mentionWaiting: "I'm working on an earlier request. I'll answer soon.",
    mentionLate:
      "My answer is running late. I'll reply in this thread when it's my turn.",
    mentionResumed: "Thanks for waiting. Picking this up now.",
    mentionUnfinished: "I couldn't finish my answer. Please send it again.",
    storageLimit:
      "This installation's storage limit has too little room left, so this request was not taken. Ask an administrator to raise the limit",
    rolloutLowered:
      "This agent is turned off right now, so your request could not be handled.",
    workspaceToolsSharedChannel:
      "This channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
    taskChannelShared:
      "This task now continues on the web and posts nothing more here, because another organization joined this channel or was invited to it after the task began. To start a new one here, mention me again.",
    returnsUnconfirmed:
      "I couldn't post here what came back from the other agent, because Slack didn't confirm whether this channel is shared with another organization. Please continue in a new thread.",
    channelSharedAdmin:
      "Another organization joined one of this agent's channels or was invited to it. Routines that post there are paused, and connected tools and file uploads are off there. Once you've checked that its people may see what the agent posts, you can turn them on again in this agent's routines and channel settings",
    workspaceToolsRequester:
      "A guest or someone from another organization took part in this request, so tools connected to the workspace were not used",
    workspaceToolsUnconfirmed:
      "Slack could not confirm whether this channel is shared or who made this request, so tools connected to the workspace were not used",
    workspaceToolsEarlierRequester:
      "A guest or someone who could not be confirmed took part in this work, so connected tools cannot be used for now. Ask again later, or start this as new work",
    workspaceToolsAgentTurn:
      "A guest or someone who could not be confirmed took part in this work, so the agent did not use connected tools while carrying on by itself. It can go on once a member writes here",
    githubRefused:
      "A guest or someone who could not be confirmed took part in this work, so the GitHub tools (pull requests, issues, reviews, CI, pushes, workflows) were not used. They work when a workspace member asks next",
    ownAccountSignInAgent:
      "{servers}: your own account needs signing in to again, so this was done on the agent's account. Sign in again under My account in the web console",
    ownAccountSignInWorkspace:
      "{servers}: your own account needs signing in to again, so this was done on the workspace's account. Sign in again under My account in the web console",
    ownAccountNone: "{servers}: done on the agent's account",
    ownAccountSignIn:
      "You need to sign in again to {servers}. Do so under {account} in the web console, and it works from your next message",
    ownAccountPage: "My account",
    egressDenied:
      "Blocked addresses: {hosts}. Only a workspace admin can open them; an agent admin can ask for that",
    egressDeniedMore: "{hosts} and {count} more",
    egressDeniedWithheld:
      "Some outside addresses were blocked. An agent admin can see them in the console's Refusal log.",
    authorUnconfirmed:
      "Slack could not confirm who sent this message, so it was not handled. Please mention me again in a moment.",
    noApprover:
      "No one can approve this request, so it was not carried out. Please assign an admin to this agent.",
    noApproverChannel:
      "No one in this channel can approve this request, so it was not carried out. Ask an agent admin to join this channel and connect their Slack account.",
    requestsCancelledTeamChanged:
      "The agent's responsible team changed, so the request waiting for an answer was cancelled. If you still need it, please ask again.",
    approvalWaitParked:
      "This task paused while waiting for approval. It continues once the request is answered in its session on the web. With no answer by {time}, it stays paused and waiting: an answer still carries it on, and {continue}",
    approvalWaitReminder:
      "This task is paused, waiting for approval. It continues once the request is answered in its session on the web. With no answer by {time}, it stays paused, still waiting for one.",
    approvalWaitLastDay:
      "This task is paused, waiting for approval. When the request expires tomorrow, {time}, the task stays paused: an answer still carries it on, and {continue}",
    approvalWaitContinueThread:
      "writing in the same thread carries it on with the request declined.",
    approvalWaitContinueWeb:
      "writing in its session on the web carries it on with the request declined.",
    approvalWaitExpired:
      "The approval request expired, so this task is paused. Answering it now carries the task on, and {continue}",
    approvalWaitEnded:
      "Nobody answered the request before it expired, so this task stopped. Writing in its session carries it on.",
    approvalWaitCut:
      "A request expired with no answer, which cut off the work in progress. It may already have taken effect outside. I could not confirm whether it finished. Writing in its session carries it on.",
    proposalStart: "Start",
    proposalExpired:
      "This proposal expired and is closed. Mention me to ask again if you still need it",
    proposalAlreadyStarted:
      "This proposal has already started. See the progress message in the thread",
    proposalUnavailable:
      "This proposal can't start right now. Press again in a moment",
    proposalThreadTaken:
      "Another task is already open in this thread. Mention me in a new thread to ask again",
    proposalTooMuchText:
      "This proposal holds too much text to start. Mention me to ask for the task again",
    proposalRecordsGone:
      "The records this proposal came from were cleaned up, so it can't start. Mention me to ask for the task again",
    proposalNotStarted:
      "The task couldn't be started. Contact the agent's admin",
    proposalStartUnfinished:
      "Starting didn't finish just now. Press again in a moment to carry on",
    proposalTargetGone: "The original is gone, so it didn't start",
    proposalTargetClosed: "It was closed in the meantime, so it didn't start",
    proposalTargetUnread:
      "This can't be checked right now. Press again in a moment",
    proposalMembersOnly:
      "Only members of the workspace can start this proposal",
    proposalStartWordsUnread:
      "Your first reply couldn't be read again, so the task opened with the draft alone, without it",
    proposalLaterPostsUnread:
      "What was said in the thread after the card couldn't be read, so this started from the proposal alone. If anything changed, mention me in this thread and write it again",
    proposalLaterPostsNotRead:
      "What people say in threads isn't read in this channel, so this started from the proposal alone. If there's anything to add, mention me in this thread and write it.",
    lookAroundPostHeading:
      "The '{name}' look-around found {count} things worth doing. Press [Start] on a proposal in the thread to open its task.",
    lookAroundStartPost:
      "Started work from a look-around proposal. It goes on in this thread.",
    cleanupNoticeTask:
      "This task session hasn't been used for {days} days. It will be deleted after {time}, along with the files in its workspace. To keep it, write in this thread.",
    cleanupNoticeSession:
      "This session hasn't been used for {days} days. It will be deleted after {time}, along with the files in its workspace. To keep it, write in this thread.",
    cleanupHiddenTask:
      "This task session was deleted after going unused. An admin can restore it until {time}.",
    cleanupHiddenSession:
      "This session was deleted after going unused. An admin can restore it until {time}.",
    writeInNewThread: "Please write to me in a new thread.",
    cleanupDeferredTask:
      "This task session still has something to decide, so its cleanup was put off.",
    cleanupDeferredSession:
      "This session still has something to decide, so its cleanup was put off.",
    routineLabel: "Routine",
    routinePause: "Pause",
    routineResume: "Turn back on",
    routineSkipsContinue:
      "The routine '{name}' skipped {count} runs in a row. If this goes on, it pauses itself.",
    routinePausedMissed:
      "The routine '{name}' is paused. {count} runs in a row didn't go through. You can turn it back on in the web console.",
    routinePausedIgnored:
      "The look-around '{name}' is paused. {count} runs in a row that proposed work ran past their time with no one starting any. You can turn it back on with [Turn back on].",
    routinePausedRunTokenMax:
      "The routine '{name}' is paused. Its last run stopped past its per-run token maximum and {count} runs were skipped after it. You can turn it back on in the web console.",
    routinePausedThreadGone:
      "The routine '{name}' is paused. The thread it was made in could not be found, so {count} runs in a row didn't go through. You can turn it back on in the web console.",
    routinePausedMakerUnseen:
      "The routine '{name}' is paused. Whoever made it could not be confirmed as a member of this private channel. You can turn it back on in the web console.",
    routineSkippedMakerUnseen:
      "The routine '{name}' was skipped. Whoever made it could not be confirmed as a member of this private channel. It was a one-time run, so it will not run again.",
    routineRunInterrupted:
      "This run of the routine '{name}' was cut off. Press [Continue] on the cut-off turn or close the task. Until then, the next runs are skipped.",
    routineRunTokenMax:
      "This run stopped past its per-run token maximum ({tokens}). To carry on, write a line in this thread.",
    routineServerDown:
      "{count} runs of the routine '{name}' passed while the server was down, so they were skipped. The next run goes at its scheduled time.",
    followUpServerDown:
      "The time set to check this thread again passed while the server was down, so it was skipped. Ask again if it is still needed.",
    waitNotInDm:
      "I can't wait for a pull request and carry on in a DM. Ask me to run it as a task, and the task will wait and carry on.",
    followUpCancelled: "The scheduled check of this thread was cancelled.",
    followUpHeldQuiet:
      'I paused the reminder because this thread had no new post for 7 days. It stays in the list as "Paused". To pick it up again, mention me.',
    followUpHeldSame:
      'I paused the reminder because the same answer came three times in a row. It stays in the list as "Paused". To pick it up again, mention me.',
    routinePaused:
      "The routine is paused. You can turn it back on in the web console",
    routineAlreadyPaused: "This routine is already paused",
    routineDeleted: "This routine was deleted",
    routinePauseNoRight: "You don't have permission to pause this routine",
    routinePauseUnavailable:
      "The routine couldn't be paused right now. Press again in a moment",
    routineProposalAlreadyStarted: "This routine is already on",
    routineProposalNoRight:
      "You don't have permission to turn on a routine in this channel. Ask the agent's managing team to turn it on",
    routineProposalSharingUnconfirmed:
      "Couldn't check whether another organization shares this channel. Try again in a moment",
    routinePauseRunOver: "This run is already over",
    dockerBlock: "Block",
    dockerBlockAlready: "Docker is already blocked",
    dockerBlockNoRight:
      "You don't have permission to block Docker for this agent",
    dockerBlockUnavailable:
      "Docker couldn't be blocked right now. Press again in a moment",
    routineResumed: "The routine is back on",
    routineAlreadyOn: "This routine is already on",
    routineResumeNoRight:
      "You don't have permission to turn this routine back on",
    routineResumeUnlinked:
      "Only someone who linked their Slack account can turn it back on. Link yours in the web console",
    routineResumeInactive:
      "Your account or its link is inactive, so you can't turn it back on",
    routineResumeUnavailable:
      "The routine couldn't be turned back on right now. Press again in a moment",
    followUpStopped: "The one-time follow-up is stopped",
    followUpStopRefused:
      "It wasn't stopped: it is over, or you don't have permission",
    followUpStopUnlinked:
      "Only someone who linked their Slack account can stop it",
    followUpStopUnavailable:
      "It couldn't be stopped right now. Press again in a moment",
    routineRunEnded: "This run finished",
    routineRunStopped: "This run was stopped",
    routineRunFailed: "This run failed",
    routineRunSkipped: "This run was skipped",
    mcpAskExpired:
      "This question has closed because its time ran out. Ask again if it is still needed",
    mcpAskAlreadyChosen: "This question has already been answered",
    mcpAskNotYours: "Only the person who asked can answer this question",
    mcpAskChanged: "This button can't be handled. Please ask again",
    channelNowPublic:
      "This channel is now public, so everyone who can use this agent can now see its {count} sessions from this channel in the web console.",
    listenMentionOnly: "Only answer when mentioned here",
    listenUndo: "Undo",
    listenChanged:
      "{person} set this channel to \"only when mentioned\". I won't suggest things here first. Mention {bot} and I'll answer as before.",
    listenUndone: "{person} changed it back · I'll suggest things here again",
    listenUndoneAgentOff:
      "{person} changed it back · Speaking first is off for this agent, so no suggestions will go out",
    listenNoRight: "Only an agent admin or a workspace admin can change this.",
    listenAlready: "I already don't suggest things first in this channel",
    listenUndoAlready:
      "This channel's setting has already changed, so there is nothing to change back",
    listenUndoShared:
      "This channel is shared with another organization or has a pending invitation to one, so it can't be changed back here",
    listenUnavailable:
      "I couldn't change this channel's setting just now. Press again in a moment",
    agentAccountGuestPaused:
      "A guest or someone from another organization is in this channel, so tools here no longer use the agent's account. It stays paused until an agent admin or an admin turns it back on",
    agentAccountGuestPausedAdmin:
      "A guest or someone from another organization joined a channel, so the agent's account is paused there. It doesn't turn back on when they leave. To turn it back on, switch on the agent's account in this agent's channel settings",
    agentAccountGuestsLeftAdmin:
      "Every guest and everyone from another organization has left a channel where the agent's account was paused. To turn it back on, switch on the agent's account in this agent's channel settings",
  },
};

// Every refusal has a notice, so a new reason code cannot reach Slack as
// silence. A missing right reads differently for whoever pressed approve.
const NOTICE_FOR: Record<
  Exclude<AuthorizationReason, "ok">,
  SlackNoticeMessage | "noRight"
> = {
  unlinked: "connect",
  // Linking again is what clears a link that went stale.
  stale_link: "connect",
  role: "noRight",
  restricted_by_admin: "restrictedByAdmin",
  surface_ceiling: "noRight",
  surface_mismatch: "pressMismatch",
  shared_channel_off: "sharedChannelOff",
  agent_ceiling: "noRight",
  agent_private: "noRight",
  caller_limited: "noRight",
  disabled: "noRight",
  guest_disabled: "guestDisabled",
  // Slack's own events name the kind, so these are never told there.
  slack_account_unconfirmed: "noRight",
  slack_account_unreadable: "noRight",
  member_approval_only: "memberApprovalOnly",
  code_channel_only: "codeChannelOnly",
  external_user: "membersOnly",
  not_found: "outOfShare",
  // Slack has no field for a reason, so a reason-gated action is out of reach.
  justification_required: "noRight",
  credential_unbound: "credentialUnbound",
  self_approval: "noRight",
  // A key's refusal: no key acts on Slack, and it reads as not_found.
  private_channel_key: "outOfShare",
  cleaned_up: "outOfShare",
  conversation_hidden: "outOfShare",
  // Member and key rules: decided on the web, never for a Slack action.
  self_protected: "noRight",
  primary_owner: "noRight",
  last_admin: "noRight",
  emergency_admin: "noRight",
  scope_not_grantable: "noRight",
  // Conversation posts: judged on the web only until Slack opens them.
  conversation_archived: "noRight",
  listening_off: "noRight",
  // A member's turn-on of a stopped channel: decided on the web only.
  not_private_channel: "noRight",
  not_channel_member: "noRight",
  channel_member_unconfirmed: "noRight",
  // Access decisions: a person whose basis is missing or no longer valid
  // gets it back by linking again; the rest read as a missing right, and a
  // policy or membership that could not be read as a passing failure.
  requester_unresolved: "connect",
  requester_revoked: "connect",
  access_policy_denied: "noRight",
  personal_scope_unavailable: "noRight",
  personal_connection_unavailable: "noRight",
  delivery_audience_outside: "noRight",
  access_policy_unavailable: "failed",
  membership_stale: "failed",
  no_requester: "failed",
  error: "failed",
};

/** A notice before its reader is known: the words come in their language. */
export type SlackNotice = {
  message: SlackNoticeMessage;
  /** What a message's `{count}` stands for. */
  count?: number;
  /** What a message's `{time}` stands for, as a Slack date. */
  time?: Date;
  /** What a message's `{admins}` stands for. */
  admins?: NamedAdmins;
  /** The Slack channel a message's `{channel}` names, by its id. */
  channel?: string;
  /** A console page the line points to: where the person links their Slack account, or the agent list. */
  link_url?: string;
};

/**
 * The words of a cut-off turn's notice when its reason has words of its own:
 * what happened, and a note under it. Undefined for a lost lease's.
 */
export function slackCutOffWords(
  locale: UserLocale,
  reason: string | null | undefined,
): { said: string; note: string } | undefined {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  if (reason === TURN_WORKER_GONE_REASON) {
    return { said: copy.workerGone, note: copy.workerGoneNote };
  }
  if (reason === TURN_STORAGE_UNAVAILABLE_REASON) {
    return { said: copy.storageUnavailable, note: "" };
  }
  return undefined;
}

// A name is written by its owner: as Slack text it must not read as a mention
// or a link.
export const slackEscaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A Slack date each reader sees in their own time zone, UTC where Slack cannot. */
export function slackDateTime(at: Date): string {
  const seconds = Math.floor(at.getTime() / 1000);
  const fallback = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `<!date^${seconds}^{date_short_pretty} {time}|${fallback}>`;
}

/** A notice's words in one language, its `{count}`, `{time}`, `{channel}` and `{admins}` filled in. */
export function slackNoticeText(
  locale: UserLocale,
  notice: Pick<
    SlackNotice,
    "message" | "count" | "time" | "admins" | "channel"
  >,
): string {
  let text = withNamedAdmins(
    SLACK_NOTICE_MESSAGES[locale][notice.message],
    slackEscaped(namedAdminsText(locale, notice.admins)),
  );
  if (notice.count !== undefined) {
    text = text.replaceAll("{count}", String(notice.count));
  }
  if (notice.channel !== undefined) {
    text = text.replaceAll("{channel}", `<#${notice.channel}>`);
  }
  if (notice.time !== undefined) {
    if (Number.isNaN(notice.time.getTime())) {
      throw new RangeError("time must be a valid date");
    }
    text = text.replaceAll("{time}", slackDateTime(notice.time));
  }
  return text;
}

/**
 * The notice for a decision, or null when there is nothing to tell: an
 * allow, or a redact, whose summary and web link the channel shows instead.
 */
export function slackNoticeFor(
  decision: Pick<AuthorizationDecision, "outcome" | "reason_code">,
  action: SlackSurfaceAction,
  links: { connectUrl: string },
): SlackNotice | null {
  if (decision.outcome !== "deny" || decision.reason_code === "ok") {
    return null;
  }
  const key = NOTICE_FOR[decision.reason_code];
  if (key === "connect") {
    return { message: "connect", link_url: links.connectUrl };
  }
  if (key === "noRight") {
    return {
      message:
        action === "session.approve" ? "noApproveRight" : "noRequestRight",
    };
  }
  return { message: key };
}
const CALLER_LIMITED_NOTICE = {
  repository: "callerLimitedRepository",
  credential: "callerLimitedCredential",
  mcp_server: "callerLimitedMcpServer",
  tool: "callerLimitedTool",
} as const;

/** The line of a session refused by a limit on whoever asked for it. */
export function callerLimitedMessage(details: unknown) {
  const dimension = (details as { dimension?: unknown } | null)?.dimension;
  return CALLER_LIMITED_NOTICE[
    typeof dimension === "string" && dimension in CALLER_LIMITED_NOTICE
      ? (dimension as keyof typeof CALLER_LIMITED_NOTICE)
      : "tool"
  ];
}
