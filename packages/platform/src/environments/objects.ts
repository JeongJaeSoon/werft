export const ENVIRONMENT_OBJECTS = "environments/";

/** What a preparation's own credential reaches of the object store. */
export const environmentScope = (id: string) => `${ENVIRONMENT_OBJECTS}${id}/`;

export const environmentObjectKey = (id: string) =>
  `${environmentScope(id)}files.tar.zst`;

/** The preparation a key belongs to; null for any other key. */
export const environmentOfKey = (key: string): string | null =>
  /^environments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//.exec(
    key,
  )?.[1] ?? null;
