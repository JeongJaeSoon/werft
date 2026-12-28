/** How the copy of the audit log in file storage stands. */
export const auditExportKo = {
  "auditExport.title": "감사 기록 사본",
  "auditExport.unavailable":
    "파일 저장소가 꺼져 있어(CHECKPOINT_OBJECT_STORE=disabled) 켤 수 없습니다.",
  "auditExport.waiting":
    "감사 기록의 첫 사본을 만들 차례를 기다립니다. 몇 분이 지나도 그대로면 서버의 reconciler가 돌고 있는지 확인하세요.",
  "auditExport.silent":
    "{at} 뒤로 감사 기록의 사본을 만들었다는 소식이 없습니다. 서버의 reconciler가 돌고 있는지 확인하세요.",
  "auditExport.running": "감사 기록의 사본을 만들고 있습니다.",
  "auditExport.stopped.object_store_disabled":
    "{since}부터 감사 기록의 사본을 만들지 못하고 있습니다. reconciler의 파일 저장소 설정이 꺼져 있습니다(CHECKPOINT_OBJECT_STORE=disabled).",
  "auditExport.stopped.object_store_failed":
    "{since}부터 감사 기록의 사본을 만들지 못하고 있습니다. 파일 저장소에 저장하지 못했거나, 저장한 것을 확인하지 못했습니다. 까닭은 reconciler의 로그에 있습니다.",
  "auditExport.stopped.rows_failed":
    "{since}부터 일부 감사 기록의 사본을 만들지 못하고 있습니다. 데이터베이스에서 기록을 읽지 못했거나, 비밀 값이 있는지 확인을 끝내지 못했거나, 사본을 만들었다고 적지 못했습니다. 까닭은 reconciler의 로그에 있습니다.",
  "auditExport.stopped.key_missing":
    "{since}부터 감사 기록의 사본을 만들지 못하고 있습니다. reconciler에 내보내기 키가 없습니다. 설치의 업그레이드 명령을 같은 버전으로 한 번 더 실행하세요.",
  "auditExport.stopped.key_differs":
    "{since}부터 감사 기록의 사본을 만들지 못하고 있습니다. reconciler의 내보내기 키가 데이터베이스의 것과 다릅니다. 설치의 업그레이드 명령을 같은 버전으로 한 번 더 실행하세요.",
  "auditExport.waitingRows":
    "아직 사본이 없는 기록은 {count}건이고, 가장 오래된 것은 {oldest}부터 기다립니다.",
  "auditExport.noneWaiting": "사본이 없는 기록은 없습니다.",
  "auditExport.earlier":
    "켜기 전의 기록을 읽는 중이라 사본이 없는 기록은 더 늘 수 있습니다.",
  "auditExport.uploaded": "마지막 사본은 {at}에 만들었습니다.",
  "auditExport.unlocked":
    "이 파일 저장소는 사본이 지워지거나 바뀌지 않게 잠그지 않습니다.",
  "auditExport.copied":
    "화면에는 {days}일까지 보입니다. 그보다 오래된 기록도 지워지지 않고, 파일 저장소(S3)에도 사본이 있습니다.",
};

export const auditExportEn: Record<keyof typeof auditExportKo, string> = {
  "auditExport.title": "Audit log copy",
  "auditExport.unavailable":
    "File storage is off (CHECKPOINT_OBJECT_STORE=disabled), so this cannot be turned on.",
  "auditExport.waiting":
    "Waiting to make the first copy of the audit log. If this stays for more than a few minutes, check that the server's reconciler is running.",
  "auditExport.silent":
    "Nothing heard about the audit log copy since {at}. Check that the server's reconciler is running.",
  "auditExport.running": "The audit log is being copied.",
  "auditExport.stopped.object_store_disabled":
    "No copy of the audit log has been made since {since}. File storage is off in the reconciler's settings (CHECKPOINT_OBJECT_STORE=disabled).",
  "auditExport.stopped.object_store_failed":
    "No copy of the audit log has been made since {since}. A copy could not be stored in file storage, or could not be checked there. The reconciler's log says why.",
  "auditExport.stopped.rows_failed":
    "Some records of the audit log have had no copy made since {since}. They could not be read from the database, the check for secrets in them was not finished, or their copy could not be recorded there. The reconciler's log says why.",
  "auditExport.stopped.key_missing":
    "No copy of the audit log has been made since {since}. The reconciler has no export key. Run the installation's upgrade command once more with the same version.",
  "auditExport.stopped.key_differs":
    "No copy of the audit log has been made since {since}. The reconciler's export key is not the database's. Run the installation's upgrade command once more with the same version.",
  "auditExport.waitingRows":
    "Records without a copy: {count}. The oldest has waited since {oldest}.",
  "auditExport.noneWaiting": "Every record has a copy.",
  "auditExport.earlier":
    "Records from before this was turned on are still being read, so there may be more without a copy.",
  "auditExport.uploaded": "The last copy was made {at}.",
  "auditExport.unlocked":
    "This file storage does not lock copies against being deleted or changed.",
  "auditExport.copied":
    "The page shows up to {days} days. Older records are not deleted, and file storage (S3) holds a copy too.",
};

export const auditExportJa: Record<keyof typeof auditExportKo, string> = {
  "auditExport.title": "監査記録のコピー",
  "auditExport.unavailable":
    "ファイル保存先がオフ (CHECKPOINT_OBJECT_STORE=disabled) のため、オンにできません。",
  "auditExport.waiting":
    "監査記録の最初のコピーを作る順番を待っています。数分たっても変わらなければ、サーバーの reconciler が動いているか確認してください。",
  "auditExport.silent":
    "{at} から監査記録のコピーについて応答がありません。サーバーの reconciler が動いているか確認してください。",
  "auditExport.running": "監査記録のコピーを作成しています。",
  "auditExport.stopped.object_store_disabled":
    "{since} から監査記録のコピーを作れていません。reconciler の設定でファイル保存先がオフです (CHECKPOINT_OBJECT_STORE=disabled)。",
  "auditExport.stopped.object_store_failed":
    "{since} から監査記録のコピーを作れていません。ファイル保存先に保存できなかったか、保存したものを確認できませんでした。理由は reconciler のログにあります。",
  "auditExport.stopped.rows_failed":
    "{since} から一部の監査記録のコピーを作れていません。データベースから記録を読めなかったか、秘密の値がないかの確認を終えられなかったか、コピーを作ったことを記録できませんでした。理由は reconciler のログにあります。",
  "auditExport.stopped.key_missing":
    "{since} から監査記録のコピーを作れていません。reconciler にエクスポート用のキーがありません。インストールのアップグレードコマンドを同じバージョンでもう一度実行してください。",
  "auditExport.stopped.key_differs":
    "{since} から監査記録のコピーを作れていません。reconciler のエクスポート用のキーがデータベースのものと違います。インストールのアップグレードコマンドを同じバージョンでもう一度実行してください。",
  "auditExport.waitingRows":
    "まだコピーのない記録は{count}件で、最も古いものは {oldest} から待っています。",
  "auditExport.noneWaiting": "コピーのない記録はありません。",
  "auditExport.earlier":
    "オンにする前の記録を読んでいる途中のため、コピーのない記録は増えることがあります。",
  "auditExport.uploaded": "最後のコピーは {at} に作成しました。",
  "auditExport.unlocked":
    "このファイル保存先は、コピーが削除や変更されないようロックしません。",
  "auditExport.copied":
    "画面には{days}日分まで表示します。それより古い記録も削除されず、ファイル保存先 (S3) にもコピーがあります。",
};
