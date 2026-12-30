import {
  DEFAULT_USER_LOCALE,
  type SaveBlock,
  type SaveBlockKind,
  type UserLocale,
} from "@werft-ai/contracts";

type Said = {
  /** `{it}` stands for the submodule or file. */
  why: string;
  /** What to do about it: only what its reader can. */
  todo: string;
};

const COPY: Record<UserLocale, Record<SaveBlockKind, Said>> = {
  ko: {
    submodule_changed: {
      why: "{it} 안에 커밋하지 않은 변경이 있어요.",
      todo: "그 변경을 submodule의 원격 저장소에 올리거나 되돌려 달라고 말해 주세요.",
    },
    submodule_unpushed: {
      why: "{it}에 원격에 없는 커밋이나 stash가 있어요.",
      todo: "submodule의 원격 저장소에 올리거나, 필요 없으면 없애 달라고 말해 주세요.",
    },
    submodule_remote_silent: {
      why: "{it}의 원격이 답하지 않아서, 안의 커밋이 원격에도 있는지 확인하지 못했어요.",
      todo: "계속 이러면 워크스페이스 오너에게 그 원격의 주소와 네트워크 접근을 확인해 달라고 해 주세요.",
    },
    submodule_remote_barred: {
      why: "{it}의 원격에 지금은 확인할 수 없어서, 안의 커밋이 원격에도 있는지 알 수 없어요.",
      todo: "저를 멘션하고 `!restart`를 쓰면 새로 시작할 수 있어요. 그러면 마지막으로 저장한 뒤에 한 일은 사라질 수 있어요.",
    },
    submodule_moved: {
      why: "{it}의 커밋이 이 저장소에 적힌 커밋과 달라요.",
      todo: "바뀐 커밋을 이 저장소에 반영하거나 원래 커밋으로 되돌려 달라고 말해 주세요.",
    },
    submodule_folder: {
      why: "{it}의 폴더를 git이 읽지 못하거나, submodule의 것이 아닌 파일이 들어 있어요.",
      todo: "그 폴더를 원래대로 돌려놓아 달라고 말해 주세요.",
    },
    nested_repository: {
      why: "작업 공간 안에 저장할 수 없는 {it} 폴더가 있어요. clone이나 worktree, 새로 넣은 submodule이 그래요.",
      todo: "필요한 것을 원격에 올린 뒤 그 폴더를 지워 달라고 말해 주세요.",
    },
    merge_conflict: {
      why: "{it}의 병합 충돌이 풀리지 않았어요.",
      todo: "충돌을 풀거나 병합을 취소해 달라고 말해 주세요.",
    },
    git_setup: {
      why: "저장소의 git 상태가 저장할 수 없는 모양이에요. 얕은 clone, sparse checkout, 커밋이 없는 저장소 같은 경우예요.",
      todo: "저장할 수 있는 상태로 바꿔 달라고 말해 주세요.",
    },
    file_rewritten: {
      why: "{it}의 내용이 .gitattributes의 규칙과 맞지 않아서, 저장하면 내용이 달라져요.",
      todo: "파일이나 규칙을 서로 맞춰 달라고 말해 주세요.",
    },
    file_name: {
      why: "이름이 UTF-8이 아니어서 읽을 수 없는 파일이 있어요.",
      todo: "그 파일의 이름을 바꾸거나 지워 달라고 말해 주세요.",
    },
    file_type: {
      why: "링크나 소켓처럼 일반 파일이 아닌 것이 있어요: {it}.",
      todo: "필요 없으면 지워 달라고 말해 주세요.",
    },
    changing: {
      why: "저장하는 동안 파일이 계속 바뀌었어요.",
      todo: "파일을 쓰는 프로그램이 돌고 있으면 멈춰 달라고 말해 주세요.",
    },
    program_running: {
      why: "아직 돌고 있는 프로그램이 있어요.",
      todo: "필요 없으면 멈춰 달라고 말해 주세요.",
    },
    too_large: {
      why: "작업 공간이 저장할 수 있는 크기를 넘었어요.",
      todo: "필요 없는 큰 파일을 지워 달라고 말해 주세요.",
    },
    git_limit: {
      why: "저장할 때 git이 쓸 수 있는 메모리나 시간, 크기를 넘었어요.",
      todo: "필요 없는 아주 큰 파일이나 변경을 지워 달라고 말해 주세요.",
    },
    contents_missing: {
      why: "저장에 필요한 예전 파일의 내용이 작업 공간에 없고, 이 세션의 저장소에도 없어요.",
      todo: "그 내용이 있는 원격에서 받거나, 그 내용이 필요한 커밋을 빼 달라고 말해 주세요.",
    },
    repository_unreachable: {
      why: "저장에 필요한 예전 파일의 내용을 저장소에서 받지 못했어요.",
      todo: "계속 이러면 워크스페이스 오너에게 이 저장소의 접근 권한과 네트워크를 확인해 달라고 해 주세요.",
    },
    storage: {
      why: "작업을 저장하는 서버에 올리지 못했어요.",
      todo: "계속 이러면 Werft를 운영하는 분에게 알려 주세요.",
    },
    unknown: {
      why: "저장하지 못한 까닭은 확인하지 못했어요.",
      todo: "계속 이러면 Werft를 운영하는 분에게 알려 주세요.",
    },
  },
  ja: {
    submodule_changed: {
      why: "{it} の中に、コミットしていない変更があります。",
      todo: "その変更を submodule のリモートにプッシュするか、元に戻すよう伝えてください。",
    },
    submodule_unpushed: {
      why: "{it} に、リモートにないコミットか stash があります。",
      todo: "submodule のリモートにプッシュするか、不要なら削除するよう伝えてください。",
    },
    submodule_remote_silent: {
      why: "{it} のリモートが応答せず、中のコミットがリモートにもあるか確認できませんでした。",
      todo: "続くようなら、ワークスペースオーナーにそのリモートのアドレスとネットワークアクセスを確認するよう頼んでください。",
    },
    submodule_remote_barred: {
      why: "{it} のリモートに今は確認できないため、中のコミットがリモートにもあるか分かりません。",
      todo: "私をメンションして `!restart` と書くと、最初からやり直せます。その場合、最後に保存した後の作業は失われる可能性があります。",
    },
    submodule_moved: {
      why: "{it} のコミットが、このリポジトリに記録されたコミットと違います。",
      todo: "変わったコミットをこのリポジトリに反映するか、元のコミットに戻すよう伝えてください。",
    },
    submodule_folder: {
      why: "{it} のフォルダを git が読めないか、submodule のものではないファイルが入っています。",
      todo: "そのフォルダを元に戻すよう伝えてください。",
    },
    nested_repository: {
      why: "作業スペースの中に、保存できない{it}のフォルダがあります。clone や worktree、新しく追加した submodule が当てはまります。",
      todo: "必要なものをリモートにプッシュしてから、そのフォルダを削除するよう伝えてください。",
    },
    merge_conflict: {
      why: "{it} のマージの競合が解決していません。",
      todo: "競合を解決するか、マージを取り消すよう伝えてください。",
    },
    git_setup: {
      why: "リポジトリの git の状態が、保存できない形になっています。shallow clone、sparse checkout、コミットのないリポジトリなどです。",
      todo: "保存できる状態に変えるよう伝えてください。",
    },
    file_rewritten: {
      why: "{it} の内容が .gitattributes のルールと合わず、保存すると内容が変わります。",
      todo: "ファイルかルールを合わせるよう伝えてください。",
    },
    file_name: {
      why: "名前が UTF-8 ではなく、読めないファイルがあります。",
      todo: "そのファイルの名前を変えるか、削除するよう伝えてください。",
    },
    file_type: {
      why: "リンクやソケットなど、通常のファイルではないものがあります: {it}。",
      todo: "不要なら削除するよう伝えてください。",
    },
    changing: {
      why: "保存している間、ファイルが変わり続けました。",
      todo: "ファイルに書き込むプログラムが動いていれば、止めるよう伝えてください。",
    },
    program_running: {
      why: "まだ動いているプログラムがあります。",
      todo: "不要なら止めるよう伝えてください。",
    },
    too_large: {
      why: "作業スペースが、保存できる大きさを超えました。",
      todo: "不要な大きいファイルを削除するよう伝えてください。",
    },
    git_limit: {
      why: "保存のときに git が使えるメモリ、時間、サイズを超えました。",
      todo: "不要なとても大きいファイルや変更を削除するよう伝えてください。",
    },
    contents_missing: {
      why: "保存に必要な古いファイルの内容が、作業スペースにもこのセッションのリポジトリにもありません。",
      todo: "その内容があるリモートから取得するか、その内容が必要なコミットを外すよう伝えてください。",
    },
    repository_unreachable: {
      why: "保存に必要な古いファイルの内容を、リポジトリから取得できませんでした。",
      todo: "続くようなら、ワークスペースオーナーにこのリポジトリのアクセス権とネットワークを確認するよう頼んでください。",
    },
    storage: {
      why: "作業を保存するサーバーにアップロードできませんでした。",
      todo: "続くようなら、Werft の運用担当者に知らせてください。",
    },
    unknown: {
      why: "保存できなかった理由は確認できませんでした。",
      todo: "続くようなら、Werft の運用担当者に知らせてください。",
    },
  },
  en: {
    submodule_changed: {
      why: "There are uncommitted changes in {it}.",
      todo: "Ask me to push them to the submodule's remote, or to undo them.",
    },
    submodule_unpushed: {
      why: "There are commits or stashes in {it} that its remote does not have.",
      todo: "Ask me to push them to the submodule's remote, or to remove them if they are not needed.",
    },
    submodule_remote_silent: {
      why: "The remote of {it} did not answer, so I couldn't check whether it has the commits in it.",
      todo: "If this goes on, ask a workspace owner to check that remote's address and network access.",
    },
    submodule_remote_barred: {
      why: "The remote of {it} can't be asked right now, so I can't tell whether it has the commits in it.",
      todo: "Mention me with `!restart` to start over. What was done after the last save may then be lost.",
    },
    submodule_moved: {
      why: "The commit of {it} is not the one this repository has recorded.",
      todo: "Ask me to record the new commit in this repository, or to go back to the old one.",
    },
    submodule_folder: {
      why: "Git cannot read the folder of {it}, or there are files in it that are not the submodule's.",
      todo: "Ask me to put that folder back as it was.",
    },
    nested_repository: {
      why: "The workspace has a folder that can't be saved: {it}. A clone, a worktree or a newly added submodule is like that.",
      todo: "Ask me to push what you need from it and then delete the folder.",
    },
    merge_conflict: {
      why: "The merge conflicts in {it} are not resolved.",
      todo: "Ask me to resolve them, or to cancel the merge.",
    },
    git_setup: {
      why: "The repository's git state is one that can't be saved, such as a shallow clone, a sparse checkout or a repository with no commit.",
      todo: "Ask me to change it to one that can be saved.",
    },
    file_rewritten: {
      why: "The content of {it} does not match the rules in .gitattributes, so saving it would change it.",
      todo: "Ask me to make the file and the rules match.",
    },
    file_name: {
      why: "There is a file whose name can't be read because it is not UTF-8.",
      todo: "Ask me to rename or delete that file.",
    },
    file_type: {
      why: "There is something that is not a regular file, such as a link or a socket: {it}.",
      todo: "Ask me to delete it if it is not needed.",
    },
    changing: {
      why: "Files kept changing while they were being saved.",
      todo: "If a program is still writing files, ask me to stop it.",
    },
    program_running: {
      why: "A program is still running.",
      todo: "Ask me to stop it if it is not needed.",
    },
    too_large: {
      why: "The workspace is larger than what can be saved.",
      todo: "Ask me to delete large files that are not needed.",
    },
    git_limit: {
      why: "Saving took more memory, time or space than git may use.",
      todo: "Ask me to delete very large files or changes that are not needed.",
    },
    contents_missing: {
      why: "Saving needs contents of old files that are neither in the workspace nor in this session's repository.",
      todo: "Ask me to download them from a remote that has them, or to drop the commits that need them.",
    },
    repository_unreachable: {
      why: "I couldn't download the contents of old files that saving needs from the repository.",
      todo: "If this goes on, ask a workspace owner to check the access to this repository and the network.",
    },
    storage: {
      why: "The work could not be uploaded to the server that keeps it.",
      todo: "If this goes on, tell the people who run Werft.",
    },
    unknown: {
      why: "I couldn't find out why it can't be saved.",
      todo: "If this goes on, tell the people who run Werft.",
    },
  },
};

