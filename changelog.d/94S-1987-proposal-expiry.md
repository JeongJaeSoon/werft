### 운영자가 할 일

- **기한이 지난 작업 제안을 reconciler가 `expired`로 닫고, Slack 글에서 [시작] 버튼을 지운다**(JeongJaeSoon/werft#3167). 제안이 열린 시간은 `task_proposal_open_sec`(기본 하루), pass 하나에 닫는 수는 `task_proposals_closed_per_pass`(기본 50)이며, 둘 다 `PATCH /v1/installation-config`로만 바꾼다. migration `0494_task_proposal_card_settle`이 Slack 글을 다시 그리는 index를 `CONCURRENTLY`로 다시 만든다.
  - api를 web보다 먼저 올린다. 새 web은 앞선 api의 설정 응답에 두 키가 없어 실행 한도 화면을 열지 못한다.
  - 앞선 control-host로 되돌리면 기한이 지난 제안은 닫히지 않고, 그 글의 버튼도 남는다.
