import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import express from "express";
import helmet from "helmet";
import { readFileSync } from "node:fs";
import http, { type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { createWarForMarsProxy } from "../lib/war-for-mars-proxy";
import { attachWarForMarsSocketProxy } from "../lib/war-for-mars-socket-proxy";
import { createPathWebSocketServer } from "../lib/path-websocket-server";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener.");
  return address.port;
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe("War for Mars HTTP proxy", () => {
  let frontendServer: Server;
  let apiServer: Server;
  let appServer: Server;
  let frontendPort: number;
  let apiPort: number;
  let appPort: number;

  beforeAll(async () => {
    frontendServer = http.createServer((req, res) => {
      res.setHeader("content-type", req.url?.includes("/assets/") ? "text/plain" : "text/html; charset=utf-8");
      // An upstream service must not be able to weaken the owning app's CSP.
      res.setHeader("content-security-policy", "default-src *; object-src *");
      res.end(`frontend:${req.url}`);
    });
    apiServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/api/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js") {
        res.statusCode = 307;
        res.setHeader(
          "location",
          `http://127.0.0.1:${apiPort}/api/__clerk/npm/@clerk/clerk-js@6.40.1/dist/clerk.browser.js`,
        );
        res.end();
        return;
      }
      if (req.url === "/api/strikes/external-redirect") {
        res.statusCode = 302;
        res.setHeader("location", "https://accounts.example.test/oauth");
        res.end();
        return;
      }
      const result = {
        path: req.url,
        body: Buffer.concat(chunks).toString(),
        origin: req.headers.origin ?? null,
        forwardedHost: req.headers["x-forwarded-host"] ?? null,
      };
      res.setHeader("content-type", "application/json");
      res.setHeader(
        "set-cookie",
        "wfm_session=test; Domain=workspaceapi-server-production-cbfc.up.railway.app; Path=/",
      );
      res.end(JSON.stringify(result));
    });
    frontendPort = await listen(frontendServer);
    apiPort = await listen(apiServer);

    const app = express();
    app.use(helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          connectSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          frameSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }));
    app.use(createWarForMarsProxy({
      frontendOrigin: `http://127.0.0.1:${frontendPort}`,
      apiOrigin: `http://127.0.0.1:${apiPort}`,
      production: true,
      allowedOrigins: ["https://niakofa.com"],
    }));
    app.use((_req, res) => res.status(404).send("local fallback"));
    appServer = http.createServer(app);
    appPort = await listen(appServer);
  });

  afterAll(async () => {
    await close(appServer);
    await close(frontendServer);
    await close(apiServer);
  });

  it("routes game requests before Niakofa auth and its general API limiter", () => {
    const appSource = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
    const proxyIndex = appSource.indexOf('app.use(isFeatureEnabled("KIDS_GAMES") ? createWarForMarsProxy() : deferredKidsGate)');
    const authIndex = appSource.indexOf("app.use(parseAuth)");
    expect(proxyIndex).toBeGreaterThan(-1);
    expect(authIndex).toBeGreaterThan(-1);
    expect(proxyIndex).toBeLessThan(authIndex);
  });

  it("forwards the game path and assets to the frontend without rewriting the mount path", async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/kids/wfm/assets/game.js`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("frontend:/kids/wfm/assets/game.js");
  });

  it("redirects the bare gameplay route to its slash base path and preserves query parameters", async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/kids/wfm?room=orbit-42`, {
      redirect: "manual",
    });
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("/kids/wfm/?room=orbit-42");
  });

  it("leaves the information page on Niakofa's own SPA", async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/kids/wfm/about`);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("local fallback");
  });

  it("allows direct Production Clerk only on WFM documents while preserving the baseline", async () => {
    for (const path of ["/kids/wfm/", "/kids/wfm/sign-in", "/kids/wfm/sign-up"]) {
      const response = await fetch(`http://127.0.0.1:${appPort}${path}`);
      const policy = response.headers.get("content-security-policy") ?? "";
      const directives = new Map(policy.split(";").map((part) => {
        const [name, ...values] = part.trim().split(/\s+/);
        return [name, values];
      }));
      expect(directives.get("script-src")).toContain("https://clerk.niakofa.com");
      expect(directives.get("connect-src")).toContain("https://clerk.niakofa.com");
      expect(directives.get("connect-src")).toContain("https://workspaceapi-server-production-cbfc.up.railway.app");
      expect(directives.get("connect-src")).toContain("https://*.protect.clerk.com:*");
      expect(directives.get("script-src")).toContain("https://challenges.cloudflare.com");
      expect(directives.get("frame-src")).toContain("https://challenges.cloudflare.com");
      expect(directives.get("img-src")).toContain("https://img.clerk.com");
      expect(directives.get("script-src")).toContain("'self'");
      expect(directives.get("default-src")).toEqual(["'self'"]);
      expect(directives.get("object-src")).toEqual(["'none'"]);
      expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
      expect(policy).not.toContain("'unsafe-eval'");
      expect(policy).not.toContain("clerk.accounts.dev");
      expect(policy).not.toMatch(/(?:^|;)script-src[^;]*\shttps:(?:\s|;|$)/);
    }
  });

  it("does not extend the policy on Kids, WFM about, unrelated lookalike paths or APIs", async () => {
    for (const path of [
      "/kids/", "/kids/wfm/about", "/kids/wfm/about/details",
      "/kids/wfm-other", "/login", "/api/__clerk/v1/environment",
    ]) {
      const response = await fetch(`http://127.0.0.1:${appPort}${path}`);
      expect(response.headers.get("content-security-policy")).not.toContain("https://clerk.niakofa.com");
    }
  });

  it("forwards WFM API calls, preserves JSON bodies, and strips upstream cookie domains", async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/api/strikes/start?mode=practice`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://niakofa.com",
      },
      body: JSON.stringify({ shipId: "comet" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      path: "/api/strikes/start?mode=practice",
      body: JSON.stringify({ shipId: "comet" }),
      origin: "https://niakofa.com",
      forwardedHost: `127.0.0.1:${appPort}`,
    });
    expect(response.headers.get("set-cookie")).not.toMatch(/Domain=/i);
  });

  it("infers a same-origin value for Clerk requests without Origin only from an allowed public host", async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/api/__clerk/v1/environment`, {
      headers: {
        "x-forwarded-host": "niakofa.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ origin: "https://niakofa.com" });

    const untrustedResponse = await fetch(
      `http://127.0.0.1:${appPort}/api/__clerk/v1/environment`,
      {
        headers: {
          "x-forwarded-host": "untrusted.example",
          "x-forwarded-proto": "https",
        },
      },
    );
    expect(untrustedResponse.status).toBe(200);
    expect(await untrustedResponse.json()).toMatchObject({ origin: null });
  });

  it("forwards the Clerk proxy route and does not steal similar Niakofa routes", async () => {
    const clerkResponse = await fetch(`http://127.0.0.1:${appPort}/api/__clerk/v1/client`);
    expect(clerkResponse.status).toBe(200);
    expect(await clerkResponse.json()).toMatchObject({ path: "/api/__clerk/v1/client" });

    const unrelatedResponse = await fetch(`http://127.0.0.1:${appPort}/api/marketplace`);
    expect(unrelatedResponse.status).toBe(404);
    expect(await unrelatedResponse.text()).toBe("local fallback");
  });

  it("keeps same-service WFM API redirects on the same-origin proxy path", async () => {
    const clerkResponse = await fetch(
      `http://127.0.0.1:${appPort}/api/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js`,
      { redirect: "manual" },
    );
    expect(clerkResponse.status).toBe(307);
    expect(clerkResponse.headers.get("location")).toBe(
      "/api/__clerk/npm/@clerk/clerk-js@6.40.1/dist/clerk.browser.js",
    );

    const externalResponse = await fetch(
      `http://127.0.0.1:${appPort}/api/strikes/external-redirect`,
      { redirect: "manual" },
    );
    expect(externalResponse.status).toBe(302);
    expect(externalResponse.headers.get("location")).toBe(
      "https://accounts.example.test/oauth",
    );
  });
});

