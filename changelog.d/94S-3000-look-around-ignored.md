### 보안

- **Slack에서 할 수 있는 일에 멈춘 정해진 시간 실행을 다시 켜기(`routine.resume`) 하나가 더해진다.**(JeongJaeSoon/werft#3961) 둘러보기 routine이 제안이 세 회차 이어 무시되어 스스로 멈추면 채널에 **다시 켜기** 버튼이 붙는다. 누를 수 있는 사람은 웹 콘솔과 같다(워크스페이스 관리자, 에이전트 관리자, 그 채널에서 작업을 시작할 수 있는 만든 사람). Slack에서는 설치가 `sessions:write`를 갖고 채널 연결이 작업 시작(`session.submit`)을 허용해야 하며, Slack 계정이 활성 구성원과 연결되어 있어야 한다. routine 만들기·고치기·지우기는 계속 Slack에서 할 수 없다.

### 운영자가 할 일

- api를 web보다 먼저 올린다. 앞선 web은 멈춘 까닭 `ignored`의 문구가 없어 까닭 없이 보인다. 앞선 control-host로 되돌리기 전에 `paused_reason = 'ignored'`인 routine이 없는지 본다. 앞선 api의 응답 형식에는 `ignored`가 없으니, 있으면 먼저 웹 콘솔에서 다시 켠다.
- 앞선 api는 누른 시각(`pressed_at`)을 적지 않는다. 버전이 섞여 도는 동안 앞선 api가 받은 누름은 막혀서 시작되지 않으면 무시로 셀 수 있다.
