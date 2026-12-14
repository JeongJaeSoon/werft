### 운영자가 할 일

- **API가 처리하지 못한 오류(500)를 남기는 "Unhandled API request error" 로그 줄에 가린 오류 글이 `error.kind`와 `error.message`로 새로 붙는다.** 지금 쓰는 `error_name`은 그대로라 저장한 검색은 바뀌지 않고, 응답 본문과 상태도 그대로다. 비밀 꼴 값은 다른 로그와 같은 규칙으로 가려진다. (JeongJaeSoon/werft#3404)
