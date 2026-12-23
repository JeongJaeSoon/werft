### 보안

- **채널이 다른 조직과 공유됐는지 모르면 둘러보기를 켜지도 돌리지도 않는다**(JeongJaeSoon/werft#4002). 앞 판은 공유됐다는 기록이 없는 채널을 내부 채널로 보았으므로, 공유 채널에서 둘러보기를 켤 수 있었고 제안 글이 바깥 조직 사람에게 보일 수 있었다. 이제 콘솔에서 만들기, Slack 초안, 초안의 [시작], 회차가 같은 판정을 쓴다. 5분 안에 확인한 답이 없으면 Slack에 묻고 답을 채널 연결에 적는다. Slack이 답하지 못하면 앞의 셋은 까닭을 말하고 거절하고(API는 503 `sharing_unconfirmed`), 회차는 모델을 부르지 않고 `sharing_unconfirmed`로 건너뛴 뒤 다음 회차에 다시 묻는다. 이 건너뜀은 연속 실패에 세지 않는다.

### 운영자가 할 일

- **이미 켜진 둘러보기도 올린 뒤 첫 회차부터 같은 규칙을 따른다. 따로 할 일은 없다**(JeongJaeSoon/werft#4002). 공유 채널에 켜 둔 둘러보기는 회차를 열지 않고 `place_unreachable`로 건너뛰며, 세 번 이어지면 멈춘다. migration `routine_sharing_unconfirmed`는 `routine_runs`의 까닭 CHECK를 넓히기만 하고 행은 쓰지 않는다. ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
  - `api`를 `slack`보다 먼저 올린다. 앞선 `api`는 까닭이 `sharing_unconfirmed`인 회차가 든 routine 상세에 500을 낸다. 같은 까닭으로, 그런 회차가 생긴 뒤에는 옛 이미지로 되돌리지 않는다.
