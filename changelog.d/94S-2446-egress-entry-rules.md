### 보안

- **워크스페이스 owner와 admin이 허용 주소를 메서드와 경로로 좁힐 수 있다.**(JeongJaeSoon/werft#3590) `POST /v1/workspace/egress-destinations`가 `methods`와 `path_patterns`를 받고, 허용 요청 결정(`decision: "allow"`)이 `methods`를 받는다. 좁힌 행이 하나라도 있는 주소의 HTTPS는 egress proxy가 풀어 요청마다 판정한다.
  - 경로 패턴은 proxy가 한 번에 훑는 좁은 꼴의 정규식만 받는다. 저장할 수 없는 패턴은 `400 path_pattern_invalid`, 한 행의 패턴이 합쳐 2,000바이트를 넘으면 `400 path_patterns_too_long`이다. 글자 수가 아니라 UTF-8 바이트로 세고(한글은 글자당 3바이트) 패턴마다 4를 더한다. 거절 글에 센 값이 나온다.
  - 좁힌 행도 허용 주소다. 패키지 다운로드 host는 좁힌 허용 주소와 겹쳐도 저장되지 않고, 시작 때의 "지금은 거절될 저장된 주소" 경고도 좁힌 행을 센다.
  - 좁힌 행은 스킬의 host 관문과 허용 요청의 `already_allowed` 판정에서 허용된 주소로 치지 않는다.
  - 허용 요청(`GET /v1/workspace/egress-allow-requests`와 `POST /v1/agents/{id}/egress-allow-requests`의 응답)의 에이전트별 항목에 읽기 전용 칸 `denied_methods`가 더해진다. 에이전트가 요청할 때 그 주소의 거절 기록에 proxy가 읽어 둔 메서드를 복사해 담은 것으로, 메서드를 읽지 못했거나 이 칸이 생기기 전의 요청이면 빠진다. 이 칸은 아무것도 막지 않는다. 메서드와 경로를 막는 일은 허용 행의 `methods`와 `path_patterns`로 판정 코드가 한다.

### 운영자가 할 일

- **api, worker, egress proxy를 web보다 먼저 올린다.** 옛 web은 좁힌 행을 메서드와 경로 없이 보여 주어 전체 허용처럼 읽힌다.
  - migration `0548_egress_allow_request_denied_methods`가 `egress_allow_request_agents`에 null 허용 칸 `denied_methods`(`text[]`) 하나를 더한다. 기본값이 없어 행을 다시 쓰지 않고, `lock_timeout` 30초 안에 잠금을 못 잡으면 실패하며 다시 돌려도 된다. 옛 요청은 칸이 null이다. 옛 이미지는 이 칸을 읽지도 쓰지도 않으므로 평소처럼 migrate를 먼저 돌리면 되고 따로 할 일은 없다.
  - 좁힌 주소의 HTTPS는 세션 도구가 워크스페이스 검사용 CA를 믿어야 통한다. 그 CA를 세션에 넣는 worker보다 먼저 시작한 세션은 좁힌 주소에서 인증서 오류를 보고, 그 거절은 "막힌 주소"에 `tls_handshake_failed`로 남는다. 새 세션부터는 통한다.
  - 이 판보다 앞선 egress proxy는 좁힌 주소의 HTTPS를 `403`으로 닫는다. 열리는 쪽으로는 틀리지 않는다.
  - 영수증 `allow_egress_destination`과 `remove_egress_destination`의 결과에 `methods`와 `path_patterns`가, `decide_egress_request`의 허용 결과에 `methods`가 더해진다.
