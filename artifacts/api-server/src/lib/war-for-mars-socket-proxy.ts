import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { logger } from "./logger";

const GAME_SOCKET_PATH = "/kids/wfm/ws";
const MAX_PAYLOAD_BYTES = 8 * 1024;
const SOCKET_URL = process.env.WAR_FOR_MARS_SOCKET_URL;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean)
  .flatMap((origin) => {
    try {
      return [new URL(origin).origin];
    } catch {
      return [];
    }
  });

type SocketProxyOptions = {
  socketUrl?: string;
  allowedOrigins?: string[];
  production?: boolean;
  handshakeTimeoutMs?: number;
};

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.destroyed) return;
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

/** Refuses game sockets while Kids games are deferred. */
export function rejectDeferredGameSockets(server: HttpServer): () => void {
  const onUpgrade = (request: IncomingMessage, socket: Duplex) => {
    if ((request.url ?? "").split("?")[0]?.toLowerCase() === GAME_SOCKET_PATH) {
      rejectUpgrade(socket, 403, "Forbidden");
    }
  };
  server.on("upgrade", onUpgrade);
  return () => { server.off("upgrade", onUpgrade); };
}

function safeClose(socket: WebSocket, code: number, reason: Buffer): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  const validCode =
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code))
    || (code >= 3000 && code < 5000);
  if (!validCode) {
    socket.terminate();
    return;
  }
  socket.close(code, reason.subarray(0, 123));
}

function allowedOrigin(
  origin: string | undefined,
  allowlist: string[],
  production: boolean,
): boolean {
  if (!production) return true;
  if (!origin) return false;
  try {
    return allowlist.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

function parseSocketTarget(value: string): URL {
  const target = new URL(value);
  if (
    (target.protocol !== "wss:" && target.protocol !== "ws:")
    || !target.hostname
    || target.username
    || target.password
    || target.pathname !== "/ws"
    || target.search
    || target.hash
  ) {
    throw new Error("War for Mars socket URL must be a ws(s) URL ending in /ws.");
  }
  return target;
}

/**
 * Relay only the game's scoped WebSocket route to its dedicated room server.
 * The public Niakofa API socket at /ws remains owned by ws-hub.
 */
export function attachWarForMarsSocketProxy(
  server: HttpServer,
  options: SocketProxyOptions = {},
): () => void {
  const socketUrl = options.socketUrl ?? SOCKET_URL;
  const production = options.production ?? process.env.NODE_ENV === "production";
  const allowlist = options.allowedOrigins ?? ALLOWED_ORIGINS;
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000;
  const downstreamServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });
  const upstreamSockets = new Set<WebSocket>();

  server.on("upgrade", (request, socket, head) => {
    let incoming: URL;
    try {
      incoming = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (incoming.pathname !== GAME_SOCKET_PATH) return;

    const originHeader = request.headers.origin;
    const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (!allowedOrigin(origin, allowlist, production)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (!socketUrl) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    let target: URL;
    try {
      target = parseSocketTarget(socketUrl);
      target.search = incoming.search;
    } catch (error) {
      logger.error({ err: error }, "War for Mars socket proxy configuration is invalid");
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    const upstream = new WebSocket(target, {
      handshakeTimeout: handshakeTimeoutMs,
      maxPayload: MAX_PAYLOAD_BYTES,
      perMessageDeflate: false,
      ...(origin ? { headers: { origin } } : {}),
    });
    upstreamSockets.add(upstream);

    let downstream: WebSocket | null = null;
    let upgraded = false;
    let closed = false;
    const queuedMessages: Array<{ data: RawData; isBinary: boolean }> = [];
    const handshakeTimer = setTimeout(() => {
      if (upgraded || closed) return;
      closed = true;
      upstream.terminate();
      rejectUpgrade(socket, 502, "Bad Gateway");
    }, handshakeTimeoutMs + 500);
    handshakeTimer.unref();

    upstream.on("message", (data, isBinary) => {
      if (!downstream) {
        queuedMessages.push({ data, isBinary });
        return;
      }
      if (downstream.readyState === WebSocket.OPEN) {
        downstream.send(data, { binary: isBinary });
      }
    });

    upstream.once("open", () => {
      clearTimeout(handshakeTimer);
      if (socket.destroyed || closed) {
        upstream.terminate();
        return;
      }

      try {
        downstreamServer.handleUpgrade(
          request as IncomingMessage,
          socket,
          head,
          (client) => {
            upgraded = true;
            downstream = client;
            for (const message of queuedMessages.splice(0)) {
              if (client.readyState === WebSocket.OPEN) {
                client.send(message.data, { binary: message.isBinary });
              }
            }

            client.on("message", (data, isBinary) => {
              if (upstream.readyState === WebSocket.OPEN) {
                upstream.send(data, { binary: isBinary });
              }
            });
            client.once("close", (code, reason) => {
              if (upstream.readyState === WebSocket.OPEN) {
                safeClose(upstream, code, reason);
              } else {
                upstream.terminate();
              }
            });
            client.on("error", () => upstream.terminate());
          },
        );
      } catch (error) {
        logger.warn({ err: error }, "War for Mars downstream WebSocket upgrade failed");
        upstream.terminate();
        rejectUpgrade(socket, 502, "Bad Gateway");
      }
    });

    upstream.once("close", (code, reason) => {
      upstreamSockets.delete(upstream);
      clearTimeout(handshakeTimer);
      if (downstream) safeClose(downstream, code, reason);
      else if (!upgraded && !closed) {
        closed = true;
        rejectUpgrade(socket, 502, "Bad Gateway");
      }
    });

    upstream.once("error", (error) => {
      upstreamSockets.delete(upstream);
      clearTimeout(handshakeTimer);
      logger.warn({ err: error }, "War for Mars upstream WebSocket failed");
      if (downstream?.readyState === WebSocket.OPEN) {
        downstream.close(1011, "Game socket temporarily unavailable");
      } else if (!upgraded && !closed) {
        closed = true;
        rejectUpgrade(socket, 502, "Bad Gateway");
      }
    });

    socket.once("close", () => {
      clearTimeout(handshakeTimer);
      if (!upgraded) upstream.terminate();
    });
  });

  return () => {
    for (const client of downstreamServer.clients) {
      client.close(1001, "Server shutting down");
      client.terminate();
    }
    for (const upstream of upstreamSockets) upstream.terminate();
    downstreamServer.close();
  };
}
