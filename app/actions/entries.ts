"use server";

import { revalidatePath } from "next/cache";
import { addEntry, deleteEntry, entryPage, updateEntry, type EntryResult } from "../../lib/dal";
import { parseLibraryQuery, type LibrarySearchParams } from "../../lib/library-query";

function refreshLibrary(result: EntryResult) {
  if (result.ok) revalidatePath("/library");
  return result;
}

export async function addEntryAction(form: FormData, search?: LibrarySearchParams) {
  const result = await addEntry(Object.fromEntries(form));
  if (!result.ok) return result;
  const placement = await entryPage(parseLibraryQuery(search), result.entry.id);
  revalidatePath("/library");
  return { ...result, placement };
}

export async function updateEntryAction(form: FormData) {
  return refreshLibrary(await updateEntry(Object.fromEntries(form)));
}

export async function deleteEntryAction(form: FormData) {
  return refreshLibrary(await deleteEntry(Object.fromEntries(form)));
}