const NOUNS: Record<
  UserLocale,
  Record<"submodule" | "repository" | "file", [named: string, unnamed: string]>
> = {
  ko: {
    submodule: ["submodule {name}", "submodule 하나"],
    repository: ["저장소 {name}", "저장소"],
    file: ["파일 {name}", "파일 하나"],
  },
  ja: {
    submodule: ["submodule {name}", "ある submodule"],
    repository: ["リポジトリ {name} ", "リポジトリ"],
    file: ["ファイル {name}", "あるファイル"],
  },
  en: {
    submodule: ["the submodule {name}", "a submodule"],
    repository: ["{name}", "another repository"],
    file: ["the file {name}", "a file"],
  },
};

/**
 * What a cause is called, and what to do about it. The name is a code span,
 * as in `unrestoredPathsList`.
 */
export function saveBlockSaid(
  locale: UserLocale | null | undefined,
  { kind, path }: SaveBlock,
): Said {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const { why, todo } = COPY[lang][kind];
  const [named, unnamed] =
    NOUNS[lang][
      kind.startsWith("submodule_")
        ? "submodule"
        : kind === "nested_repository"
          ? "repository"
          : "file"
    ];
  const it =
    path === null ? unnamed : named.replace("{name}", () => `\`${path}\``);
  return { why: why.replace("{it}", () => it), todo };
}
