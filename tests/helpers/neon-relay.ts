import { once, type EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";

type Socket = EventEmitter & { readyState: number; send(data: Uint8Array): void; terminate(): void };
type Server = EventEmitter & {
  address(): { port: number };
  close(callback: () => void): void;
};

const ws = createRequire(import.meta.url)("next/dist/compiled/ws");
const { Server: WebSocketServer } = ws as {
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
  const { wsProxy, useSecureWebSocket, pipelineConnect, webSocketConstructor } = neonConfig;
  neonConfig.wsProxy = () => `127.0.0.1:${server.address().port}`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.pipelineConnect = false;
  // Neon may flush Terminate after close. Use the same ws implementation at both ends.
  neonConfig.webSocketConstructor = ws;

  const sockets = new Set<Socket>();
  const statements: string[] = [];
  const errors: unknown[] = [];
  let fault: { match: RegExp; code: string } | undefined;
  let hold: { match: RegExp; arrived: () => void; released: Promise<void> } | undefined;
  const work = new Set<Promise<void>>();
  let available = Promise.resolve();
  server.on("connection", (socket: Socket) => {
    let startup = true;
    let drainingFailure = false;
    let pending = Promise.resolve();
    let release: (() => void) | undefined;
    let idle = true;
    function releaseIfIdle() {
      if (idle) {
        release?.();
        release = undefined;
      }
    }
    function injectedReady() {
      socket.send(ready);
      releaseIfIdle();
    }
    sockets.add(socket);
    async function rollback() {
      if (!release) return;
      try {
        await pg.execProtocolRaw(message("Q", Buffer.from("ROLLBACK\0")));
      } finally {
        release();
        release = undefined;
      }
    }
    socket.once("close", () => {
      sockets.delete(socket);
      const cleanup = pending.then(rollback).catch((error: unknown) => { errors.push(error); });
      work.add(cleanup);
      void cleanup.finally(() => work.delete(cleanup));
    });
    socket.on("message", (data: Buffer) => {
      pending = pending.then(async () => {
        if (socket.readyState !== 1) return;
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
          if (kind === "X") return rollback();
          if (kind === "p") continue;
          if (!release) {
            const previous = available;
            const turn = Promise.withResolvers<void>();
            available = turn.promise;
            await previous;
            if (socket.readyState !== 1) {
              turn.resolve();
              return;
            }
            release = turn.resolve;
          }
          if (kind === "P" || kind === "Q") {
            const start = kind === "P" ? packet.indexOf(0, 5) + 1 : 5;
            const statement = packet.toString("utf8", start, packet.indexOf(0, start));
            statements.push(statement);
            if (hold?.match.test(statement)) {
              const stalled = hold;
              hold = undefined;
              stalled.arrived();
              await Promise.race([stalled.released, once(socket, "close")]);
              if (socket.readyState !== 1) return;
            }
            if (fault?.match.test(statement)) {
              socket.send(message("E", Buffer.from(`SERROR\0C${fault.code}\0MInjected database error\0\0`)));
              fault = undefined;
              if (kind === "Q") injectedReady();
              drainingFailure = kind === "P";
              continue;
            }
          }
          if (drainingFailure) {
            if (kind === "S") {
              injectedReady();
              drainingFailure = false;
            }
            continue;
          }
          const result = await pg.execProtocolRaw(packet);
          // Walk backend frames so a Z inside a row cannot release the session.
          const frames = Buffer.from(result.buffer, result.byteOffset, result.length);
          for (let offset = 0; offset < frames.length; offset += 1 + frames.readInt32BE(offset + 1)) {
            if (frames[offset] === ready[0] && offset + ready.length === frames.length) {
              idle = frames[offset + 5] === ready[5];
              releaseIfIdle();
            }
          }
          if (result.length && socket.readyState === 1) socket.send(result);
          if (socket.readyState !== 1) return;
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
      await Promise.all(work);
      Object.assign(neonConfig, { wsProxy, useSecureWebSocket, pipelineConnect, webSocketConstructor });
    },
  };
}
