export const ENVIRONMENT_OBJECTS = "environments/";

/** Where a preparation's file goes, and nowhere else. */
export const environmentObjectKey = (id: string) =>
  `${ENVIRONMENT_OBJECTS}${id}.tar.zst`;

/** The preparation a key is the file of; null for any other key. */
export const environmentOfKey = (key: string): string | null =>
  /^environments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.tar\.zst$/.exec(
    key,
  )?.[1] ?? null;
