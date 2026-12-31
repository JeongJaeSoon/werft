export const agentRoutinesKo = {
  "agent.routines.intro": "정해진 시각마다 새 세션을 열어 하는 일입니다.",
  "agent.routines.openProposals": "열린 제안 {count}",
  "agent.routines.digest.title": "밤사이 루틴 모음",
  "agent.routines.digest.hint":
    "밤사이 실행한 루틴의 결과와 비용을 채널마다 한 번 더 모아 올립니다. 그 채널에 있는 사람은 비용도 봅니다.",
  "agent.routines.digest.hours": "모으는 시간",
  "agent.routines.digest.hoursHint":
    "끝나는 시각에 올립니다. 시간대는 {zone}입니다.",
  "agent.routines.digest.starts_at": "모으기 시작하는 시각",
  "agent.routines.digest.ends_at": "끝나고 올리는 시각",
  "agent.routines.digest.saved": "모음 설정을 저장했습니다.",
  "agent.routines.counts": "이 에이전트에 켜진 루틴 {on}개, 하루 예상 {runs}번",
  "agent.routines.create": "새 루틴",
  "agent.routines.loading": "루틴을 불러오는 중",
  "agent.routines.empty": "루틴이 없습니다",
  "agent.routines.emptyManager":
    "[새 루틴]으로 에이전트가 정해진 시각마다 Slack 채널에서 할 작업을 정하세요.",
  "agent.routines.emptyReader": "이 에이전트의 관리자가 만듭니다.",
  "agent.routines.column.name": "루틴",
  "agent.routines.column.kind": "종류",
  "agent.routines.column.schedule": "일정",
  "agent.routines.column.next": "다음",
  "agent.routines.column.state": "상태",
  "agent.routines.column.place": "보고 채널",
  "agent.routines.column.maker": "만든 사람",
  "agent.routines.kind.task": "일정",
  "agent.routines.kind.look_around": "둘러보기",
  "agent.routines.open": "{name} 열기",
  "agent.routines.state.on": "켜짐",
  "agent.routines.state.paused": "멈춤",
  "agent.routines.state.ended": "완료",
  "agent.routines.detail.ended":
    "한 번짜리 실행은 끝났습니다. 다시 하려면 새로 만드세요.",
  "agent.routines.state.unknown": "알 수 없음",
  "agent.routines.paused.person": "사람이 멈췄습니다.",
  "agent.routines.paused.managing_team_changed":
    "담당 팀이 바뀌어 멈췄습니다. 내용과 보내는 곳을 확인하고 켜세요.",
  "agent.routines.paused.channel_shared":
    "보내는 채널에 다른 조직이 들어왔거나 초대받아 멈췄습니다. 그 조직 사람이 봐도 되는 내용인지 확인하고 켜세요.",
  "agent.routines.paused.misses": "회차가 이어서 돌지 못해 스스로 멈췄습니다.",
  "agent.routines.paused.ignored":
    "제안을 낸 회차가 세 번 이어서 시작되지 않아 스스로 멈췄습니다.",
  "agent.routines.next.none": "—",
  "agent.routines.place.channel": "{channel}, 회차마다 새 스레드",
  "agent.routines.place.lookAround": "{channel} 맨 위, 그 채널 사람의 수신함",
  "agent.routines.place.inbox": "그 채널 사람의 수신함",
  "agent.routines.place.thread": "{channel}의 한 스레드",
  "agent.routines.maker.unknown": "알 수 없음",
  "agent.routines.schedule.once": "{date} {time} 한 번",
  "agent.routines.schedule.daily": "매일 {time}",
  "agent.routines.schedule.weekdays": "평일 {time}",
  "agent.routines.schedule.weekly": "매주 {days} {time}",
  "agent.routines.schedule.monthly": "매월 {day}일 {time}",
  "agent.routines.schedule.every_hours": "{date} {time}부터 {hours}시간마다",
  "agent.routines.schedule.unknown": "알 수 없는 일정",
  "agent.routines.schedule.zone": "{schedule} ({zone})",
  "agent.routines.pause": "멈춤",
  "agent.routines.resume": "다시 켜기",
  "agent.routines.delete": "삭제",
  "agent.routines.deleteRow": "이 루틴 삭제",
  "agent.routines.runs": "회차 기록",
  "agent.routines.paused": "멈췄습니다.",
  "agent.routines.alreadyPaused": "이미 멈춰 있었습니다.",
  "agent.routines.resumed": "다시 켰습니다. 다음 시각부터 돕니다.",
  "agent.routines.resumedUnposted":
    "다시 켰습니다. 다음 시각부터 돕니다. 이 채널에는 시작과 결과를 올리지 않습니다. 회차 기록에서 확인할 수 있습니다.",
  "agent.routines.alreadyOn": "이미 켜져 있었습니다.",
  "agent.routines.deleted": "삭제했습니다.",
  "agent.routines.created": "만들고 켰습니다.",
  "agent.routines.deleteTitle": "{name} 삭제",
  "agent.routines.deleteConsequence":
    "더는 회차를 열지 않고 목록에서 빠집니다. 회차 기록은 남고, 이미 열린 회차는 이어 갑니다. 되돌릴 수 없습니다.",
  "agent.routines.outsideChannel":
    "비공개 채널의 루틴은 그 채널에 있는 사람만 고치거나, 볼 채널을 바꾸거나, 실행하거나, 다시 켤 수 있습니다. 채널에 있는지 확인되지 않아, 지금은 멈추거나 삭제만 할 수 있습니다.",
  "agent.routines.menu": "{name} 메뉴",
  "agent.routines.edit": "고치기",
  "agent.routines.edited": "저장했습니다.",
  "agent.routines.runNow": "지금 실행",
  "agent.routines.runNow.off.open":
    "앞 회차가 아직 열려 있습니다. 끝나면 실행할 수 있습니다.",
  "agent.routines.runNow.off.stopped":
    "에이전트가 멈춰 있습니다. 에이전트를 다시 켜면 실행할 수 있습니다.",
  "agent.routines.runNow.off.budget":
    "에이전트의 월 예산이 0입니다. 예산을 정하면 실행할 수 있습니다.",
  "agent.routines.runNow.opened": "회차를 하나 열었습니다.",
  "agent.routines.runNow.running":
    "이미 도는 회차가 있어 새로 열지 않았습니다.",
  "agent.routines.runNow.blocked": "회차를 열지 않았습니다: {reason}",
  "agent.routines.refused.routine_changed":
    "그 사이 루틴이 바뀌어 저장하지 않았습니다. 적은 글은 그대로 있습니다. 그래도 바꾸려면 아래의 지금 내용을 보고 다시 저장하세요.",
  "agent.routines.refused.name_too_long":
    "가려진 부분을 빼고도 이름이 너무 길어 저장하지 않았습니다. 이름을 줄여 주세요.",
  "agent.routines.refused.hidden_part_missing":
    "가려진 부분의 표시가 저장하려는 글에 없어 저장하지 않았습니다.",
  "agent.routines.refused.hidden_part_unknown":
    "이 루틴에 없는 가림 표시가 글에 있어 저장하지 않았습니다. 그 표시를 삭제하고 다시 저장하세요.",
  "agent.routines.refused.hidden_part_uncovered":
    "앞뒤 글이 바뀌어 가려진 부분이 드러날 수 있어 저장하지 않았습니다. 표시 앞뒤의 글을 원래대로 두거나 표시를 삭제하세요.",
  "agent.routines.refused.agent_deleted":
    "에이전트가 삭제되어 이 루틴은 끝났습니다. 더는 고치거나 실행할 수 없습니다.",
  "agent.routines.refused.not_channel_member":
    "이 비공개 채널에 있는 사람만 여기에 루틴을 만들거나 고치거나 실행하거나 다시 켤 수 있습니다.",
  "agent.routines.refused.no_run_left":
    "한 번 도는 일정의 시각이 이미 지났습니다.",
  "agent.routines.refused.binding_not_channel":
    "Slack 채널을 고르세요. DM에는 만들 수 없습니다.",
  "agent.routines.refused.bad_time_zone": "이 서버가 모르는 시간대입니다.",
  "agent.routines.refused.bad_date": "달력에 없는 날짜입니다.",
  "agent.routines.refused.schedule": "돌 수 없는 일정입니다.",
  "agent.routines.refused.sharing_unconfirmed":
    "채널이 다른 조직과 공유됐는지 확인하지 못했습니다. 잠시 뒤 다시 해 주세요",
  "agent.routines.refused.channel_guests":
    "게스트나 다른 조직 사람이 있거나, 있는지 확인하지 못한 채널입니다. 다른 채널을 고르세요.",
  "agent.routines.detail.tokenMaxNone": "정하지 않음",
  "agent.routines.detail.instructions": "작업 내용",
  "agent.routines.detail.instructionsHidden":
    "이 에이전트를 읽을 수 있는 사람만 작업 내용을 봅니다.",
  "agent.routines.detail.madeFromSearch":
    "검색으로 찾은 글에서 만듦: {channels} ({day})",
  "agent.routines.detail.readOnly": "읽기만 합니다",
  "agent.routines.detail.nextRun": "다음 회차",
  "agent.routines.detail.pausedWhy": "멈춘 이유",
  "agent.routines.detail.sources": "확인 대상",
  "agent.routines.source.code": "{repository}의 코드",
  "agent.routines.source.issues": "{repository}의 이슈와 PR",
  "agent.routines.source.ci": "{repository}의 CI 결과",
  "agent.routines.source.connector": "워크스페이스 MCP 서버 {server}",
  "agent.routines.source.past_tasks": "이 에이전트의 지난 작업",
  "agent.routines.detail.runsAbout.look_around":
    "빈손인 회차는 채널에 글을 올리지 않고 여기에만 남습니다.",
  "agent.routines.detail.runsAbout.task":
    "정해진 시각마다 도는 회차와 그 결과가 여기에 남습니다.",
  "agent.routines.detail.loading": "회차 기록을 불러오는 중",
  "agent.routines.detail.empty": "아직 회차가 없습니다",
  "agent.routines.detail.more": "더 보기",
  "agent.routines.run.column.scheduled": "정해진 시각",
  "agent.routines.run.column.result": "결과",
  "agent.routines.run.column.session": "세션",
  "agent.routines.run.column.cost": "비용",
  "agent.routines.run.state.open": "실행 중",
  "agent.routines.run.state.ended": "완료",
  "agent.routines.run.state.skipped": "건너뜀",
  "agent.routines.run.state.failed": "실패",
  "agent.routines.run.state.unknown": "알 수 없음",
  "agent.routines.run.serverDown": "서버가 쉼, {count}번",
  "agent.routines.run.manual": "직접 실행",
  "agent.routines.run.reason.previous_run_open":
    "앞 회차가 아직 열려 있었습니다",
  "agent.routines.run.reason.failed": "회차가 실패했습니다",
  "agent.routines.run.reason.agent_stopped": "에이전트가 정지되어 있었습니다",
  "agent.routines.run.reason.no_agent_manager":
    "에이전트에 관리자가 없었습니다",
  "agent.routines.run.reason.place_unreachable":
    "채널이나 스레드에 닿지 못했습니다",
  "agent.routines.run.reason.thread_work_stopped":
    "스레드의 세션이 멈춰 있었습니다",
  "agent.routines.run.reason.budget_refused": "에이전트 예산이 모자랐습니다",
  "agent.routines.run.reason.budget_zero":
    "에이전트에 월 예산이 없어 건너뛰었습니다",
  "agent.routines.run.reason.provider_refused":
    "모델 연결에 문제가 있어 이번 회차를 건너뛰었습니다. 워크스페이스 오너에게 알려 주세요.",
  "agent.routines.run.reason.membership_unconfirmed":
    "채널에 누가 있는지 확인하지 못했습니다",
  "agent.routines.run.reason.guest_instructions":
    "게스트가 만든 루틴이라 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
  "agent.routines.run.reason.writer_unconfirmed":
    "만든 사람이 멤버인지 확인할 수 없어 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
  "agent.routines.state.budget": "예산으로 멈춤",
  "agent.routines.held.budget_refused":
    "예산이 모자라 회차가 돌지 않습니다. 예산이 풀리면 다시 돕니다.",
  "agent.routines.held.budget_zero": "월 예산이 없어 회차가 돌지 않습니다.",
  "agent.routines.held.read": "작업 내용 확인하기",
  "agent.routines.held.title": "작업 내용을 확인하고 저장하세요",
  "agent.routines.held.hint":
    "저장하면 이 작업 내용은 저장한 사람이 시킨 일이 되고, 다음 회차부터 그대로 보냅니다.",
  "agent.routines.held.save": "저장",
  "agent.routines.run.reason.channel_shared":
    "다른 조직에 공유했거나 초대 중인 채널이었습니다",
  "agent.routines.run.reason.sharing_unconfirmed":
    "채널이 다른 조직과 공유됐는지 확인하지 못했습니다",
  "agent.routines.run.reason.channel_guests":
    "채널에 게스트나 다른 조직 사람이 있거나, 있는지 확인하지 못했습니다",
  "agent.routines.run.reason.packages_unread":
    "저장소의 패키지를 확인하지 못했거나, 에이전트의 GitHub 설정에서 저장소가 꺼져 있었습니다",
  "agent.routines.run.reason.unchanged": "바뀐 게 없어 열지 않음",
  "agent.routines.run.reason.no_sources": "볼 곳이 없어 열지 않음",
  "agent.routines.sources.none":
    "아직 고른 곳이 없습니다. 볼 채널을 고르면 다음 실행부터 봅니다.",
  "agent.routines.run.reason.source_unreadable":
    "에이전트가 읽을 수 없는 볼 곳이 있었습니다",
  "agent.routines.run.reason.awaited_input":
    "회차가 승인이나 답을 기다려 닫았습니다",
  "agent.routines.run.reason.source_deleted":
    "근거가 된 글이 지워져 닫았습니다",
  "agent.routines.run.refusedUnanswered":
    "승인이나 답이 필요해 실행하지 않은 호출 {count}건",
  "agent.routines.run.pausedForInput":
    "승인이나 답을 기다리며 멈췄습니다. 에이전트 관리자가 답하면 이어 갑니다.",
  "agent.routines.run.skippedBehindInput":
    "그때 세션이 승인이나 답을 기다리며 멈춰 있었습니다.",
  "agent.routines.run.pausedForTokens":
    "토큰을 많이 써서 멈췄습니다. 스레드에 한 줄 남기면 이어 갑니다.",
  "agent.routines.run.openSession": "세션 열기",
  "agent.routines.run.foundNothing": "찾은 것 없음",
  "agent.routines.run.proposals.untouched":
    "제안 {count}건 · 아직 아무도 시작 안 함",
  "agent.routines.run.proposals.count": "제안 {count}건",
  "agent.routines.run.proposals.open": "열림 {count}",
  "agent.routines.run.proposals.started": "시작됨 {count}",
  "agent.routines.run.proposals.expired": "만료됨 {count}",
  "agent.routines.run.proposals.withdrawn": "거둠 {count}",
  "agent.routines.run.unposted": "채널에 올라가지 못한 제안 {count}건",
  "agent.routines.run.unposted.channelShared":
    "다른 조직에 공유했거나 초대 중인 채널 {count}",
  "agent.routines.run.unposted.sharingUnconfirmed":
    "채널이 다른 조직과 공유됐는지 확인하지 못함 {count}",
  "agent.routines.run.unposted.refused":
    "Slack이 받지 않아 다음 회차에 다시 제안할 수 있음 {count}",
  "agent.routines.run.unread":
    "바뀌었는지 GitHub에서 읽지 못해 다음 회차에 다시 볼 대상 {count}",
  "agent.routines.month": "이번 달",
  "agent.routines.month.counts":
    "회차 {runs} · 제안 {proposals} · 시작됨 {started}",
  "agent.routines.month.cost": "회차에 든 비용 {cost}",
  "agent.routines.month.teamSince": "담당 팀이 바뀐 {at}부터 셈",
  "agent.routines.proposals.title": "대기 중인 제안",
  "agent.routines.proposals.expires": "만료",
  "agent.routines.proposals.doneWhen": "끝났다고 볼 때:",
  "agent.routines.proposals.inInbox": "수신함에서 보기",
  "agent.routines.proposals.lookedAt": "본 곳: {channels} (지난 하루)",
  "agent.routines.run.proposals.noneUp": "제안 {count}건 · 올리지 못함",
  "agent.routines.run.channelSkipped": "{channel} 건너뜀:",
  "agent.routines.run.channel.private_channel":
    "비공개 채널이거나 에이전트에게 보이지 않음",
  "agent.routines.run.channel.external_shared": "다른 회사와 공유된 채널",
  "agent.routines.run.channel.sharing_unconfirmed":
    "다른 회사와 공유됐는지 확인하지 못함",
  "agent.routines.run.channel.channel_off": "이 채널에서 에이전트가 꺼져 있음",
  "agent.routines.run.channel.not_in_channel":
    "에이전트가 채널에 들어가 있지 않음",
  "agent.routines.run.channel.outsiders_here":
    "제안을 올릴 채널에 회사 밖 사람이 있음",
  "agent.routines.run.channel.unavailable": "제때 읽지 못함",
  "agent.routines.run.unreadPlace": "보지 못함 · {place}:",
  "agent.routines.run.unreadPlace.only": "보지 못함 · {place}",
  "agent.routines.run.unreadPlace.refused": "GitHub이 읽기를 거절함",
  "agent.routines.run.unreadPlace.failed": "읽다가 실패함",
  "agent.routines.run.unreadPlace.not_read": "이 회차에는 읽지 않음",
  "agent.routines.run.unreadPlace.turned_off":
    "에이전트 설정에서 꺼졌거나 빠짐",
  "agent.routines.run.unreadPlace.not_yet": "아직 볼 수 없음",
  "agent.routines.source.channels": "Slack 채널 {channels}",
  "agent.routines.place.home": "홈 채널 {channel}",
  "agent.routines.place.homeWhy":
    "다른 채널을 보는 둘러보기는 홈 채널에 제안합니다",
  "agent.routines.place.noHome": "홈 채널이 없음",
  "agent.routines.pick.title": "볼 채널",
  "agent.routines.pick.hint":
    "공개 채널만 고를 수 있습니다. 들어가지 않은 채널을 고르면 에이전트가 그 채널에 들어가고, 채널 사람들에게 보입니다.",
  "agent.routines.pick.joins": "고르면 들어감",
  "agent.routines.pick.joining":
    "고르면 에이전트가 이 채널에 들어가고, 부를 때만 답합니다.",
  "agent.routines.pick.home":
    "다른 채널을 고르면 제안은 홈 채널 {channel}에 올라갑니다.",
  "agent.routines.pick.noHome":
    "다른 채널을 고르면 제안은 홈 채널에 올라갑니다. 아직 홈 채널이 없습니다.",
  "agent.routines.pick.withheld":
    "이 둘러보기가 보는 채널 중에 내가 볼 수 없는 곳이 있습니다. 그 채널은 이 목록에 나오지 않고, 저장해도 그대로 남습니다.",
  "agent.routines.pick.refused": "{channel} 채널은 넣지 못했습니다:",
  "agent.routines.pick.saved": "볼 채널을 저장했습니다.",
  "agent.routines.channel.private_channel": "비공개 채널이라 고를 수 없음",
  "agent.routines.channel.external_shared": "다른 회사와 공유되어 고를 수 없음",
  "agent.routines.channel.sharing_unconfirmed":
    "다른 회사와 공유됐는지 확인하지 못함",
  "agent.routines.channel.channel_off": "에이전트를 꺼 두어 고를 수 없음",
  "agent.routines.channel.not_in_channel": "에이전트가 채널에 들어가지 못함",
  "agent.routines.channel.outsiders_here":
    "이 실행의 채널에 게스트나 다른 회사 사람이 있거나, 있는지 확인하지 못함",
  "agent.routines.channel.unavailable": "제때 읽지 못함",
  "agent.routines.unposted.title": "게시 실패한 제안",
  "agent.routines.unposted.no_home":
    "홈 채널이 없어 Slack에 올리지 못했습니다. 홈 채널을 정하면 다음 실행부터 올립니다.",
  "agent.routines.unposted.home_off":
    "홈 채널에서 에이전트를 꺼 두어 Slack에 올리지 못했습니다. 켜면 다음 실행부터 올립니다.",
  "agent.routines.unposted.home_archived":
    "홈 채널이 Slack에서 보관되어 올리지 못했습니다. 홈 채널을 새로 고르면 다음 실행부터 올립니다.",
  "agent.routines.unposted.home_outsiders":
    "홈 채널에 게스트나 다른 회사 사람이 있어 Slack에 올리지 않았습니다. 다른 채널에서 본 내용이 들어 있습니다.",
  "agent.routines.unposted.home_unconfirmed":
    "홈 채널에 게스트나 다른 회사 사람이 있는지 확인하지 못해 Slack에 올리지 않았습니다. 다른 채널에서 본 내용이 들어 있습니다.",
  "agent.routines.unposted.unposted":
    "Slack에 올리지 못했습니다. 다음 실행에서 다시 제안할 수 있습니다.",
  "agent.routines.unposted.setHome": "홈 채널 정하기",
  "agent.routines.form.title": "루틴 만들기",
  "agent.routines.form.hint":
    "회차마다 고른 채널 맨 위에 공지 한 줄을 올리고, 그 스레드에서 새 세션을 엽니다.",
  "agent.routines.form.editTitle": "루틴 고치기",
  "agent.routines.form.editHint":
    "저장하면 이 작업 내용은 저장한 사람이 시킨 일이 되고, 다음 회차부터 고친 대로 돕니다. 이미 도는 회차는 앞의 작업 내용으로 끝납니다.",
  "agent.routines.form.now": "지금 저장된 내용",
  "agent.routines.form.name": "이름",
  "agent.routines.form.instructions": "작업 내용",
  "agent.routines.form.instructionsHint":
    "회차마다 에이전트에게 보내는 글입니다.",
  "agent.routines.form.hiddenHint":
    "이름과 작업 내용에서 다른 사람이 적은 글 가운데 가림 규칙에 걸린 부분은 표시로 보입니다. 표시를 그대로 두면 원래 글도 그대로 남습니다.",
  "agent.routines.form.hiddenMissing": "가려진 부분이 없어집니다",
  "agent.routines.form.hiddenMissingHint":
    "이대로 저장하면 이 표시에 있던 원래 글은 되돌릴 수 없습니다. 남기려면 표시를 다시 넣고 저장하세요.",
  "agent.routines.form.hiddenDrop": "가려진 부분 없이 저장",
  "agent.routines.form.kind": "반복",
  "agent.routines.form.kind.once": "한 번",
  "agent.routines.form.kind.daily": "매일",
  "agent.routines.form.kind.weekdays": "평일",
  "agent.routines.form.kind.weekly": "매주 고른 요일",
  "agent.routines.form.kind.monthly": "매월 고른 날",
  "agent.routines.form.kind.every_hours": "실행 간격(시간)",
  "agent.routines.form.date": "날짜",
  "agent.routines.form.startDate": "시작 날짜",
  "agent.routines.form.time": "시각",
  "agent.routines.form.days": "요일",
  "agent.routines.form.day": "매월 실행일",
  "agent.routines.form.hours": "실행 간격(시간)",
  "agent.routines.form.zone": "시간대",
  "agent.routines.form.zoneHint": "날짜와 시각은 이 시간대의 현지 시각입니다.",
  "agent.routines.form.channel": "채널",
  "agent.routines.form.channelPick": "채널을 고르세요",
  "agent.routines.form.noChannels":
    "이 에이전트에 연결된 Slack 채널이 없습니다. Slack 화면에서 채널을 연결하세요.",
  "agent.routines.form.tokenMax": "회차당 최대 토큰",
  "agent.routines.form.tokenMaxHint":
    "비워 두면 정하지 않습니다. 넣으면 회차가 이 수를 넘겼을 때 하던 턴을 마치고 멈추고, 스레드에 한 줄 남기면 이어 갑니다.",
  "agent.routines.form.start": "시작",
  "agent.routines.form.needName": "이름을 넣으세요.",
  "agent.routines.form.nameTooLong": "이름은 {max}자까지입니다.",
  "agent.routines.form.needInstructions": "작업 내용을 넣으세요.",
  "agent.routines.form.instructionsTooLong": "작업 내용은 {max}KB까지입니다.",
  "agent.routines.form.needDate": "날짜를 고르세요.",
  "agent.routines.form.needTime": "시각을 고르세요.",
  "agent.routines.form.needDays": "요일을 하나 이상 고르세요.",
  "agent.routines.form.badDay": "1에서 31 사이의 수를 넣으세요.",
  "agent.routines.form.badHours": "1 이상의 정수를 넣으세요.",
  "agent.routines.form.needChannel": "채널을 고르세요.",
  "agent.routines.form.badTokenMax": "1 이상의 정수를 넣거나 비워 두세요.",
  "agent.routines.form.tokenMaxTooBig": "{max} 이하의 정수를 넣으세요.",
} as const;

