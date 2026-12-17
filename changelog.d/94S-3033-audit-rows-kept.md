### 보안

- **감사 기록을 워크스페이스 보존 기간이 지나도 DB에서 지우지 않는다.**(JeongJaeSoon/werft#3630) 권한 판정(`authz_decisions`), 도구 감사(`tool_call_audits`), 막힌 주소(`egress_denials`)를 reconciler가 더는 지우지 않고, 앱 role은 `egress_denials`도 지울 수 없다. 보존 기간(`audit_retention_days`)은 감사 기록 화면에 보이는 기간이다. 함수 `authz_decisions_expire`·`tool_call_audits_expire`는 이름만 남아 아무 행도 지우지 않고, 다음 판에 지운다.

### 운영자가 할 일

- 감사 표를 지우지 않으므로 DB와 백업이 감사 행만큼 계속 커진다. 디스크와 백업 크기를 지켜본다.
- 업그레이드 도중 앞선 판 control-host의 reconciler가 도는 동안에는 `egress_denials`의 `DELETE`가 남고, 새 판 migrate 뒤에 거둔다.
- **migrate가 끝나면 control-host를 곧바로 올린다.** 그 뒤 앞선 판 reconciler는 막힌 주소 지우기에서 권한 오류(`42501`)를 받아 그 pass를 실패로 끝내 unhealthy가 되고, 실패가 3번 이어지면 그 role이 다시 시작한다. 그 지우기 뒤의 단계(웹 세션 삭제, 복사된 세션 변수 값 지우기, 오래 안 쓴 세션 정리, exchange·budget 정산 등)는 새 control-host가 뜰 때까지 미뤄진다. 잃는 것은 없고 새 reconciler가 이어 한다.
