"use server";

import { revalidatePath } from "next/cache";
import {
  addEntry, deleteEntry, entryPage, getShowSeason, markSeasonWatched, rateEpisode, rateSeason, saveEntryField, saveShowEdits, setShowStatus,
  setFavouriteEpisode, setFavouriteSeason, tickEpisode, tickUpToHere, tickUpToSeason, untickEpisode, untickFromHere,
  updateEntry, type Entry,
} from "../../lib/dal";
import { databaseErrorCode } from "../../lib/db/errors";
import type { UntickConfirmation } from "../../lib/entry-input";
import { parseLibraryQuery, type LibrarySearchParams } from "../../lib/library-query";

function refreshLibrary<Result extends { ok: true; entry: Entry } | { ok: false }>(result: Result, refreshShow = false) {
  if (result.ok) {
    revalidatePath("/library");
    if (refreshShow && result.entry.mediaType === "tv") revalidatePath(`/shows/${result.entry.id}`);
  }
  return result;
}

export async function addEntryAction(form: FormData, search?: LibrarySearchParams) {
  const result = await addEntry(Object.fromEntries(form));
  if (!result.ok) return result;
  revalidatePath("/library");
  const placement = await entryPage(parseLibraryQuery(search), result.entry.id).catch((error: unknown) => {
    console.error("Could not place saved entry in library", databaseErrorCode(error) ?? "Unexpected error");
    return null;
  });
  return { ...result, placement };
}

export async function updateEntryAction(form: FormData) {
  return refreshLibrary(await updateEntry(Object.fromEntries(form)), true);
}

export async function saveShowEditsAction(form: FormData) {
  return refreshLibrary(await saveShowEdits(Object.fromEntries(form)), true);
}

export async function saveEntryFieldAction(id: string, field: "rating" | "take", value: string | null) {
  return refreshLibrary(await saveEntryField(id, field, value), true);
}

export async function setShowStatusAction(id: string, status: Entry["status"], progressRevision?: number, headerRevision?: number) {
  return refreshLibrary(await setShowStatus(id, status, progressRevision, headerRevision), true);
}

export async function deleteEntryAction(form: FormData) {
  return refreshLibrary(await deleteEntry(Object.fromEntries(form)));
}

export async function tickEpisodeAction(form: FormData) {
  return refreshLibrary(await tickEpisode(Object.fromEntries(form)), true);
}

export async function untickEpisodeAction(form: FormData, confirmation?: UntickConfirmation) {
  return refreshLibrary(await untickEpisode({ ...Object.fromEntries(form), confirmation }), true);
}

export async function markSeasonWatchedAction(form: FormData) {
  return refreshLibrary(await markSeasonWatched(Object.fromEntries(form)), true);
}

export async function tickUpToHereAction(form: FormData) {
  return refreshLibrary(await tickUpToHere(Object.fromEntries(form)), true);
}

export async function untickFromHereAction(form: FormData, confirmation?: UntickConfirmation) {
  return refreshLibrary(await untickFromHere({ ...Object.fromEntries(form), confirmation }), true);
}

export async function tickUpToSeasonAction(form: FormData) {
  return refreshLibrary(await tickUpToSeason(Object.fromEntries(form)), true);
}

export async function rateSeasonAction(form: FormData) {
  return refreshLibrary(await rateSeason(Object.fromEntries(form)), true);
}

export async function rateEpisodeAction(form: FormData) {
  return refreshLibrary(await rateEpisode(Object.fromEntries(form)), true);
}

export async function setFavouriteEpisodeAction(form: FormData) {
  return refreshLibrary(await setFavouriteEpisode(Object.fromEntries(form)), true);
}

export async function setFavouriteSeasonAction(form: FormData) {
  return refreshLibrary(await setFavouriteSeason(Object.fromEntries(form)), true);
}

/** A season the show page opens: getShowSeason checks the session, ownership and input itself. */
export async function loadShowSeasonAction(id: string, seasonNumber: number) {
  return getShowSeason(id, seasonNumber);
}