export const agentRoutinesEn: Record<keyof typeof agentRoutinesKo, string> = {
  "agent.routines.intro":
    "Work it does by opening a new session at each scheduled time.",
  "agent.routines.openProposals": "Open proposals {count}",
  "agent.routines.digest.title": "Overnight digest",
  "agent.routines.digest.hint":
    "Posts the results and costs of the routines that ran overnight once more, together, in each channel. People in the channel see the costs too.",
  "agent.routines.digest.hours": "Hours covered",
  "agent.routines.digest.hoursHint":
    "Posted when they end. The time zone is {zone}.",
  "agent.routines.digest.starts_at": "Covers runs from",
  "agent.routines.digest.ends_at": "Ends and is posted at",
  "agent.routines.digest.saved": "Digest setting saved.",
  "agent.routines.counts":
    "Turned on for this agent: {on}. Expected runs a day: {runs}.",
  "agent.routines.create": "New routine",
  "agent.routines.loading": "Loading routines",
  "agent.routines.empty": "No routines",
  "agent.routines.emptyManager":
    "Use New routine to give the agent a task in a Slack channel at set times.",
  "agent.routines.emptyReader": "The agent's managers create them.",
  "agent.routines.column.name": "Routine",
  "agent.routines.column.kind": "Kind",
  "agent.routines.column.schedule": "Schedule",
  "agent.routines.column.next": "Next",
  "agent.routines.column.state": "Status",
  "agent.routines.column.place": "Report channel",
  "agent.routines.column.maker": "Created by",
  "agent.routines.kind.task": "Scheduled",
  "agent.routines.kind.look_around": "Look-around",
  "agent.routines.open": "Open {name}",
  "agent.routines.state.on": "On",
  "agent.routines.state.paused": "Paused",
  "agent.routines.state.ended": "Finished",
  "agent.routines.detail.ended":
    "This one-time run is over. To run it again, make a new one.",
  "agent.routines.state.unknown": "Unknown",
  "agent.routines.paused.managing_team_changed":
    "Paused because the responsible team changed. Check what it does and where it reports, then turn it on.",
  "agent.routines.paused.channel_shared":
    "Paused because another organization joined the channel it posts in, or was invited to it. Check that its people may see what it says, then turn it on.",
  "agent.routines.paused.person": "Paused by a person.",
  "agent.routines.paused.misses":
    "Paused itself after runs in a row could not run.",
  "agent.routines.paused.ignored":
    "Paused itself after three runs in a row proposed work no one started.",
  "agent.routines.next.none": "—",
  "agent.routines.place.channel": "{channel}, a new thread each run",
  "agent.routines.place.lookAround":
    "The top of {channel}, the inbox of that channel's people",
  "agent.routines.place.inbox": "The inbox of that channel's people",
  "agent.routines.place.thread": "A thread in {channel}",
  "agent.routines.maker.unknown": "Unknown",
  "agent.routines.schedule.once": "Once on {date} at {time}",
  "agent.routines.schedule.daily": "Every day at {time}",
  "agent.routines.schedule.weekdays": "Weekdays at {time}",
  "agent.routines.schedule.weekly": "Every {days} at {time}",
  "agent.routines.schedule.monthly": "Day {day} of each month at {time}",
  "agent.routines.schedule.every_hours":
    "Every {hours} hours from {date} {time}",
  "agent.routines.schedule.unknown": "Unknown schedule",
  "agent.routines.schedule.zone": "{schedule} ({zone})",
  "agent.routines.pause": "Pause",
  "agent.routines.resume": "Turn on again",
  "agent.routines.delete": "Delete",
  "agent.routines.deleteRow": "Delete this routine",
  "agent.routines.runs": "Runs",
  "agent.routines.paused": "Paused.",
  "agent.routines.alreadyPaused": "It was paused already.",
  "agent.routines.resumed": "On again. It runs from its next scheduled time.",
  "agent.routines.resumedUnposted":
    "On again. It runs from its next scheduled time. Its starts and results are not posted in this channel. See them under Runs.",
  "agent.routines.alreadyOn": "It was on already.",
  "agent.routines.deleted": "Deleted.",
  "agent.routines.created": "Created and on.",
  "agent.routines.deleteTitle": "Delete {name}",
  "agent.routines.deleteConsequence":
    "It opens no more runs and leaves the list. Its runs stay on record, and a run already open goes on. This cannot be undone.",
  "agent.routines.outsideChannel":
    "Only people in a private channel can edit its routines, change the channels they watch, run them or turn them on. You are not confirmed to be in this one's channel, so for now you can only pause or delete it.",
  "agent.routines.menu": "{name} menu",
  "agent.routines.edit": "Edit",
  "agent.routines.edited": "Saved.",
  "agent.routines.runNow": "Run now",
  "agent.routines.runNow.off.open":
    "The previous run is still open. You can run it once that ends.",
  "agent.routines.runNow.off.stopped":
    "The agent is stopped. You can run it once the agent is on again.",
  "agent.routines.runNow.off.budget":
    "The agent's monthly budget is 0. You can run it once a budget is set.",
  "agent.routines.runNow.opened": "Opened a run.",
  "agent.routines.runNow.running":
    "No new run was opened: one is running already.",
  "agent.routines.runNow.blocked": "No run was opened: {reason}",
  "agent.routines.refused.routine_changed":
    "Not saved: the routine changed in the meantime. What you wrote is still here. To change it anyway, look at what it says now below and save again.",
  "agent.routines.refused.name_too_long":
    "Not saved: the name is too long even without its hidden parts. Shorten it.",
  "agent.routines.refused.hidden_part_missing":
    "Not saved: the mark of a hidden part is missing from what you wrote.",
  "agent.routines.refused.hidden_part_unknown":
    "Not saved: the text has a mark that stands for nothing in this routine. Delete that mark and save again.",
  "agent.routines.refused.hidden_part_uncovered":
    "Not saved: with the words around it changed, a hidden part could show. Leave the words next to its mark as they were, or delete the mark.",
  "agent.routines.refused.agent_deleted":
    "This routine ended because its agent was deleted. It can't be changed or run anymore.",
  "agent.routines.refused.not_channel_member":
    "Only someone in this private channel can make, edit, run or turn on a routine here.",
  "agent.routines.refused.no_run_left":
    "The time of this one-time schedule has passed.",
  "agent.routines.refused.binding_not_channel":
    "Choose a Slack channel. A DM cannot have one.",
  "agent.routines.refused.bad_time_zone":
    "This server does not know that time zone.",
  "agent.routines.refused.bad_date": "That date is not on the calendar.",
  "agent.routines.refused.schedule": "That schedule can never run.",
  "agent.routines.refused.sharing_unconfirmed":
    "Couldn't check whether another organization shares this channel. Try again in a moment",
  "agent.routines.refused.channel_guests":
    "A guest or someone from another organization is in this channel, or we couldn't check. Choose another channel.",
  "agent.routines.detail.tokenMaxNone": "Not set",
  "agent.routines.detail.instructions": "Task",
  "agent.routines.detail.instructionsHidden":
    "Only people who can read this agent see the task.",
  "agent.routines.detail.madeFromSearch":
    "Made from posts found by search: {channels} ({day})",
  "agent.routines.detail.readOnly": "Read-only",
  "agent.routines.detail.nextRun": "Next run",
  "agent.routines.detail.pausedWhy": "Paused because",
  "agent.routines.detail.sources": "Sources",
  "agent.routines.source.code": "The code of {repository}",
  "agent.routines.source.issues": "Issues and pull requests of {repository}",
  "agent.routines.source.ci": "CI results of {repository}",
  "agent.routines.source.connector": "Workspace MCP server {server}",
  "agent.routines.source.past_tasks": "This agent's past tasks",
  "agent.routines.detail.runsAbout.look_around":
    "A run that finds nothing posts nothing and is recorded here only.",
  "agent.routines.detail.runsAbout.task":
    "The runs of each scheduled time and how they went are recorded here.",
  "agent.routines.detail.loading": "Loading runs",
  "agent.routines.detail.empty": "No runs yet",
  "agent.routines.detail.more": "Show more",
  "agent.routines.run.column.scheduled": "Scheduled for",
  "agent.routines.run.column.result": "Result",
  "agent.routines.run.column.session": "Session",
  "agent.routines.run.column.cost": "Cost",
  "agent.routines.run.state.open": "Running",
  "agent.routines.run.state.ended": "Finished",
  "agent.routines.run.state.skipped": "Skipped",
  "agent.routines.run.state.failed": "Failed",
  "agent.routines.run.state.unknown": "Unknown",
  "agent.routines.run.serverDown": "Server down, {count} times",
  "agent.routines.run.manual": "Run by hand",
  "agent.routines.run.reason.previous_run_open":
    "The previous run was still open",
  "agent.routines.run.reason.failed": "The run failed",
  "agent.routines.run.reason.agent_stopped": "The agent was stopped",
  "agent.routines.run.reason.no_agent_manager": "The agent had no manager",
  "agent.routines.run.reason.place_unreachable":
    "The channel or thread could not be reached",
  "agent.routines.run.reason.thread_work_stopped":
    "The thread's session was stopped",
  "agent.routines.run.reason.budget_refused": "The agent's budget ran short",
  "agent.routines.run.reason.budget_zero":
    "Skipped because the agent has no monthly budget",
  "agent.routines.run.reason.provider_refused":
    "This run was skipped because of a problem with the model connection. Please let a workspace owner know.",
  "agent.routines.run.reason.membership_unconfirmed":
    "Could not check who is in the channel",
  "agent.routines.run.reason.guest_instructions":
    "Stopped because a guest made this routine. It runs again once a member checks and saves it.",
  "agent.routines.run.reason.writer_unconfirmed":
    "Stopped because it can't be confirmed that a member made this routine. It runs again once a member checks and saves it.",
  "agent.routines.state.budget": "Stopped by the budget",
  "agent.routines.held.budget_refused":
    "The budget is short, so no run goes through. Runs go again once the budget has room.",
  "agent.routines.held.budget_zero":
    "The agent has no monthly budget, so no run goes through.",
  "agent.routines.held.read": "Check the task",
  "agent.routines.held.title": "Check the task and save it",
  "agent.routines.held.hint":
    "Once saved, the task is asked for by whoever saved it, and is sent as it reads from the next run on.",
  "agent.routines.held.save": "Save",
  "agent.routines.run.reason.channel_shared":
    "The channel was shared with another organization, or an invitation was pending",
  "agent.routines.run.reason.sharing_unconfirmed":
    "Could not check whether another organization shares the channel",
  "agent.routines.run.reason.channel_guests":
    "A guest or someone from another organization was in the channel, or we couldn't check",
  "agent.routines.run.reason.packages_unread":
    "Could not check the repository's packages, or the repository was off in the agent's GitHub settings",
  "agent.routines.run.reason.unchanged": "Nothing changed, not started",
  "agent.routines.run.reason.no_sources": "Nothing to look at, not started",
  "agent.routines.sources.none":
    "Nothing chosen yet. Choose channels to watch and the next run looks at them.",
  "agent.routines.run.reason.source_unreadable":
    "The agent could not read a place it watches",
  "agent.routines.run.reason.awaited_input":
    "Closed: the run waited for an approval or an answer",
  "agent.routines.run.reason.source_deleted":
    "Closed: a message the run was based on was deleted",
  "agent.routines.run.refusedUnanswered":
    "Calls not run because they needed approval or an answer: {count}",
  "agent.routines.run.pausedForInput":
    "Paused to wait for an approval or an answer. It goes on once an agent manager answers.",
  "agent.routines.run.skippedBehindInput":
    "At that time the session was paused to wait for an approval or an answer.",
  "agent.routines.run.pausedForTokens":
    "Paused because it used a lot of tokens. A line in the thread carries it on.",
  "agent.routines.run.openSession": "Open session",
  "agent.routines.run.foundNothing": "Nothing found",
  "agent.routines.run.proposals.untouched":
    "Proposals: {count} · nobody has started one",
  "agent.routines.run.proposals.count": "Proposals: {count}",
  "agent.routines.run.proposals.open": "open {count}",
  "agent.routines.run.proposals.started": "started {count}",
  "agent.routines.run.proposals.expired": "expired {count}",
  "agent.routines.run.proposals.withdrawn": "withdrawn {count}",
  "agent.routines.run.unposted":
    "Proposals that did not go up in the channel: {count}",
  "agent.routines.run.unposted.channelShared":
    "channel shared with another organization, or an invitation pending {count}",
  "agent.routines.run.unposted.sharingUnconfirmed":
    "could not check whether another organization shares the channel {count}",
  "agent.routines.run.unposted.refused":
    "Slack did not take it, can be proposed again next run {count}",
  "agent.routines.run.unread":
    "could not read from GitHub whether it changed, looked at again next run {count}",
  "agent.routines.month": "This month",
  "agent.routines.month.counts":
    "Runs {runs} · Proposals {proposals} · Started {started}",
  "agent.routines.month.cost": "Cost of the runs {cost}",
  "agent.routines.month.teamSince":
    "Counted from {at}, when the responsible team changed",
  "agent.routines.proposals.title": "Pending proposals",
  "agent.routines.proposals.expires": "Expires",
  "agent.routines.proposals.doneWhen": "Done when:",
  "agent.routines.proposals.inInbox": "View in inbox",
  "agent.routines.proposals.lookedAt": "Looked at: {channels} (last day)",
  "agent.routines.run.proposals.noneUp": "Proposals: {count} · not posted",
  "agent.routines.run.channelSkipped": "Skipped {channel}:",
  "agent.routines.run.channel.private_channel":
    "it is private, or the agent cannot see it",
  "agent.routines.run.channel.external_shared": "another company shares it",
  "agent.routines.run.channel.sharing_unconfirmed":
    "whether another company shares it could not be checked",
  "agent.routines.run.channel.channel_off": "the agent is turned off there",
  "agent.routines.run.channel.not_in_channel": "the agent is not in it",
  "agent.routines.run.channel.outsiders_here":
    "someone from outside the company is in the channel proposals go to",
  "agent.routines.run.channel.unavailable": "it could not be read in time",
  "agent.routines.run.unreadPlace": "Not looked at · {place}:",
  "agent.routines.run.unreadPlace.only": "Not looked at · {place}",
  "agent.routines.run.unreadPlace.refused": "GitHub refused the read",
  "agent.routines.run.unreadPlace.failed": "reading it failed",
  "agent.routines.run.unreadPlace.not_read": "not read in this run",
  "agent.routines.run.unreadPlace.turned_off":
    "turned off or removed in the agent's settings",
  "agent.routines.run.unreadPlace.not_yet": "it cannot be read yet",
  "agent.routines.source.channels": "Slack channels {channels}",
  "agent.routines.place.home": "Home channel {channel}",
  "agent.routines.place.homeWhy":
    "A look-around that watches other channels proposes in the home channel",
  "agent.routines.place.noHome": "No home channel",
  "agent.routines.pick.title": "Channels to watch",
  "agent.routines.pick.hint":
    "Only public channels can be picked. If the agent hasn't joined one, it joins, and people in the channel see that.",
  "agent.routines.pick.joins": "Joins when picked",
  "agent.routines.pick.joining":
    "Once picked, the agent joins this channel and answers only when mentioned.",
  "agent.routines.pick.home":
    "Once another channel is picked, proposals go to the home channel {channel}.",
  "agent.routines.pick.noHome":
    "Once another channel is picked, proposals go to the home channel. There is no home channel yet.",
  "agent.routines.pick.withheld":
    "This look-around also watches channels you can't see. They aren't in this list, and saving keeps them.",
  "agent.routines.pick.refused": "{channel} was not added:",
  "agent.routines.pick.saved": "The channels to watch are saved.",
  "agent.routines.channel.private_channel": "Private channel, can't be picked",
  "agent.routines.channel.external_shared":
    "Shared with another company, can't be picked",
  "agent.routines.channel.sharing_unconfirmed":
    "Could not check whether another company shares it",
  "agent.routines.channel.channel_off":
    "The agent is off here, can't be picked",
  "agent.routines.channel.not_in_channel": "The agent could not join it",
  "agent.routines.channel.outsiders_here":
    "The channel of this run has guests or people from another company, or that could not be checked",
  "agent.routines.channel.unavailable": "Could not be read in time",
  "agent.routines.unposted.title": "Proposals that failed to post",
  "agent.routines.unposted.no_home":
    "There is no home channel, so it wasn't posted to Slack. Set one and the next run posts there.",
  "agent.routines.unposted.home_off":
    "The agent is off in the home channel, so it wasn't posted to Slack. Turn it on and the next run posts there.",
  "agent.routines.unposted.home_archived":
    "The home channel is archived in Slack, so it wasn't posted. Choose a new home channel and the next run posts there.",
  "agent.routines.unposted.home_outsiders":
    "It wasn't posted to Slack because the home channel has guests or people from another company, and it includes what the agent saw in other channels.",
  "agent.routines.unposted.home_unconfirmed":
    "It wasn't posted to Slack because it could not be checked whether the home channel has guests or people from another company, and it includes what the agent saw in other channels.",
  "agent.routines.unposted.unposted":
    "It could not be posted to Slack. The next run may propose it again.",
  "agent.routines.unposted.setHome": "Set a home channel",
  "agent.routines.form.title": "Create a routine",
  "agent.routines.form.hint":
    "Each run posts one notice at the top of the chosen channel and opens a new session in its thread.",
  "agent.routines.form.editTitle": "Edit routine",
  "agent.routines.form.editHint":
    "Once saved, the task is asked for by whoever saved it, and runs follow the change from the next one on. A run already open finishes with the task it was given.",
  "agent.routines.form.now": "What is saved now",
  "agent.routines.form.name": "Name",
  "agent.routines.form.instructions": "Task",
  "agent.routines.form.instructionsHint": "What the agent is sent at each run.",
  "agent.routines.form.hiddenHint":
    "Parts of the name and the task that someone else wrote and the masking rules hide appear as marks. Leave a mark where it is and the original text stays.",
  "agent.routines.form.hiddenMissing": "Hidden parts will be lost",
  "agent.routines.form.hiddenMissingHint":
    "If you save like this, the original text behind these marks can't be restored. To keep it, put the marks back and save.",
  "agent.routines.form.hiddenDrop": "Save without the hidden parts",
  "agent.routines.form.kind": "Repeat",
  "agent.routines.form.kind.once": "Once",
  "agent.routines.form.kind.daily": "Every day",
  "agent.routines.form.kind.weekdays": "Weekdays",
  "agent.routines.form.kind.weekly": "Chosen days of the week",
  "agent.routines.form.kind.monthly": "A day of each month",
  "agent.routines.form.kind.every_hours": "Interval (hours)",
  "agent.routines.form.date": "Date",
  "agent.routines.form.startDate": "Start date",
  "agent.routines.form.time": "Time",
  "agent.routines.form.days": "Days",
  "agent.routines.form.day": "Day of the month",
  "agent.routines.form.hours": "Interval (hours)",
  "agent.routines.form.zone": "Time zone",
  "agent.routines.form.zoneHint":
    "The date and time are local time in this zone.",
  "agent.routines.form.channel": "Channel",
  "agent.routines.form.channelPick": "Choose a channel",
  "agent.routines.form.noChannels":
    "This agent has no Slack channel connected. Connect one on the Slack page.",
  "agent.routines.form.tokenMax": "Max tokens per run",
  "agent.routines.form.tokenMaxHint":
    "Leave it empty to set none. When a run goes past it, the run finishes its turn and pauses; a line in the thread carries it on.",
  "agent.routines.form.start": "Start",
  "agent.routines.form.needName": "Enter a name.",
  "agent.routines.form.nameTooLong": "The name is {max} characters at most.",
  "agent.routines.form.needInstructions": "Enter the task.",
  "agent.routines.form.instructionsTooLong":
    "The task can be at most {max} KB.",
  "agent.routines.form.needDate": "Choose a date.",
  "agent.routines.form.needTime": "Choose a time.",
  "agent.routines.form.needDays": "Choose at least one day.",
  "agent.routines.form.badDay": "Enter a number from 1 to 31.",
  "agent.routines.form.badHours": "Enter a whole number of 1 or more.",
  "agent.routines.form.needChannel": "Choose a channel.",
  "agent.routines.form.badTokenMax":
    "Enter a whole number of 1 or more, or leave it empty.",
  "agent.routines.form.tokenMaxTooBig": "Enter a whole number up to {max}.",
};

