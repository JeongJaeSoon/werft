### 운영자가 할 일

- **By The Way 턴이 그 스레드 작업의 상태와 마지막 진행을 읽고 답합니다. 대화 턴에 읽기 도구 `read_task_progress`가 더해집니다**(JeongJaeSoon/werft#3059). 도구는 읽기만 하고, 그 스레드의 작업 하나만 본다. 마이그레이션은 없다.
  - api(control-host)를 worker보다 먼저 올린다. 새 worker가 옛 api에 `read_task_progress`를 부르면 api가 400으로 거절한다. 그 도구는 "The read did not arrive; go on without it."으로 끝나고, 턴은 그 도구 없이 이어 간다. 옛 worker는 이 도구를 부르지 않는다.
