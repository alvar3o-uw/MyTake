import type { ShowRead } from "@/lib/dal";
export type ShowView = Omit<ShowRead, "header"> & {
  header: Pick<ShowRead["header"], "id" | "mediaType" | "tmdbId" | "status" | "rating" | "take" | "title" | "progressRevision" | "headerRevision" | "updatedAt">;
};
