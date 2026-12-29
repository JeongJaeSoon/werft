import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

export const revalidate = false;

// Not /api/search: /api on the Pages site is the Scalar reference.
// Search never sorts by a field, and the sort tables are a quarter of the file.
export const { staticGET: GET } = createFromSource(source, {
  sort: { enabled: false },
});
