### 운영자가 할 일

- **이 gateway가 MCP route를 다루지 않거나(내장 `werft` 서버에 grant 키가 없을 때 포함) 워크스페이스의 judge에 닿을 수 없으면, egress proxy는 이제 worker에 다시 하라는 말과 `Retry-After` 없이 503으로 답하고, "Egress authorizer unreachable"을 남기지 않는다**(JeongJaeSoon/werft#3239). 지금까지는 authorizer 불통으로 적고 worker에 "retry in a few seconds"라고 했다. "Egress authorizer unreachable" 수로 authorizer 장애를 보는 경보가 있으면, 이 두 경우는 더 이상 거기에 세지 않는다. 원인은 authorizer 로그 "Egress authorization refused"의 `reason_code`(`mcp_route_unserved`, `judge_unavailable`)에서 본다.
  - authorizer는 이 503 본문에 `retryable: false`와 `details.reason_code`를 싣는다. proxy는 이 둘이 함께 있는 503만 영구 거절로 읽는다. gateway가 재시도 불가로 내면서 reason code를 붙인 다른 503도 같은 길을 탄다. 다른 503, 연결 실패, 시간 초과는 지금처럼 authorizer 불통이다.
  - 업그레이드 중 옛 proxy와 새 authorizer, 또는 새 proxy와 옛 authorizer가 함께 돌면 지금처럼 authorizer 불통으로 답한다. 둘 다 새 판이 되면 새 답이 나온다. 순서는 상관없다.
