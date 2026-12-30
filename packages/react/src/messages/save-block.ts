import type { SaveBlockKind } from "@werft-ai/contracts";

/**
 * Why a session's work cannot be saved and what to do about it, by
 * `SAVE_BLOCK_KINDS` (`session.checkpointHeld.tooLarge` is the line for
 * `too_large`). `{it}` is one of the `it` lines, filled with the name of the
 * submodule or file, or one that says there is a name not shown.
 */
type SaveBlockMessages<P extends string = "session.saveBlock."> = Record<
  | `${P}${Exclude<SaveBlockKind, "too_large">}`
  | `${P}it.${"submodule" | "repository" | "file"}${"" | ".unnamed"}`,
  string
>;

export const saveBlockKo = {
  "session.saveBlock.it.submodule": "submodule {name}",
  "session.saveBlock.it.submodule.unnamed": "submodule 하나",
  "session.saveBlock.it.repository": "저장소 {name}",
  "session.saveBlock.it.repository.unnamed": "저장소",
  "session.saveBlock.it.file": "파일 {name}",
  "session.saveBlock.it.file.unnamed": "파일 하나",
  "session.saveBlock.submodule_changed":
    "{it} 안에 커밋하지 않은 변경이 있습니다. 그 변경을 submodule의 원격 저장소에 올리거나 되돌려 달라고 에이전트에게 말하세요.",
  "session.saveBlock.submodule_unpushed":
    "{it}에 원격에 없는 커밋이나 stash가 있습니다. submodule의 원격 저장소에 올리거나, 필요 없으면 없애 달라고 에이전트에게 말하세요.",
  "session.saveBlock.submodule_remote_silent":
    "{it}의 원격이 답하지 않아서, 안의 커밋이 원격에도 있는지 확인하지 못했습니다. 계속 이러면 워크스페이스 오너에게 그 원격의 주소와 네트워크 접근을 확인해 달라고 하세요.",
  "session.saveBlock.submodule_remote_barred":
    "{it}의 원격에 지금은 확인할 수 없어서, 안의 커밋이 원격에도 있는지 알 수 없습니다. 위쪽 메뉴(⋯)에서 새로 시작할 수 있고, 그러면 마지막으로 저장한 뒤에 한 일은 사라질 수 있습니다.",
  "session.saveBlock.submodule_moved":
    "{it}의 커밋이 이 저장소에 적힌 커밋과 다릅니다. 바뀐 커밋을 이 저장소에 반영하거나 원래 커밋으로 되돌려 달라고 에이전트에게 말하세요.",
  "session.saveBlock.submodule_folder":
    "{it}의 폴더를 git이 읽지 못하거나, submodule의 것이 아닌 파일이 들어 있습니다. 그 폴더를 원래대로 돌려놓아 달라고 에이전트에게 말하세요.",
  "session.saveBlock.nested_repository":
    "작업 공간 안에 저장할 수 없는 {it} 폴더가 있습니다. clone이나 worktree, 새로 넣은 submodule이 그렇습니다. 필요한 것을 원격에 올린 뒤 그 폴더를 지워 달라고 에이전트에게 말하세요.",
  "session.saveBlock.merge_conflict":
    "{it}의 병합 충돌이 풀리지 않았습니다. 충돌을 풀거나 병합을 취소해 달라고 에이전트에게 말하세요.",
  "session.saveBlock.git_setup":
    "저장소의 git 상태가 저장할 수 없는 모양입니다. 얕은 clone, sparse checkout, 커밋이 없는 저장소 같은 경우입니다. 저장할 수 있는 상태로 바꿔 달라고 에이전트에게 말하세요.",
  "session.saveBlock.file_rewritten":
    "{it}의 내용이 .gitattributes의 규칙과 맞지 않아서, 저장하면 내용이 달라집니다. 파일이나 규칙을 서로 맞춰 달라고 에이전트에게 말하세요.",
  "session.saveBlock.file_name":
    "이름이 UTF-8이 아니어서 읽을 수 없는 파일이 있습니다. 그 파일의 이름을 바꾸거나 지워 달라고 에이전트에게 말하세요.",
  "session.saveBlock.file_type":
    "링크나 소켓처럼 일반 파일이 아닌 것이 있습니다: {it}. 필요 없으면 지워 달라고 에이전트에게 말하세요.",
  "session.saveBlock.changing":
    "저장하는 동안 파일이 계속 바뀌었습니다. 파일을 쓰는 프로그램이 돌고 있으면 멈춰 달라고 에이전트에게 말하세요.",
  "session.saveBlock.program_running":
    "아직 돌고 있는 프로그램이 있습니다. 필요 없으면 멈춰 달라고 에이전트에게 말하세요.",
  "session.saveBlock.git_limit":
    "저장할 때 git이 쓸 수 있는 메모리나 시간, 크기를 넘었습니다. 필요 없는 아주 큰 파일이나 변경을 지워 달라고 에이전트에게 말하세요.",
  "session.saveBlock.contents_missing":
    "저장에 필요한 예전 파일의 내용이 작업 공간에 없고, 이 세션의 저장소에도 없습니다. 그 내용이 있는 원격에서 받거나, 그 내용이 필요한 커밋을 빼 달라고 에이전트에게 말하세요.",
  "session.saveBlock.repository_unreachable":
    "저장에 필요한 예전 파일의 내용을 저장소에서 받지 못했습니다. 계속 이러면 워크스페이스 오너에게 이 저장소의 접근 권한과 네트워크를 확인해 달라고 하세요.",
  "session.saveBlock.storage":
    "작업을 저장하는 서버에 올리지 못했습니다. 계속 이러면 Werft를 운영하는 분에게 알려 주세요.",
  "session.saveBlock.unknown":
    "저장하지 못한 까닭은 확인하지 못했습니다. 계속 이러면 Werft를 운영하는 분에게 알려 주세요.",
} satisfies SaveBlockMessages;