describe("War for Mars WebSocket proxy", () => {
  let upstreamServer: Server;
  let proxyServer: Server;
  let upstreamPort: number;
  let proxyPort: number;
  let upstreamSocketPath = "";
  let upstreamSockets: WebSocketServer;
  let downstreamSockets: WebSocketServer;
  let closeProxy: (() => void) | undefined;

  beforeAll(async () => {
    upstreamServer = http.createServer();
    upstreamSockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
    upstreamServer.on("upgrade", (request, socket, head) => {
      upstreamSocketPath = request.url ?? "";
      upstreamSockets.handleUpgrade(request, socket, head, (client) => {
        upstreamSockets.emit("connection", client, request);
      });
    });
    upstreamSockets.on("connection", (client) => {
      client.on("message", (data) => client.send(`echo:${data.toString()}`));
    });
    upstreamPort = await listen(upstreamServer);

    proxyServer = http.createServer();
    // Install the same hub path router first, as production does.
    downstreamSockets = createPathWebSocketServer(proxyServer, "/ws");
    downstreamSockets.on("connection", (client) => client.send("niakofa-hub"));
    closeProxy = attachWarForMarsSocketProxy(proxyServer, {
      socketUrl: `ws://127.0.0.1:${upstreamPort}/ws`,
      allowedOrigins: ["https://niakofa.com"],
      production: true,
    });
    proxyPort = await listen(proxyServer);
  });

  afterAll(async () => {
    closeProxy?.();
    downstreamSockets.close();
    upstreamSockets.close();
    await close(proxyServer);
    await close(upstreamServer);
  });

  it("relays the scoped gameplay socket and preserves the room query", async () => {
    const client = new WebSocket(
      `ws://127.0.0.1:${proxyPort}/kids/wfm/ws?room=orbit-42`,
      { headers: { origin: "https://niakofa.com" } },
    );
    const message = new Promise<string>((resolve, reject) => {
      client.once("open", () => client.send("launch"));
      client.once("message", (data) => resolve(data.toString()));
      client.once("error", reject);
    });

    expect(await message).toBe("echo:launch");
    expect(upstreamSocketPath).toBe("/ws?room=orbit-42");
    client.close();
  });

  it("rejects browser origins outside Niakofa's production allowlist", async () => {
    const client = new WebSocket(
      `ws://127.0.0.1:${proxyPort}/kids/wfm/ws?room=orbit-43`,
      { headers: { origin: "https://untrusted.example" } },
    );
    const status = await new Promise<number>((resolve, reject) => {
      client.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      client.once("error", reject);
    });
    expect(status).toBe(403);
  });

  it("keeps Niakofa's existing socket route owned by its hub", async () => {
    const client = new WebSocket(`ws://127.0.0.1:${proxyPort}/ws?client=niakofa`);
    const message = await new Promise<string>((resolve, reject) => {
      client.once("message", (data) => resolve(data.toString()));
      client.once("error", reject);
    });
    expect(message).toBe("niakofa-hub");
    client.close();
  });
});
