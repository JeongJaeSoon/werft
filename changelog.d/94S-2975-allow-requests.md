### 보안

- **에이전트의 관리자가 그 에이전트가 막힌 주소를 워크스페이스 admin에게 허용해 달라고 요청하고, admin이 요청을 허용하거나 돌려보낸다.**(JeongJaeSoon/werft#3283) 요청은 그 에이전트에 막힌 기록이 있는 `host:port`만 받고(포트까지 같아야 한다), 같은 주소의 열린 요청은 워크스페이스에 하나로 모인다. 허용은 주소를 더할 때와 같은 판정(자격 증명 경로, 사설 주소 확인 등)을 다시 거치고, 더한 주소·요청 닫기·receipt가 한 트랜잭션으로 남는다. 요청과 처리는 콘솔에 로그인한 세션에서만 되고 API key는 403이다. receipt `request_egress_destination`과 `decide_egress_request`가 새로 남는다.
  - 콘솔: 에이전트 상세 "막힌 주소"의 줄마다 "허용 요청" 버튼과 요청 상태, 설정 > 허용 주소의 "요청" 탭(허용, 돌려보내기, 모두 돌려보내기), 사이드바의 열린 요청 수(admin에게만).
  - 도움말과 문서에 실행 시도 하나가 막힌 주소를 50줄까지만 기록한다는 것을 적었다.

### 운영자가 할 일

- **migration `0506_egress_allow_requests`가 표 둘(`egress_allow_requests`, `egress_allow_request_agents`)을 만든다.**(JeongJaeSoon/werft#3283) 새 web은 새 API route를 부르므로 api를 web보다 먼저 올린다. 되돌리면 표는 남고 읽는 곳만 사라진다.