export const saveBlockEn = {
  "session.saveBlock.it.submodule": "the submodule {name}",
  "session.saveBlock.it.submodule.unnamed": "a submodule",
  "session.saveBlock.it.repository": "{name}",
  "session.saveBlock.it.repository.unnamed": "another repository",
  "session.saveBlock.it.file": "the file {name}",
  "session.saveBlock.it.file.unnamed": "a file",
  "session.saveBlock.submodule_changed":
    "There are uncommitted changes in {it}. Ask the agent to push them to the submodule's remote, or to undo them.",
  "session.saveBlock.submodule_unpushed":
    "There are commits or stashes in {it} that its remote does not have. Ask the agent to push them to the submodule's remote, or to remove them if they are not needed.",
  "session.saveBlock.submodule_remote_silent":
    "The remote of {it} did not answer, so whether it has the commits in it could not be checked. If this goes on, ask a workspace owner to check that remote's address and network access.",
  "session.saveBlock.submodule_remote_barred":
    "The remote of {it} can't be asked right now, so whether it has the commits in it is not known. You can start over in the menu (⋯) at the top. What was done after the last save may then be lost.",
  "session.saveBlock.submodule_moved":
    "The commit of {it} is not the one this repository has recorded. Ask the agent to record the new commit in this repository, or to go back to the old one.",
  "session.saveBlock.submodule_folder":
    "Git cannot read the folder of {it}, or there are files in it that are not the submodule's. Ask the agent to put that folder back as it was.",
  "session.saveBlock.nested_repository":
    "The workspace has a folder that can't be saved: {it}. A clone, a worktree or a newly added submodule is like that. Ask the agent to push what you need from it and then delete the folder.",
  "session.saveBlock.merge_conflict":
    "The merge conflicts in {it} are not resolved. Ask the agent to resolve them, or to cancel the merge.",
  "session.saveBlock.git_setup":
    "The repository's git state is one that can't be saved, such as a shallow clone, a sparse checkout or a repository with no commit. Ask the agent to change it to one that can be saved.",
  "session.saveBlock.file_rewritten":
    "The content of {it} does not match the rules in .gitattributes, so saving it would change it. Ask the agent to make the file and the rules match.",
  "session.saveBlock.file_name":
    "There is a file whose name can't be read because it is not UTF-8. Ask the agent to rename or delete that file.",
  "session.saveBlock.file_type":
    "There is something that is not a regular file, such as a link or a socket: {it}. Ask the agent to delete it if it is not needed.",
  "session.saveBlock.changing":
    "Files kept changing while they were being saved. If a program is still writing files, ask the agent to stop it.",
  "session.saveBlock.program_running":
    "A program is still running. Ask the agent to stop it if it is not needed.",
  "session.saveBlock.git_limit":
    "Saving took more memory, time or space than git may use. Ask the agent to delete very large files or changes that are not needed.",
  "session.saveBlock.contents_missing":
    "Saving needs contents of old files that are neither in the workspace nor in this session's repository. Ask the agent to download them from a remote that has them, or to drop the commits that need them.",
  "session.saveBlock.repository_unreachable":
    "The contents of old files that saving needs could not be downloaded from the repository. If this goes on, ask a workspace owner to check the access to this repository and the network.",
  "session.saveBlock.storage":
    "The work could not be uploaded to the server that keeps it. If this goes on, tell the people who run Werft.",
  "session.saveBlock.unknown":
    "The reason it can't be saved could not be found out. If this goes on, tell the people who run Werft.",
} satisfies SaveBlockMessages;

