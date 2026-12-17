"use server";

import { revalidatePath } from "next/cache";
import { unauthorized } from "next/navigation";
import {
  addEntry, deleteEntry, entryPage, getShowSeason, markSeasonWatched, rateEpisode, rateSeason, saveEntryField, saveShowEdits, setShowStatus,
  setFavouriteEpisode, setFavouriteSeason, tickEpisode, tickUpToHere, tickUpToSeason, untickEpisode, untickFromHere,
  UnauthorizedError, updateEntry, type Entry,
} from "../../lib/dal";
import { databaseErrorCode } from "../../lib/db/errors";
import type { UntickConfirmation } from "../../lib/entry-input";
import { parseLibraryQuery, type LibrarySearchParams } from "../../lib/library-query";

function respondToUnauthorized(error: unknown): never {
  if (error instanceof UnauthorizedError) unauthorized();
  throw error;
}

async function refreshLibrary<Result extends { ok: true; entry: Entry } | { ok: false }>(
  pending: Promise<Result>, refreshShow = false,
) {
  const result = await pending.catch(respondToUnauthorized);
  if (result.ok) {
    revalidatePath("/library");
    if (refreshShow && result.entry.mediaType === "tv") revalidatePath(`/shows/${result.entry.id}`);
  }
  return result;
}

export async function addEntryAction(form: FormData, search?: LibrarySearchParams) {
  const result = await addEntry(Object.fromEntries(form)).catch(respondToUnauthorized);
  if (!result.ok) return result;
  revalidatePath("/library");
  const placement = await entryPage(parseLibraryQuery(search), result.entry.id).catch((error: unknown) => {
    console.error("Could not place saved entry in library", databaseErrorCode(error) ?? "Unexpected error");
    return null;
  });
  return { ...result, placement };
}

export async function updateEntryAction(form: FormData) {
  return refreshLibrary(updateEntry(Object.fromEntries(form)), true);
}

export async function saveShowEditsAction(form: FormData) {
  return refreshLibrary(saveShowEdits(Object.fromEntries(form)), true);
}

export async function saveEntryFieldAction(id: string, field: "rating" | "take", value: string | null) {
  return refreshLibrary(saveEntryField(id, field, value), true);
}

export async function setShowStatusAction(id: string, status: Entry["status"], progressRevision?: number) {
  return refreshLibrary(setShowStatus(id, status, progressRevision), true);
}

export async function deleteEntryAction(form: FormData) {
  return refreshLibrary(deleteEntry(Object.fromEntries(form)));
}

export async function tickEpisodeAction(form: FormData) {
  return refreshLibrary(tickEpisode(Object.fromEntries(form)), true);
}

export async function untickEpisodeAction(form: FormData, confirmation?: UntickConfirmation) {
  return refreshLibrary(untickEpisode({ ...Object.fromEntries(form), confirmation }), true);
}

export async function markSeasonWatchedAction(form: FormData) {
  return refreshLibrary(markSeasonWatched(Object.fromEntries(form)), true);
}

export async function tickUpToHereAction(form: FormData) {
  return refreshLibrary(tickUpToHere(Object.fromEntries(form)), true);
}

export async function untickFromHereAction(form: FormData, confirmation?: UntickConfirmation) {
  return refreshLibrary(untickFromHere({ ...Object.fromEntries(form), confirmation }), true);
}

export async function tickUpToSeasonAction(form: FormData) {
  return refreshLibrary(tickUpToSeason(Object.fromEntries(form)), true);
}

export async function rateSeasonAction(form: FormData) {
  return refreshLibrary(rateSeason(Object.fromEntries(form)), true);
}

export async function rateEpisodeAction(form: FormData) {
  return refreshLibrary(rateEpisode(Object.fromEntries(form)), true);
}

export async function setFavouriteEpisodeAction(form: FormData) {
  return refreshLibrary(setFavouriteEpisode(Object.fromEntries(form)), true);
}

export async function setFavouriteSeasonAction(form: FormData) {
  return refreshLibrary(setFavouriteSeason(Object.fromEntries(form)), true);
}

/** A season the show page opens: getShowSeason checks the session, ownership and input itself. */
export async function loadShowSeasonAction(id: string, seasonNumber: number) {
  return getShowSeason(id, seasonNumber).catch(respondToUnauthorized);
}
