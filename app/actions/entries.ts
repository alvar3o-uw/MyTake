"use server";

import { revalidatePath } from "next/cache";
import { addEntry, deleteEntry, entryPage, updateEntry, type EntryResult } from "../../lib/dal";
import { databaseErrorCode } from "../../lib/db/errors";
import { parseLibraryQuery, type LibrarySearchParams } from "../../lib/library-query";

function refreshLibrary(result: EntryResult) {
  if (result.ok) revalidatePath("/library");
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
  return refreshLibrary(await updateEntry(Object.fromEntries(form)));
}

export async function deleteEntryAction(form: FormData) {
  return refreshLibrary(await deleteEntry(Object.fromEntries(form)));
}
