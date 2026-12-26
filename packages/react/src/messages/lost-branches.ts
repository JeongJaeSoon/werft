/** What a restore could not bring back of branches the session had merged or pushed to. */
export const lostBranchesKo = {
  "session.event.mergedBranchesLost":
    "합치거나 push해 두었던 원격 브랜치의 커밋이 저장소에서 사라져 되살리지 못했습니다: {names}",
  "session.event.mergedBranchesLost.more":
    "합치거나 push해 두었던 원격 브랜치의 커밋이 저장소에서 사라져 되살리지 못했습니다: {names} 외 {more}개",
  "session.event.mergedBranchesLost.unnamed":
    "합치거나 push해 두었던 원격 브랜치의 커밋이 저장소에서 사라져 되살리지 못했습니다: 보일 수 없는 이름의 브랜치 {count}개",
};

export const lostBranchesEn: Record<keyof typeof lostBranchesKo, string> = {
  "session.event.mergedBranchesLost":
    "The commits of remote branches the session had merged or pushed to are gone from the repository, so they could not be brought back: {names}",
  "session.event.mergedBranchesLost.more":
    "The commits of remote branches the session had merged or pushed to are gone from the repository, so they could not be brought back: {names} and {more} more",
  "session.event.mergedBranchesLost.unnamed":
    "The commits of remote branches the session had merged or pushed to are gone from the repository, so they could not be brought back: {count} with a name that cannot be shown",
};

export const lostBranchesJa: Record<keyof typeof lostBranchesKo, string> = {
  "session.event.mergedBranchesLost":
    "取り込んだか push していたリモートブランチのコミットがリポジトリになくなったため、戻せませんでした: {names}",
  "session.event.mergedBranchesLost.more":
    "取り込んだか push していたリモートブランチのコミットがリポジトリになくなったため、戻せませんでした: {names} ほか {more} 件",
  "session.event.mergedBranchesLost.unnamed":
    "取り込んだか push していたリモートブランチのコミットがリポジトリになくなったため、戻せませんでした: 表示できない名前のブランチ {count} 件",
};
