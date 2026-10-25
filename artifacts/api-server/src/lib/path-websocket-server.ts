import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";

/**
 * Own only this upgrade path. WebSocketServer({ server, path }) rejects other
 * paths before sibling upgrade handlers can route them.
 */
export function createPathWebSocketServer(server: Server, path: string): WebSocketServer {
  const sockets = new WebSocketServer({ noServer: true });
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((request.url ?? "").split("?")[0] !== path) return;
    sockets.handleUpgrade(request, socket, head, (client) => {
      sockets.emit("connection", client, request);
    });
  };
  server.on("upgrade", upgrade);
  sockets.once("close", () => server.off("upgrade", upgrade));
  return sockets;
}
