import { writeFile } from "node:fs/promises";

export const credentialsWriteFailure = "Could not write the credentials file";

export async function writeCredentials(path, { email, password, app }) {
  try {
    await writeFile(path, `${JSON.stringify({ email, password, app })}\n`, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error(credentialsWriteFailure);
  }
}
