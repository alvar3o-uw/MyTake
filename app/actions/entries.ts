"use server";

import { revalidatePath } from "next/cache";
import { addEntry, deleteEntry, updateEntry, type EntryResult } from "../../lib/dal";

function refreshLibrary(result: EntryResult) {
  if (result.ok) revalidatePath("/library");
  return result;
}

export async function addEntryAction(form: FormData) {
  return refreshLibrary(await addEntry(Object.fromEntries(form)));
}

export async function updateEntryAction(form: FormData) {
  return refreshLibrary(await updateEntry(Object.fromEntries(form)));
}

export async function deleteEntryAction(form: FormData) {
  return refreshLibrary(await deleteEntry(Object.fromEntries(form)));
}
