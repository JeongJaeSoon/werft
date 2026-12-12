### 운영자가 할 일

- **오류 코드 `PERMISSION_WAIT_ABOVE_LIMIT`를 API 문서와 생성 클라이언트(`@werft-ai/client`)의 코드 목록에서 뺀다. 서버는 이 코드를 낸 적이 없다.**(JeongJaeSoon/werft#3241) `POST /v1/sessions`의 `permission_wait`가 설치 값보다 길면 400이 아니라 설치 값으로 받는다(지금도 그렇다). 문서의 "더 길면 400" 설명도 이에 맞게 고쳤다. 이 코드 이름을 비교하는 스크립트가 있으면 그 갈래를 지운다.
- **`RELEASE_SPEC_UNAVAILABLE` 안내에 마지막 단계를 더한다.**(JeongJaeSoon/werft#3241) 쓸 수 있는 연결과 모델로 다시 릴리스한 뒤 그 release를 활성화하라고 말한다(한국어·영어·일본어).
