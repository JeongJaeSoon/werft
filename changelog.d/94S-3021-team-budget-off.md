### 운영자가 할 일

- **팀 상세의 "월 예산 한도" 구역이 없어졌다.** `GET · PUT /v1/teams/{team_id}/budget-limit`은 이 릴리스까지 답하지만 저장한 값은 아무것도 막지 않으며, 다음 릴리스에서 없어진다. 이 route를 부르는 자동화는 지운다. 예산은 에이전트마다 정한다(에이전트 › 설정 › 월 예산, `PUT /v1/agents/{id}/budget-limit`). 에이전트 예산 route는 로그인한 사람만 부를 수 있고 API 키로는 부를 수 없다(JeongJaeSoon/werft#4015).
