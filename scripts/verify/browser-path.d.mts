export const EGO_LITE: string;
export function pickBrowserPath(
  given?: string,
  exists?: (path: string) => boolean,
): string | undefined;
export function browserToSpawn(given?: string): Promise<string>;
