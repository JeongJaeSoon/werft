### 운영자가 할 일

- **보안 이상을 세는 지표 셋과 예시 경보를 더했다.** metrics 역할이 최근 10분에 막힌 주소 수(`werft_egress_denials_last_10m`)와 한 세션의 최댓값(`werft_egress_denials_top_session_last_10m`), 도구 거절 수(`werft_tool_denials_last_10m{basis}`)를 내고, api 지표 포트가 egress 판정기의 401·409 수(`werft_egress_authorizer_refusals_total{code}`)를 낸다. 세션 id는 라벨이 아니다. 경보가 떠도 세션을 끊거나 격리하지 않는다. 규칙 예시는 지표 수집 문서 5절에 있다.
  - Compose의 Datadog overlay를 쓰면 `datadog` 역할에 두 표를 읽을 권한을 더한다: `GRANT SELECT ON TABLE egress_denials, tool_call_audits TO datadog;`. 더하지 않으면 새 DB 질의만 실패하고 다른 질의는 그대로 돈다. 새 monitor 셋은 `infra/datadog/definitions/monitors.json`에 있다.
