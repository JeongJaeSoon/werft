### 운영자가 할 일

- **checkpoint에서 복원된 세션은 복원 때의 session branch 끝에 있는 지침 파일(`AGENTS.md`, 없으면 `CLAUDE.md`)을 엔진에 준다**(JeongJaeSoon/werft#3341). 전에는 checkpoint를 만들 때의 지침 파일을 줬다. 새 env와 설정은 없다.
  - 복원마다 worker가 session branch 하나를 한 번 더 fetch한다. 받는 길과 자격 증명은 처음 clone과 같다(egress proxy를 거치는 저장소는 proxy로 받는다).
  - 받지 못하거나 끝의 파일을 넘길 수 없으면(symlink가 저장소 밖을 가리키거나 너무 크면) 세션은 checkpoint의 지침으로 이어 가고, worker 로그에 `worker.checkpoint.instructions_unrefreshed` 경고가 까닭과 함께 남는다.
  - 받았으면 `worker.checkpoint.instructions_refreshed` 로그에 앞뒤 commit, 바뀌었는지, 파일 크기가 남는다. 지침 본문은 로그에 남지 않는다.
