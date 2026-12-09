### 운영자가 할 일

- **GitHub 한도(rate limit)가 스킬 저장소 읽기를 1분 넘게 막으면 실패로 두지 않고, 저장소를 `github_waiting`으로 두었다가 reset 뒤 다음 하루 확인(10분마다)에서 다시 읽는다**(JeongJaeSoon/werft#3093). 앞서 읽은 스킬 목록은 그대로 쓴다. migration은 없다.
  - API의 `last_sync.result`에 `github_waiting`이 더해지고, 그때 `last_sync.retry_at`이 reset 시각을 말한다. 등록, ref 바꾸기, access 바꾸기는 전처럼 502 `GITHUB_UNAVAILABLE`로 답하되 `details.retry_at`을 더한다. 값을 enum으로 엄격히 읽는 API 클라이언트는 새 값을 받아들이게 한다.
  - reset이 하루보다 멀면 그만큼 기다리지 않고 평소 하루 확인 시각에 다시 읽으며, `last_sync.retry_at`도 그 시각이다.
  - api와 web을 함께 올린다. 옛 web은 `github_waiting`을 알 수 없는 결과로 보인다.
  - 앞선 이미지로 되돌릴 수 있다. 옛 api는 `github_waiting`을 `github_unavailable`로 읽고, 기다리던 저장소는 reset 뒤 하루 확인에서 다시 읽힌다.
