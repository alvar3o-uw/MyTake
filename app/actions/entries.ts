"use server";

import { addEntry, deleteEntry, updateEntry } from "../../lib/dal";

export async function addEntryAction(form: FormData) {
  return addEntry(Object.fromEntries(form));
}

export async function updateEntryAction(form: FormData) {
  return updateEntry(Object.fromEntries(form));
}

export async function deleteEntryAction(form: FormData) {
  return deleteEntry(Object.fromEntries(form));
}
