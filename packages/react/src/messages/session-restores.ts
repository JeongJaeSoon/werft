export const sessionRestoresKo = {
  "session.event.storageUnavailable":
    "저장 서버에 닿지 못해 이 요청이 멈췄습니다. 이 요청에서 바뀐 파일은 저장되지 않았습니다.",
  "session.event.archivedEventsLost":
    "서버의 파일 저장소가 이 앞의 옛 기록 {count}건이 든 파일을 잃었습니다. 되살릴 수 없습니다. 그 밖의 기록은 그대로 보입니다.",
  "session.event.checkpointRestoreFallback":
    "마지막 저장 지점을 복원하지 못해 그 전 저장 지점에서 이어 갑니다. 그 뒤에 바뀐 파일과 대화 문맥은 되살리지 못했습니다.",
  "session.event.workspacePathsNotRestored":
    "저장 지점에서 작업 공간을 되살리면서 .gitignore로 빠진 경로와 git이 추적하지 않는 심볼릭 링크 {count}개는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: {paths}",
  "session.event.workspacePathsNotRestoredUnnamed":
    "저장 지점에서 작업 공간을 되살리면서 .gitignore로 빠진 경로와 git이 추적하지 않는 심볼릭 링크는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: 보일 수 없는 이름의 파일 {count}개",
  "session.event.workspacePathsNotRestoredUnnamed.one":
    "저장 지점에서 작업 공간을 되살리면서 .gitignore로 빠진 경로와 git이 추적하지 않는 심볼릭 링크는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: 보일 수 없는 이름의 파일 {count}개",
  "session.event.workspaceBaseMissing":
    "세션이 시작한 커밋이 저장소에서 사라져 브랜치의 지금 코드에 바꾼 것을 합쳤습니다. 충돌 {conflicts}곳, 브랜치의 것을 둔 파일 {kept}개, 옮기지 못해 커밋하지 않은 변경이 된 커밋 {commits}개입니다. 커밋을 다 옮기지 못한 다른 브랜치 {branches}개, 옮기지 못한 stash {stashes}개입니다.",
  "session.event.workspaceStartedOver":
    "마지막 작업 폴더가 남아 있지 않고 되살릴 저장 지점도 없어 새 작업 폴더에서 시작했습니다. 전에 만든 파일이 필요하면 다시 만들어야 합니다.",
  "session.event.workspaceStartedOver.damaged":
    "마지막 작업 폴더가 남아 있지 않고 저장 지점은 손상되어 되살리지 못했습니다. 새 작업 폴더에서 시작했습니다. 전에 만든 파일이 필요하면 다시 만들어야 합니다.",
  "session.event.workspaceStashNotRestored":
    "저장 지점에 싣지 못한 stash {count}개는 되살리지 못했습니다. .gitignore로 빠지는 파일이 든 것 {ignored}개, 크기 한도 때문에 뺀 것 {overLimit}개, git이 받지 않은 것 {skipped}개입니다. 필요하면 다시 만들어야 합니다.",
  "session.event.approvalCheckpointFailed.capture_failed":
    "이 승인 대기의 저장 지점을 남기지 못했습니다. 뒤에 남긴 저장 지점이 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.approvalCheckpointFailed.capture_timed_out":
    "이 승인 대기의 저장 지점을 정해진 시간 안에 남기지 못했습니다. 뒤에 남긴 저장 지점이 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.approvalCheckpointFailed.verification_failed":
    "이 승인 대기의 저장 지점을 검증하지 못해 남기지 않았습니다. 뒤에 남긴 저장 지점이 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.repositoryRestoreFailed":
    "붙인 {repository} 저장소를 이 세션이 기록한 {commit} commit으로 다시 받지 못해 붙이지 않았습니다. 에이전트가 다시 붙이면 브랜치의 지금 끝을 받습니다.",
} as const;

