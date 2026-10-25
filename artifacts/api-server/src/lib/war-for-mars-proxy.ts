import http from "node:http";
import https from "node:https";
import type { RequestHandler } from "express";
import type { IncomingHttpHeaders } from "node:http";
import { logger } from "./logger";
import { warForMarsContentSecurityPolicy } from "./war-for-mars-csp";

const DEFAULT_FRONTEND_ORIGIN =
  "https://workspacewar-for-mars-production.up.railway.app";
const DEFAULT_API_ORIGIN =
  "https://workspaceapi-server-production-cbfc.up.railway.app";
const WFM_API_PREFIXES = [
  "/api/__clerk",
  "/api/game",
  "/api/strikes",
  "/api/market",
  "/api/world",
];
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

type WarForMarsProxyOptions = {
  frontendOrigin?: string;
  apiOrigin?: string;
  timeoutMs?: number;
  production?: boolean;
  allowedOrigins?: string[];
};

function normalizeOrigin(value: string, label: string): string {
  const url = new URL(value);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || !url.hostname
    || url.username
    || url.password
    || url.pathname !== "/"
    || url.search
    || url.hash
  ) {
    throw new Error(`${label} must be an HTTP(S) origin without a path.`);
  }
  return url.origin;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function hasPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isWarForMarsAboutPath(pathname: string): boolean {
  return pathname === "/kids/wfm/about" || pathname.startsWith("/kids/wfm/about/");
}

function requestTarget(
  pathname: string,
  frontendOrigin: string,
  apiOrigin: string,
): string | undefined {
  if (
    hasPathPrefix(pathname, "/kids/wfm")
    && !isWarForMarsAboutPath(pathname)
  ) {
    return frontendOrigin;
  }
  if (WFM_API_PREFIXES.some((prefix) => hasPathPrefix(pathname, prefix))) {
    return apiOrigin;
  }
  return undefined;
}

function rewriteSetCookie(value: string): string {
  return value.replace(/;\s*domain=[^;]+/gi, "");
}

function normalizeOrigins(values: string[]): string[] {
  return values.flatMap((value) => {
    try {
      return [new URL(value).origin];
    } catch {
      return [];
    }
  });
}