export const agentRoutinesJa: Record<keyof typeof agentRoutinesKo, string> = {
  "agent.routines.intro":
    "決めた時刻ごとに新しいセッションを開いて行う作業です。",
  "agent.routines.openProposals": "未対応の提案 {count}",
  "agent.routines.digest.title": "夜間ルーティンのまとめ",
  "agent.routines.digest.hint":
    "夜間に実行したルーティンの結果と費用を、チャンネルごとにもう一度まとめて投稿します。そのチャンネルにいる人には費用も見えます。",
  "agent.routines.digest.hours": "まとめる時間",
  "agent.routines.digest.hoursHint":
    "終わる時刻に投稿します。タイムゾーンは{zone}です。",
  "agent.routines.digest.starts_at": "まとめ始める時刻",
  "agent.routines.digest.ends_at": "終わって投稿する時刻",
  "agent.routines.digest.saved": "まとめの設定を保存しました。",
  "agent.routines.counts":
    "このエージェントで有効なルーティン {on}件、1日の予定 {runs}回",
  "agent.routines.create": "新しいルーティン",
  "agent.routines.loading": "ルーティンを読み込み中",
  "agent.routines.empty": "ルーティンはありません",
  "agent.routines.emptyManager":
    "[新しいルーティン] で、決めた時刻ごとにエージェントが Slack チャンネルで行う作業を設定します。",
  "agent.routines.emptyReader": "このエージェントの管理者が作成します。",
  "agent.routines.column.name": "ルーティン",
  "agent.routines.column.kind": "種類",
  "agent.routines.column.schedule": "スケジュール",
  "agent.routines.column.next": "次回",
  "agent.routines.column.state": "状態",
  "agent.routines.column.place": "報告チャンネル",
  "agent.routines.column.maker": "作成者",
  "agent.routines.kind.task": "定期",
  "agent.routines.kind.look_around": "見回り",
  "agent.routines.open": "{name} を開く",
  "agent.routines.state.on": "有効",
  "agent.routines.state.paused": "停止中",
  "agent.routines.state.ended": "完了",
  "agent.routines.detail.ended":
    "1回だけの実行は終わりました。もう一度実行するには、新しく作成してください。",
  "agent.routines.state.unknown": "不明",
  "agent.routines.paused.managing_team_changed":
    "担当チームが変わったため停止しました。内容と報告先を確認してからオンにしてください。",
  "agent.routines.paused.channel_shared":
    "投稿先のチャンネルに他の組織が参加したか招待されたため停止しました。その組織の人が見てもよい内容か確認してからオンにしてください。",
  "agent.routines.paused.person": "人が停止しました。",
  "agent.routines.paused.misses":
    "実行できない回が続いたため自動で停止しました。",
  "agent.routines.paused.ignored":
    "提案を出した回が3回続けて開始されなかったため自動で停止しました。",
  "agent.routines.next.none": "—",
  "agent.routines.place.channel": "{channel}、回ごとに新しいスレッド",
  "agent.routines.place.lookAround":
    "{channel} の先頭、そのチャンネルの人の受信トレイ",
  "agent.routines.place.inbox": "そのチャンネルの人の受信トレイ",
  "agent.routines.place.thread": "{channel} のスレッド",
  "agent.routines.maker.unknown": "不明",
  "agent.routines.schedule.once": "{date} {time} に1回",
  "agent.routines.schedule.daily": "毎日 {time}",
  "agent.routines.schedule.weekdays": "平日 {time}",
  "agent.routines.schedule.weekly": "毎週 {days} {time}",
  "agent.routines.schedule.monthly": "毎月 {day}日 {time}",
  "agent.routines.schedule.every_hours": "{date} {time} から {hours}時間ごと",
  "agent.routines.schedule.unknown": "不明なスケジュール",
  "agent.routines.schedule.zone": "{schedule}（{zone}）",
  "agent.routines.pause": "停止",
  "agent.routines.resume": "再開",
  "agent.routines.delete": "削除",
  "agent.routines.deleteRow": "このルーティンを削除",
  "agent.routines.runs": "実行記録",
  "agent.routines.paused": "停止しました。",
  "agent.routines.alreadyPaused": "すでに停止していました。",
  "agent.routines.resumed": "再開しました。次の予定時刻から実行します。",
  "agent.routines.resumedUnposted":
    "再開しました。次の予定時刻から実行します。このチャンネルには開始も結果も投稿しません。実行記録で確認できます。",
  "agent.routines.alreadyOn": "すでに有効でした。",
  "agent.routines.deleted": "削除しました。",
  "agent.routines.created": "作成して有効にしました。",
  "agent.routines.deleteTitle": "{name} を削除",
  "agent.routines.deleteConsequence":
    "これ以上実行を開かず、一覧から消えます。実行記録は残り、すでに開いている回は続きます。元に戻せません。",
  "agent.routines.outsideChannel":
    "非公開チャンネルのルーティンの編集、見るチャンネルの変更、実行、再開ができるのは、そのチャンネルに参加している人だけです。参加していることを確認できないため、今できるのは一時停止と削除だけです。",
  "agent.routines.menu": "{name} のメニュー",
  "agent.routines.edit": "編集",
  "agent.routines.edited": "保存しました。",
  "agent.routines.runNow": "今すぐ実行",
  "agent.routines.runNow.off.open":
    "前の回がまだ開いています。終わると実行できます。",
  "agent.routines.runNow.off.stopped":
    "エージェントが停止しています。エージェントを再びオンにすると実行できます。",
  "agent.routines.runNow.off.budget":
    "エージェントの月間予算が 0 です。予算を設定すると実行できます。",
  "agent.routines.runNow.opened": "実行を1回開きました。",
  "agent.routines.runNow.running":
    "すでに実行中の回があるため、新しく開きませんでした。",
  "agent.routines.runNow.blocked": "実行を開きませんでした: {reason}",
  "agent.routines.refused.routine_changed":
    "その間にルーティンが変わったため、保存しませんでした。入力した内容は残っています。それでも変えるには、下の今の内容を見てからもう一度保存してください。",
  "agent.routines.refused.name_too_long":
    "伏せた部分を除いても名前が長すぎるため、保存しませんでした。名前を短くしてください。",
  "agent.routines.refused.hidden_part_missing":
    "伏せた部分の印が保存しようとした文にないため、保存しませんでした。",
  "agent.routines.refused.hidden_part_unknown":
    "このルーティンにない印が文にあるため、保存しませんでした。その印を削除してからもう一度保存してください。",
  "agent.routines.refused.hidden_part_uncovered":
    "前後の文が変わり、伏せた部分が見えるおそれがあるため、保存しませんでした。印の前後の文を元に戻すか、印を削除してください。",
  "agent.routines.refused.agent_deleted":
    "エージェントが削除されたため、このルーティンは終了しました。変更や実行はもうできません。",
  "agent.routines.refused.not_channel_member":
    "この非公開チャンネルに参加している人だけが、ここでルーティンを作成、編集、実行、再開できます。",
  "agent.routines.refused.no_run_left":
    "1回だけのスケジュールの時刻はすでに過ぎています。",
  "agent.routines.refused.binding_not_channel":
    "Slack チャンネルを選んでください。DM には作成できません。",
  "agent.routines.refused.bad_time_zone":
    "このサーバーが知らないタイムゾーンです。",
  "agent.routines.refused.bad_date": "カレンダーにない日付です。",
  "agent.routines.refused.schedule": "実行できないスケジュールです。",
  "agent.routines.refused.sharing_unconfirmed":
    "チャンネルが他の組織と共有されているか確認できませんでした。しばらくしてからもう一度お試しください",
  "agent.routines.refused.channel_guests":
    "ゲストや他の組織の人がいるか、いるかどうかを確認できなかったチャンネルです。別のチャンネルを選んでください。",
  "agent.routines.detail.tokenMaxNone": "未設定",
  "agent.routines.detail.instructions": "作業内容",
  "agent.routines.detail.instructionsHidden":
    "このエージェントを読める人だけが作業内容を見られます。",
  "agent.routines.detail.madeFromSearch":
    "検索で見つけた投稿から作成: {channels} ({day})",
  "agent.routines.detail.readOnly": "読み取りのみ",
  "agent.routines.detail.nextRun": "次回の実行",
  "agent.routines.detail.pausedWhy": "停止の理由",
  "agent.routines.detail.sources": "確認対象",
  "agent.routines.source.code": "{repository} のコード",
  "agent.routines.source.issues": "{repository} の Issue と PR",
  "agent.routines.source.ci": "{repository} の CI 結果",
  "agent.routines.source.connector": "ワークスペースの MCP サーバー {server}",
  "agent.routines.source.past_tasks": "このエージェントの過去の作業",
  "agent.routines.detail.runsAbout.look_around":
    "何も見つからなかった実行はチャンネルに投稿せず、ここにのみ記録されます。",
  "agent.routines.detail.runsAbout.task":
    "決めた時刻ごとの実行とその結果がここに記録されます。",
  "agent.routines.detail.loading": "実行記録を読み込み中",
  "agent.routines.detail.empty": "まだ実行はありません",
  "agent.routines.detail.more": "さらに表示",
  "agent.routines.run.column.scheduled": "予定時刻",
  "agent.routines.run.column.result": "結果",
  "agent.routines.run.column.session": "セッション",
  "agent.routines.run.column.cost": "コスト",
  "agent.routines.run.state.open": "実行中",
  "agent.routines.run.state.ended": "完了",
  "agent.routines.run.state.skipped": "スキップ",
  "agent.routines.run.state.failed": "失敗",
  "agent.routines.run.state.unknown": "不明",
  "agent.routines.run.serverDown": "サーバー停止、{count}回",
  "agent.routines.run.manual": "手動で実行",
  "agent.routines.run.reason.previous_run_open": "前の回がまだ開いていました",
  "agent.routines.run.reason.failed": "実行に失敗しました",
  "agent.routines.run.reason.agent_stopped": "エージェントが停止していました",
  "agent.routines.run.reason.no_agent_manager":
    "エージェントに管理者がいませんでした",
  "agent.routines.run.reason.place_unreachable":
    "チャンネルかスレッドに届きませんでした",
  "agent.routines.run.reason.thread_work_stopped":
    "スレッドのセッションが止まっていました",
  "agent.routines.run.reason.budget_refused":
    "エージェントの予算が足りませんでした",
  "agent.routines.run.reason.budget_zero":
    "エージェントに月間予算がないためスキップしました",
  "agent.routines.run.reason.provider_refused":
    "モデル接続に問題があるため、今回の実行をスキップしました。ワークスペースオーナーに知らせてください。",
  "agent.routines.run.reason.membership_unconfirmed":
    "チャンネルに誰がいるか確認できませんでした",
  "agent.routines.run.reason.guest_instructions":
    "ゲストが作ったルーティンのため停止しました。メンバーが確認して保存すると、再び動きます。",
  "agent.routines.run.reason.writer_unconfirmed":
    "作った人がメンバーか確認できないため停止しました。メンバーが確認して保存すると、再び動きます。",
  "agent.routines.state.budget": "予算により停止",
  "agent.routines.held.budget_refused":
    "予算が足りないため、実行されません。予算が使えるようになると再び実行します。",
  "agent.routines.held.budget_zero": "月間予算がないため、実行されません。",
  "agent.routines.held.read": "作業内容を確認",
  "agent.routines.held.title": "作業内容を確認して保存してください",
  "agent.routines.held.hint":
    "保存すると、この作業内容は保存した人の依頼になり、次回の実行からこのまま送ります。",
  "agent.routines.held.save": "保存",
  "agent.routines.run.reason.channel_shared":
    "他の組織と共有中、または招待中のチャンネルでした",
  "agent.routines.run.reason.sharing_unconfirmed":
    "チャンネルが他の組織と共有されているか確認できませんでした",
  "agent.routines.run.reason.channel_guests":
    "チャンネルにゲストや他の組織の人がいるか、いるかどうかを確認できませんでした",
  "agent.routines.run.reason.packages_unread":
    "リポジトリのパッケージを確認できなかったか、エージェントの GitHub 設定でリポジトリがオフでした",
  "agent.routines.run.reason.unchanged": "変更がないため実行せず",
  "agent.routines.run.reason.no_sources": "確認する場所がないため実行せず",
  "agent.routines.sources.none":
    "まだ選ばれていません。見るチャンネルを選ぶと、次の実行から確認します。",
  "agent.routines.run.reason.source_unreadable":
    "エージェントが読めない見る場所がありました",
  "agent.routines.run.reason.awaited_input": "承認か回答を待ったため閉じました",
  "agent.routines.run.reason.source_deleted":
    "根拠になったメッセージが削除されたため閉じました",
  "agent.routines.run.refusedUnanswered":
    "承認または回答が必要なため実行しなかった呼び出し: {count}件",
  "agent.routines.run.pausedForInput":
    "承認または回答を待って止まりました。エージェントの管理者が答えると続きます。",
  "agent.routines.run.skippedBehindInput":
    "そのとき、セッションは承認または回答を待って止まっていました。",
  "agent.routines.run.pausedForTokens":
    "トークンを多く使ったため止まりました。スレッドに一言書くと続きます。",
  "agent.routines.run.openSession": "セッションを開く",
  "agent.routines.run.foundNothing": "該当なし",
  "agent.routines.run.proposals.untouched": "提案{count}件・未着手",
  "agent.routines.run.proposals.count": "提案{count}件",
  "agent.routines.run.proposals.open": "未対応 {count}",
  "agent.routines.run.proposals.started": "開始済み {count}",
  "agent.routines.run.proposals.expired": "期限切れ {count}",
  "agent.routines.run.proposals.withdrawn": "取り下げ {count}",
  "agent.routines.run.unposted": "チャンネルに投稿できなかった提案 {count}件",
  "agent.routines.run.unposted.channelShared":
    "他の組織と共有中、または招待中のチャンネル {count}",
  "agent.routines.run.unposted.sharingUnconfirmed":
    "チャンネルが他の組織と共有されているか確認できず {count}",
  "agent.routines.run.unposted.refused":
    "Slackに受け付けられず、次の回で再び提案可能 {count}",
  "agent.routines.run.unread":
    "変更の有無をGitHubから読み取れず、次の回で再確認する対象 {count}",
  "agent.routines.month": "今月",
  "agent.routines.month.counts":
    "実行 {runs} · 提案 {proposals} · 開始済み {started}",
  "agent.routines.month.cost": "実行にかかった費用 {cost}",
  "agent.routines.month.teamSince": "担当チームが変わった{at}から集計",
  "agent.routines.proposals.title": "対応待ちの提案",
  "agent.routines.proposals.expires": "期限",
  "agent.routines.proposals.doneWhen": "完了とみなす条件:",
  "agent.routines.proposals.inInbox": "受信トレイで見る",
  "agent.routines.proposals.lookedAt": "確認した場所: {channels} (過去1日)",
  "agent.routines.run.proposals.noneUp": "提案{count}件・投稿できず",
  "agent.routines.run.channelSkipped": "{channel} をスキップ:",
  "agent.routines.run.channel.private_channel":
    "非公開か、エージェントから見えない",
  "agent.routines.run.channel.external_shared": "ほかの会社と共有されている",
  "agent.routines.run.channel.sharing_unconfirmed":
    "ほかの会社と共有されているか確認できず",
  "agent.routines.run.channel.channel_off":
    "このチャンネルではエージェントがオフ",
  "agent.routines.run.channel.not_in_channel": "エージェントが参加していない",
  "agent.routines.run.channel.outsiders_here":
    "提案を投稿するチャンネルに社外の人がいる",
  "agent.routines.run.channel.unavailable": "時間内に読めず",
  "agent.routines.run.unreadPlace": "確認できなかった場所 · {place}:",
  "agent.routines.run.unreadPlace.only": "確認できなかった場所 · {place}",
  "agent.routines.run.unreadPlace.refused": "GitHub が読み取りを拒否",
  "agent.routines.run.unreadPlace.failed": "読み取りに失敗",
  "agent.routines.run.unreadPlace.not_read": "この実行では読んでいない",
  "agent.routines.run.unreadPlace.turned_off":
    "エージェントの設定でオフか、外されている",
  "agent.routines.run.unreadPlace.not_yet": "まだ確認できない",
  "agent.routines.source.channels": "Slack チャンネル {channels}",
  "agent.routines.place.home": "ホームチャンネル {channel}",
  "agent.routines.place.homeWhy":
    "ほかのチャンネルを見る見回りは、ホームチャンネルに提案します",
  "agent.routines.place.noHome": "ホームチャンネルなし",
  "agent.routines.pick.title": "見るチャンネル",
  "agent.routines.pick.hint":
    "選べるのは公開チャンネルだけです。参加していないチャンネルを選ぶと、エージェントが参加し、チャンネルの人に表示されます。",
  "agent.routines.pick.joins": "選ぶと参加",
  "agent.routines.pick.joining":
    "選ぶとエージェントがこのチャンネルに参加し、メンションされたときだけ答えます。",
  "agent.routines.pick.home":
    "ほかのチャンネルを選ぶと、提案はホームチャンネル {channel} に投稿されます。",
  "agent.routines.pick.noHome":
    "ほかのチャンネルを選ぶと、提案はホームチャンネルに投稿されます。ホームチャンネルはまだありません。",
  "agent.routines.pick.withheld":
    "この見回りが見るチャンネルの中に、あなたが見られないものがあります。そのチャンネルはこの一覧に表示されず、保存してもそのまま残ります。",
  "agent.routines.pick.refused": "{channel} は追加できませんでした:",
  "agent.routines.pick.saved": "見るチャンネルを保存しました。",
  "agent.routines.channel.private_channel": "非公開チャンネルのため選べません",
  "agent.routines.channel.external_shared": "他社と共有しているため選べません",
  "agent.routines.channel.sharing_unconfirmed":
    "他社と共有しているか確認できませんでした",
  "agent.routines.channel.channel_off": "エージェントがオフのため選べません",
  "agent.routines.channel.not_in_channel": "エージェントが参加できませんでした",
  "agent.routines.channel.outsiders_here":
    "この実行のチャンネルにゲストまたは他社の人がいるか、確認できませんでした",
  "agent.routines.channel.unavailable": "時間内に読めませんでした",
  "agent.routines.unposted.title": "投稿に失敗した提案",
  "agent.routines.unposted.no_home":
    "ホームチャンネルがないため、Slack に投稿できませんでした。設定すると、次の実行から投稿します。",
  "agent.routines.unposted.home_off":
    "ホームチャンネルでエージェントがオフのため、Slack に投稿できませんでした。オンにすると、次の実行から投稿します。",
  "agent.routines.unposted.home_archived":
    "ホームチャンネルが Slack でアーカイブされたため、投稿できませんでした。ホームチャンネルを選び直すと、次の実行から投稿します。",
  "agent.routines.unposted.home_outsiders":
    "ホームチャンネルにゲストまたは他社の人がいるため、Slack に投稿しませんでした。ほかのチャンネルで確認した内容が含まれています。",
  "agent.routines.unposted.home_unconfirmed":
    "ホームチャンネルにゲストまたは他社の人がいるか確認できなかったため、Slack に投稿しませんでした。ほかのチャンネルで確認した内容が含まれています。",
  "agent.routines.unposted.unposted":
    "Slack に投稿できませんでした。次の実行で再び提案できます。",
  "agent.routines.unposted.setHome": "ホームチャンネルを設定",
  "agent.routines.form.title": "ルーティンを作成",
  "agent.routines.form.hint":
    "回ごとに選んだチャンネルの先頭にお知らせを1件投稿し、そのスレッドで新しいセッションを開きます。",
  "agent.routines.form.editTitle": "ルーティンを編集",
  "agent.routines.form.editHint":
    "保存すると、この作業内容は保存した人の依頼になり、次回の実行から変更したとおりに動きます。すでに実行中の回は前の作業内容のまま終わります。",
  "agent.routines.form.now": "今保存されている内容",
  "agent.routines.form.name": "名前",
  "agent.routines.form.instructions": "作業内容",
  "agent.routines.form.instructionsHint": "回ごとにエージェントへ送る文です。",
  "agent.routines.form.hiddenHint":
    "名前と作業内容のうち、他の人が書いてマスキングルールに当たる部分は印で表示されます。印をそのまま残せば、元の文もそのまま残ります。",
  "agent.routines.form.hiddenMissing": "伏せた部分がなくなります",
  "agent.routines.form.hiddenMissingHint":
    "このまま保存すると、この印にあった元の文は元に戻せません。残すには、印を入れ直してから保存してください。",
  "agent.routines.form.hiddenDrop": "伏せた部分なしで保存",
  "agent.routines.form.kind": "繰り返し",
  "agent.routines.form.kind.once": "1回",
  "agent.routines.form.kind.daily": "毎日",
  "agent.routines.form.kind.weekdays": "平日",
  "agent.routines.form.kind.weekly": "毎週、選んだ曜日",
  "agent.routines.form.kind.monthly": "毎月、選んだ日",
  "agent.routines.form.kind.every_hours": "実行間隔（時間）",
  "agent.routines.form.date": "日付",
  "agent.routines.form.startDate": "開始日",
  "agent.routines.form.time": "時刻",
  "agent.routines.form.days": "曜日",
  "agent.routines.form.day": "毎月の実行日",
  "agent.routines.form.hours": "実行間隔（時間）",
  "agent.routines.form.zone": "タイムゾーン",
  "agent.routines.form.zoneHint":
    "日付と時刻はこのタイムゾーンの現地時刻です。",
  "agent.routines.form.channel": "チャンネル",
  "agent.routines.form.channelPick": "チャンネルを選択",
  "agent.routines.form.noChannels":
    "このエージェントに接続された Slack チャンネルがありません。Slack 画面でチャンネルを接続してください。",
  "agent.routines.form.tokenMax": "1回あたりの最大トークン",
  "agent.routines.form.tokenMaxHint":
    "空欄なら設定しません。入れると、回がこの数を超えたとき実行中のターンを終えて止まり、スレッドに一言書くと続きます。",
  "agent.routines.form.start": "開始",
  "agent.routines.form.needName": "名前を入力してください。",
  "agent.routines.form.nameTooLong": "名前は{max}文字までです。",
  "agent.routines.form.needInstructions": "作業内容を入力してください。",
  "agent.routines.form.instructionsTooLong": "作業内容は {max}KB までです。",
  "agent.routines.form.needDate": "日付を選んでください。",
  "agent.routines.form.needTime": "時刻を選んでください。",
  "agent.routines.form.needDays": "曜日を1つ以上選んでください。",
  "agent.routines.form.badDay": "1から31の数を入力してください。",
  "agent.routines.form.badHours": "1以上の整数を入力してください。",
  "agent.routines.form.needChannel": "チャンネルを選んでください。",
  "agent.routines.form.badTokenMax":
    "1以上の整数を入力するか、空欄にしてください。",
  "agent.routines.form.tokenMaxTooBig": "{max}以下の整数を入力してください。",
};