export const sessionRestoresEn: Record<keyof typeof sessionRestoresKo, string> =
  {
    "session.event.storageUnavailable":
      "Stopped because the storage server couldn't be reached. Files changed in this request weren't saved.",
    "session.event.archivedEventsLost":
      "The server's file storage lost the file with {count} older entries of this session. They cannot be brought back. The rest is still shown.",
    "session.event.checkpointRestoreFallback":
      "The latest checkpoint could not be restored, so the session goes on from the one before it. Files changed and conversation context since then could not be brought back.",
    "session.event.workspacePathsNotRestored":
      "The workspace was restored from its checkpoint without {count} paths that .gitignore leaves out or that are symbolic links git does not track. Make them again if they are needed: {paths}",
    "session.event.workspacePathsNotRestoredUnnamed":
      "The workspace was restored from its checkpoint without the paths .gitignore leaves out or symbolic links git does not track. Make them again if they are needed: {count} files with a name that cannot be shown",
    "session.event.workspacePathsNotRestoredUnnamed.one":
      "The workspace was restored from its checkpoint without the paths .gitignore leaves out or symbolic links git does not track. Make them again if they are needed: {count} file with a name that cannot be shown",
    "session.event.workspaceBaseMissing":
      "The commit the session started from is gone from the repository, so its changes were merged onto the branch as it is now. Conflicts: {conflicts}. Files kept as the branch has them: {kept}. Commits that could not be moved, left as uncommitted changes: {commits}. Could not be moved in full: other branches {branches}, stash entries {stashes}.",
    "session.event.workspaceStartedOver":
      "The last workspace is gone and there was no checkpoint to bring it back from, so the session started on a new one. Make earlier files again if they are needed.",
    "session.event.workspaceStartedOver.damaged":
      "The last workspace is gone and its checkpoint is damaged and could not be brought back, so the session started on a new one. Make earlier files again if they are needed.",
    "session.event.workspaceStashNotRestored":
      "{count} stash entries the checkpoint did not carry could not be brought back: {ignored} hold files .gitignore leaves out, {overLimit} were left out to keep the checkpoint under its size limit, {skipped} were refused by git. Make them again if they are needed.",
    "session.event.approvalCheckpointFailed.capture_failed":
      "The checkpoint for this approval wait could not be taken. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
    "session.event.approvalCheckpointFailed.capture_timed_out":
      "The checkpoint for this approval wait was not taken in time. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
    "session.event.approvalCheckpointFailed.verification_failed":
      "The checkpoint for this approval wait could not be verified, so it was not kept. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
    "session.event.repositoryRestoreFailed":
      "The attached repository {repository} could not be fetched again at the commit this session recorded ({commit}), so it was not attached. If the agent attaches it again, it gets the branch's current tip.",
  };

export const sessionRestoresJa: Record<keyof typeof sessionRestoresKo, string> =
  {
    "session.event.storageUnavailable":
      "保存サーバーに接続できず、この依頼は止まりました。この依頼で変更したファイルは保存されていません。",
    "session.event.archivedEventsLost":
      "サーバーのファイルストレージが、このセッションの古い記録 {count} 件が入ったファイルを失いました。元に戻せません。ほかの記録はそのまま表示されます。",
    "session.event.checkpointRestoreFallback":
      "最新の保存ポイントを復元できなかったため、その前の保存ポイントから続けます。それ以降に変わったファイルと会話の文脈は戻せませんでした。",
    "session.event.workspacePathsNotRestored":
      "保存ポイントから作業スペースを戻す際、.gitignore で除外されたパスと git が追跡していないシンボリックリンク {count} 件は戻していません。必要なら作り直してください: {paths}",
    "session.event.workspacePathsNotRestoredUnnamed":
      "保存ポイントから作業スペースを戻す際、.gitignore で除外されたパスと git が追跡していないシンボリックリンクは戻していません。必要なら作り直してください: 表示できない名前のファイル {count} 件",
    "session.event.workspacePathsNotRestoredUnnamed.one":
      "保存ポイントから作業スペースを戻す際、.gitignore で除外されたパスと git が追跡していないシンボリックリンクは戻していません。必要なら作り直してください: 表示できない名前のファイル {count} 件",
    "session.event.workspaceBaseMissing":
      "セッションが始まったコミットがリポジトリになくなったため、ブランチの今のコードに変更を合わせました。競合 {conflicts} か所、ブランチの内容のままのファイル {kept} 件、移せずに未コミットの変更になったコミット {commits} 件です。コミットをすべては移せなかった他のブランチは {branches} 件、移せなかった stash は {stashes} 件です。",
    "session.event.workspaceStartedOver":
      "最後の作業スペースが残っておらず、戻せる保存ポイントもないため、新しい作業スペースで始めました。前に作ったファイルが必要なら作り直してください。",
    "session.event.workspaceStartedOver.damaged":
      "最後の作業スペースが残っておらず、保存ポイントは破損していて戻せなかったため、新しい作業スペースで始めました。前に作ったファイルが必要なら作り直してください。",
    "session.event.workspaceStashNotRestored":
      "保存ポイントに載せられなかった stash {count} 件は戻せていません。.gitignore で除外されるファイルを含むもの {ignored} 件、サイズ上限のため外したもの {overLimit} 件、git が受け付けなかったもの {skipped} 件です。必要なら作り直してください。",
    "session.event.approvalCheckpointFailed.capture_failed":
      "この承認待ちの保存ポイントを取れませんでした。後の保存ポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
    "session.event.approvalCheckpointFailed.capture_timed_out":
      "この承認待ちの保存ポイントを決められた時間内に取れませんでした。後の保存ポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
    "session.event.approvalCheckpointFailed.verification_failed":
      "この承認待ちの保存ポイントを検証できなかったため、残しませんでした。後の保存ポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
    "session.event.repositoryRestoreFailed":
      "接続したリポジトリ {repository} を、このセッションが記録したコミット {commit} で取得し直せなかったため、接続しませんでした。エージェントが接続し直すと、ブランチの現在の先端を取得します。",
  };
