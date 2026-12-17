### 보안

- **감사 기록을 워크스페이스 보존 기간이 지나도 DB에서 지우지 않는다.**(JeongJaeSoon/werft#3630) 권한 판정(`authz_decisions`), 도구 감사(`tool_call_audits`), 막힌 주소(`egress_denials`)를 reconciler가 더는 지우지 않고, 앱 role은 `egress_denials`도 지울 수 없다. 보존 기간(`audit_retention_days`)은 감사 기록 화면에 보이는 기간이다. 함수 `authz_decisions_expire`·`tool_call_audits_expire`는 이름만 남아 아무 행도 지우지 않고, 다음 판에 지운다.

### 운영자가 할 일

- 감사 표를 지우지 않으므로 DB와 백업이 감사 행만큼 계속 커진다. 디스크와 백업 크기를 지켜본다.
- 업그레이드 도중 앞선 판 control-host의 reconciler가 도는 동안에는 `egress_denials`의 `DELETE`가 남고, 새 판 migrate 뒤에 거둔다. 앞선 판 reconciler는 그 뒤 control-host가 바뀔 때까지 막힌 주소 지우기에서 권한 오류로 그 패스를 실패로 센다.
