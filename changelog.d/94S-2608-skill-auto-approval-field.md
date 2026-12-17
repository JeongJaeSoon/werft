### 운영자가 할 일

- **API가 바뀐다. `GET /v1/workspace/skills` 응답에서 늘 비어 있던 `git.last_check.auto_approval` 칸을 뺐다.**(JeongJaeSoon/werft#3617) 자동 승인은 이미 없어졌고(JeongJaeSoon/werft#2599) 그 뒤로 이 칸은 늘 null이었다. 이 칸을 읽던 스크립트는 그 줄을 지운다. `last_check.trigger.kind`의 `auto_approve` 값과 `skill_git_sources`의 열은 그대로다.
  - web과 control-host는 어느 쪽을 먼저 올려도 된다. 판이 섞여 있는 동안 web은 응답이 계약과 다르다는 경고를 브라우저 콘솔에 남길 뿐 화면은 그대로다.
