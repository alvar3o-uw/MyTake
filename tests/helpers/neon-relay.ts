import { once, type EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";

type Socket = EventEmitter & { readyState: number; send(data: Uint8Array): void; terminate(): void };
type Server = EventEmitter & {
  address(): { port: number };
  close(callback: () => void): void;
};

const { Server: WebSocketServer } = createRequire(import.meta.url)("next/dist/compiled/ws") as {
  Server: new (options: { host: string; port: number }) => Server;
};

function message(type: string, body: Buffer) {
  const header = Buffer.alloc(5);
  header.write(type);
  header.writeUInt32BE(4 + body.length, 1);
  return Buffer.concat([header, body]);
}

const ready = message("Z", Buffer.from("I"));
const authOk = message("R", Buffer.alloc(4));

// Adapted from the F4 review's loopback probe. PGlite supplies one backend session.
export async function neonRelay(pg: PGlite) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const { wsProxy, useSecureWebSocket, pipelineConnect } = neonConfig;
  neonConfig.wsProxy = () => `127.0.0.1:${server.address().port}`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.pipelineConnect = false;

  const sockets = new Set<Socket>();
  const statements: string[] = [];
  const errors: unknown[] = [];
  let fault: { match: RegExp; code: string } | undefined;
  let hold: { match: RegExp; arrived: () => void; released: Promise<void> } | undefined;
  let pending = Promise.resolve();
  server.on("connection", (socket: Socket) => {
    let startup = true;
    let drainingFailure = false;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("message", (data: Buffer) => {
      pending = pending.then(async () => {
        let bytes = data;
        if (startup) {
          startup = false;
          socket.send(Buffer.concat([authOk, ready]));
          bytes = bytes.subarray(bytes.readInt32BE(0));
        }
        while (bytes.length) {
          const kind = String.fromCharCode(bytes[0]);
          const size = 1 + bytes.readInt32BE(1);
          if (size <= 0 || size > bytes.length) throw new Error("Unexpected relay framing");
          const packet = bytes.subarray(0, size);
          bytes = bytes.subarray(size);
          if (kind === "X" || kind === "p") continue;
          if (kind === "P" || kind === "Q") {
            const start = kind === "P" ? packet.indexOf(0, 5) + 1 : 5;
            const statement = packet.toString("utf8", start, packet.indexOf(0, start));
            statements.push(statement);
            if (hold?.match.test(statement)) {
              const stalled = hold;
              hold = undefined;
              stalled.arrived();
              await Promise.race([stalled.released, once(socket, "close")]);
              if (socket.readyState !== 1) {
                await pg.exec("ROLLBACK");
                return;
              }
            }
            if (fault?.match.test(statement)) {
              socket.send(message("E", Buffer.from(`SERROR\0C${fault.code}\0MInjected database error\0\0`)));
              fault = undefined;
              if (kind === "Q") socket.send(ready);
              drainingFailure = kind === "P";
              continue;
            }
          }
          if (drainingFailure) {
            if (kind === "S") {
              socket.send(ready);
              drainingFailure = false;
            }
            continue;
          }
          const result = await pg.execProtocolRaw(packet);
          if (result.length && socket.readyState === 1) socket.send(result);
        }
      }).catch((error: unknown) => {
        errors.push(error);
        socket.terminate();
      });
    });
  });

  return {
    statements,
    errors,
    rejectNext(match: RegExp, code: string) {
      fault = { match, code };
    },
    holdNext(match: RegExp) {
      const arrived = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      hold = { match, arrived: arrived.resolve, released: released.promise };
      return { arrived: arrived.promise, release: released.resolve };
    },
    disconnect() {
      for (const socket of sockets) socket.terminate();
    },
    async close() {
      this.disconnect();
      await new Promise<void>((resolve) => server.close(resolve));
      await pending;
      Object.assign(neonConfig, { wsProxy, useSecureWebSocket, pipelineConnect });
    },
  };
}