export const saveBlockJa = {
  "session.saveBlock.it.submodule": "submodule {name}",
  "session.saveBlock.it.submodule.unnamed": "ある submodule",
  "session.saveBlock.it.repository": "リポジトリ {name} ",
  "session.saveBlock.it.repository.unnamed": "リポジトリ",
  "session.saveBlock.it.file": "ファイル {name}",
  "session.saveBlock.it.file.unnamed": "あるファイル",
  "session.saveBlock.submodule_changed":
    "{it} の中に、コミットしていない変更があります。その変更を submodule のリモートにプッシュするか、元に戻すようエージェントに伝えてください。",
  "session.saveBlock.submodule_unpushed":
    "{it} に、リモートにないコミットか stash があります。submodule のリモートにプッシュするか、不要なら削除するようエージェントに伝えてください。",
  "session.saveBlock.submodule_remote_silent":
    "{it} のリモートが応答せず、中のコミットがリモートにもあるか確認できませんでした。続くようなら、ワークスペースオーナーにそのリモートのアドレスとネットワークアクセスを確認するよう頼んでください。",
  "session.saveBlock.submodule_remote_barred":
    "{it} のリモートに今は確認できないため、中のコミットがリモートにもあるか分かりません。上のメニュー（⋯）で最初からやり直せます。その場合、最後に保存した後の作業は失われる可能性があります。",
  "session.saveBlock.submodule_moved":
    "{it} のコミットが、このリポジトリに記録されたコミットと違います。変わったコミットをこのリポジトリに反映するか、元のコミットに戻すようエージェントに伝えてください。",
  "session.saveBlock.submodule_folder":
    "{it} のフォルダを git が読めないか、submodule のものではないファイルが入っています。そのフォルダを元に戻すようエージェントに伝えてください。",
  "session.saveBlock.nested_repository":
    "作業スペースの中に、保存できない{it}のフォルダがあります。clone や worktree、新しく追加した submodule が当てはまります。必要なものをリモートにプッシュしてから、そのフォルダを削除するようエージェントに伝えてください。",
  "session.saveBlock.merge_conflict":
    "{it} のマージの競合が解決していません。競合を解決するか、マージを取り消すようエージェントに伝えてください。",
  "session.saveBlock.git_setup":
    "リポジトリの git の状態が、保存できない形になっています。shallow clone、sparse checkout、コミットのないリポジトリなどです。保存できる状態に変えるようエージェントに伝えてください。",
  "session.saveBlock.file_rewritten":
    "{it} の内容が .gitattributes のルールと合わず、保存すると内容が変わります。ファイルかルールを合わせるようエージェントに伝えてください。",
  "session.saveBlock.file_name":
    "名前が UTF-8 ではなく、読めないファイルがあります。そのファイルの名前を変えるか、削除するようエージェントに伝えてください。",
  "session.saveBlock.file_type":
    "リンクやソケットなど、通常のファイルではないものがあります: {it}。不要なら削除するようエージェントに伝えてください。",
  "session.saveBlock.changing":
    "保存している間、ファイルが変わり続けました。ファイルに書き込むプログラムが動いていれば、止めるようエージェントに伝えてください。",
  "session.saveBlock.program_running":
    "まだ動いているプログラムがあります。不要なら止めるようエージェントに伝えてください。",
  "session.saveBlock.git_limit":
    "保存のときに git が使えるメモリ、時間、サイズを超えました。不要なとても大きいファイルや変更を削除するようエージェントに伝えてください。",
  "session.saveBlock.contents_missing":
    "保存に必要な古いファイルの内容が、作業スペースにもこのセッションのリポジトリにもありません。その内容があるリモートから取得するか、その内容が必要なコミットを外すようエージェントに伝えてください。",
  "session.saveBlock.repository_unreachable":
    "保存に必要な古いファイルの内容を、リポジトリから取得できませんでした。続くようなら、ワークスペースオーナーにこのリポジトリのアクセス権とネットワークを確認するよう頼んでください。",
  "session.saveBlock.storage":
    "作業を保存するサーバーにアップロードできませんでした。続くようなら、Werft の運用担当者に知らせてください。",
  "session.saveBlock.unknown":
    "保存できなかった理由は確認できませんでした。続くようなら、Werft の運用担当者に知らせてください。",
} satisfies SaveBlockMessages;