function configuredOrigins(value: string | undefined): string[] {
  return normalizeOrigins(
    (value ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

function inferRequestOrigin(
  headers: IncomingHttpHeaders,
  secure: boolean,
): string | undefined {
  const hostHeader =
    headerValue(headers["x-forwarded-host"])
    ?? headerValue(headers.host);
  const protocolHeader =
    headerValue(headers["x-forwarded-proto"])
    ?? (secure ? "https" : "http");
  const host = hostHeader?.split(",")[0]?.trim();
  const protocol = protocolHeader.split(",")[0]?.trim().replace(/:$/, "").toLowerCase();
  if (!host || (protocol !== "http" && protocol !== "https")) return undefined;

  try {
    const url = new URL(`${protocol}://${host}`);
    if (
      !url.hostname
      || url.username
      || url.password
      || url.pathname !== "/"
      || url.search
      || url.hash
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function rewriteApiLocation(value: string, apiOrigin: string): string {
  let target: URL;
  try {
    target = new URL(value, apiOrigin);
  } catch {
    return value;
  }

  if (
    target.origin !== apiOrigin
    || !WFM_API_PREFIXES.some((prefix) => hasPathPrefix(target.pathname, prefix))
  ) {
    return value;
  }

  return `${target.pathname}${target.search}${target.hash}`;
}

/**
 * Reverse-proxy the WFM static app and its isolated API routes. The public
 * upstream URLs are fixed service origins (not user input); environment
 * overrides support Railway service-domain changes and local test fixtures.
 */
export function createWarForMarsProxy(
  options: WarForMarsProxyOptions = {},
): RequestHandler {
  const frontendOrigin = normalizeOrigin(
    options.frontendOrigin
      ?? process.env.WAR_FOR_MARS_FRONTEND_ORIGIN
      ?? DEFAULT_FRONTEND_ORIGIN,
    "War for Mars frontend origin",
  );
  const apiOrigin = normalizeOrigin(
    options.apiOrigin
      ?? process.env.WAR_FOR_MARS_API_ORIGIN
      ?? DEFAULT_API_ORIGIN,
    "War for Mars API origin",
  );
  const timeoutMs = options.timeoutMs ?? 30_000;
  const production = options.production ?? process.env.NODE_ENV === "production";
  const allowedOrigins = new Set(
    normalizeOrigins(
      options.allowedOrigins ?? configuredOrigins(process.env.ALLOWED_ORIGIN),
    ),
  );

  return (req, res, next) => {
    let incoming: URL;
    try {
      incoming = new URL(req.originalUrl || req.url || "/", "http://niakofa.invalid");
    } catch {
      return next();
    }

    if (incoming.pathname === "/kids/wfm") {
      res.statusCode = 308;
      res.setHeader("Location", `/kids/wfm/${incoming.search}`);
      res.end();
      return;
    }

    const origin = requestTarget(incoming.pathname, frontendOrigin, apiOrigin);
    if (!origin) return next();

    const target = new URL(`${incoming.pathname}${incoming.search}`, origin);
    const headers: IncomingHttpHeaders = { ...req.headers };
    delete headers.host;
    delete headers.origin;
    delete headers.referer;
    delete headers.connection;
    delete headers["proxy-connection"];
    delete headers.upgrade;
    delete headers["transfer-encoding"];

    const forwardedHost =
      headerValue(req.headers["x-forwarded-host"])
      ?? headerValue(req.headers.host);
    const forwardedProto =
      headerValue(req.headers["x-forwarded-proto"])
      ?? (req.secure ? "https" : "http");
    headers.host = target.host;
    if (forwardedHost) headers["x-forwarded-host"] = forwardedHost;
    headers["x-forwarded-proto"] = forwardedProto;

    if (WFM_API_PREFIXES.some((prefix) => hasPathPrefix(incoming.pathname, prefix))) {
      const incomingOrigin = headerValue(req.headers.origin);
      const inferredOrigin = incomingOrigin
        ? undefined
        : inferRequestOrigin(req.headers, req.secure);
      if (
        incomingOrigin
        || (
          inferredOrigin
          && (!production || allowedOrigins.has(inferredOrigin))
        )
      ) {
        headers.origin = incomingOrigin ?? inferredOrigin;
      }
    }

    if (req.ip) headers["x-forwarded-for"] = req.ip;

    const transport = target.protocol === "https:" ? https : http;
    const upstreamRequest = transport.request(target, {
      method: req.method,
      headers,
    });

    const timeout = setTimeout(() => {
      upstreamRequest.destroy(new Error("War for Mars upstream timed out."));
    }, timeoutMs);
    timeout.unref();

    upstreamRequest.once("response", (upstreamResponse) => {
      clearTimeout(timeout);
      const baselineCsp = res.getHeader("content-security-policy");
      const gameDocument =
        hasPathPrefix(incoming.pathname, "/kids/wfm")
        && !isWarForMarsAboutPath(incoming.pathname)
        && /^text\/html(?:;|$)/i.test(upstreamResponse.headers["content-type"] ?? "");
      const connectionTokens = (upstreamResponse.headers.connection ?? "")
        .split(",")
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean);

      for (const [rawName, rawValue] of Object.entries(upstreamResponse.headers)) {
        if (rawValue === undefined) continue;
        const name = rawName.toLowerCase();
        if (
          HOP_BY_HOP_HEADERS.has(name)
          || connectionTokens.includes(name)
          || name === "server"
          || name === "x-powered-by"
        ) {
          continue;
        }

        // WFM must not overwrite Niakofa's document security baseline.
        if (gameDocument && name === "content-security-policy" && typeof baselineCsp === "string") {
          continue;
        }

        if (
          name === "location"
          && typeof rawValue === "string"
          && WFM_API_PREFIXES.some((prefix) => hasPathPrefix(incoming.pathname, prefix))
        ) {
          res.setHeader(name, rewriteApiLocation(rawValue, apiOrigin));
          continue;
        }

        if (name === "set-cookie") {
          const cookies = Array.isArray(rawValue) ? rawValue : [String(rawValue)];
          res.setHeader(name, cookies.map(rewriteSetCookie));
          continue;
        }

        res.setHeader(name, rawValue);
      }

      if (gameDocument && typeof baselineCsp === "string") {
        res.setHeader("content-security-policy", warForMarsContentSecurityPolicy(baselineCsp));
      }

      res.statusCode = upstreamResponse.statusCode ?? 502;
      upstreamResponse.once("error", (error) => {
        logger.warn(
          { err: error, upstream: target.host, path: incoming.pathname },
          "War for Mars upstream response failed",
        );
        res.destroy(error);
      });
      upstreamResponse.pipe(res);
    });

    upstreamRequest.once("error", (error) => {
      clearTimeout(timeout);
      logger.warn(
        { err: error, upstream: target.host, path: incoming.pathname },
        "War for Mars upstream request failed",
      );
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.status(502).json({ error: "War for Mars service is temporarily unavailable." });
    });

    req.once("aborted", () => upstreamRequest.destroy());
    res.once("close", () => {
      if (!res.writableEnded) upstreamRequest.destroy();
    });
    req.pipe(upstreamRequest);
  };
}
