### 운영자가 할 일

- **worker 이미지를 control host보다 먼저 올리지 않는다.** 이 판의 control host는 worker가 앞으로 남길 다시 확인 알림 세 종류(`system` 이벤트 `wakeup_set`, `wakeup_dropped`, `wakeup_fired`)를 알아본다. 이 판보다 앞선 control host는 그 알림을 엔진 이벤트로 저장하고, 그 줄은 나중에 control host를 올려도 세션 화면에 알림으로 보이지 않는다.
  - 이 판에서는 아직 그 알림을 쓰는 worker가 없다. 할 일은 올리는 순서뿐이고 migration은 없다.
