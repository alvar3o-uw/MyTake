import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";

const hostname = "127.0.0.1";

test("the production homepage responds with the landing's headline", async () => {
  const listener = createServer().listen(0, hostname);
  await once(listener, "listening");
  const { port } = listener.address() as AddressInfo;
  const closed = once(listener, "close");
  listener.close();
  await closed;

  const server = spawn("npm", ["start", "--", "--hostname", hostname, "--port", String(port)], {
    detached: true,
    stdio: "ignore",
  });
  const stopped = new Promise<void>((resolve) => server.once("close", () => resolve()));
  let startupError: Error | undefined;
  server.once("error", (error) => {
    startupError = error;
  });

  try {
    const deadline = AbortSignal.timeout(15_000);
    const url = `http://${hostname}:${port}/`;
    let response: Response | undefined;

    while (!response) {
      if (startupError) throw startupError;
      if (server.exitCode !== null) throw new Error(`npm start exited with code ${server.exitCode}`);

      try {
        response = await fetch(url, { signal: deadline });
      } catch (error) {
        if (deadline.aborted) throw new Error("Next.js did not respond within 15 seconds", { cause: error });
        await delay(100);
      }
    }

    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/<h1(?:\s[^>]*)?>\s*Your take on what you watch\.\s*<\/h1>/);
  } finally {
    // npm starts Next.js through a shell, so signal the entire process group.
    if (server.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    await stopped;
  }
}, 20_000);
