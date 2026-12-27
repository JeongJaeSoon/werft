/** Where the call a person is asked about is made. */
export const inputFolderKo = {
  "session.input.folder": "작업 폴더",
  "session.input.folderRoot": "작업 공간의 맨 위 폴더",
  "session.input.folderOutside": "작업 공간 밖",
} as const;

export const inputFolderEn: Record<keyof typeof inputFolderKo, string> = {
  "session.input.folder": "Folder",
  "session.input.folderRoot": "Top folder of the workspace",
  "session.input.folderOutside": "Outside the workspace",
};

export const inputFolderJa: Record<keyof typeof inputFolderKo, string> = {
  "session.input.folder": "作業フォルダ",
  "session.input.folderRoot": "作業スペースの一番上のフォルダ",
  "session.input.folderOutside": "作業スペースの外",
};
