### 운영자가 할 일

- **결정 없이 끝난 대화 턴이 끝난 까닭을 턴 행에 남기고, 에이전트의 턴 목록·조회 API가 `end_reason`과 `end_detail`로 보인다**(JeongJaeSoon/werft#3055). api와 web은 어느 쪽을 먼저 올려도 된다.
  - migration `0483_conversation_turn_end_reason`은 transaction 없이 `conversation_turns`에 비어 있어도 되는 칸 둘과 검사 하나를 더한다. 표를 다시 쓰지 않는다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다. `lock_timeout`(30초) 안에 잠금을 얻지 못하면 실패하므로, 그때는 migrate를 다시 돌린다.
  - 올리기 전에 끝난 턴의 까닭은 비어 있다. 앞선 이미지로 되돌려도 된다. 앞선 이미지는 두 칸을 읽지도 쓰지도 않는다.
  - 새 web과 옛 api가 섞여도 콘솔의 대화 턴 목록은 전처럼 보인다. 콘솔은 두 칸을 아직 읽지 않고, 응답에 두 칸이 없어도 검사는 경고만 남긴다.
