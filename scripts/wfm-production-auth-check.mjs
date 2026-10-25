import { pathToFileURL } from "node:url";

const MAX_BYTES = 8 * 1024 * 1024;

async function readPublicText(url, fetchImpl) {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "text/html, application/javascript" },
  });
  if (!response.ok) throw new Error("Public WFM resource was unavailable.");
  if (!response.body) throw new Error("Public WFM resource had no body.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("Public WFM resource exceeded the size limit.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Anonymous GETs only. Never accepts credentials, signs in, or writes game data.
 * A production public key is configuration evidence, not authentication proof.
 */
export async function checkWfmProductionAuth({
  origin = "https://niakofa.com",
  fetchImpl = fetch,
} = {}) {
  const base = new URL(origin);
  if (
    base.protocol !== "https:" || base.username || base.password
    || base.pathname !== "/" || base.search || base.hash
  ) throw new Error("Provide an HTTPS origin without credentials, a path, or query.");

  const result = {
    origin: base.origin,
    configuration: "blocked",
    clerkMode: "unknown",
    authenticatedGameplay: "not_checked",
    playNowVerified: false,
    reasons: [],
  };
  try {
    const html = await readPublicText(new URL("/kids/wfm/sign-in", base), fetchImpl);
    const sources = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)]
      .map((match) => new URL(match[1], base));
    if (sources.length > 12) throw new Error("Unexpected WFM script count.");
    const scripts = sources.filter((url) =>
      url.origin === base.origin && url.pathname.startsWith("/kids/wfm/assets/")
      && !url.search && !url.hash
    );
    const texts = [html];
    for (const script of scripts) texts.push(await readPublicText(script, fetchImpl));
    const modes = new Set(
      texts.flatMap((text) =>
        [...text.matchAll(/\bpk_(test|live)_[A-Za-z0-9=]+/g)].map((match) => match[1])
      ),
    );
    if (modes.has("test")) {
      result.clerkMode = modes.has("live") ? "mixed" : "development";
      result.reasons.push("The deployed WFM build contains Development Clerk configuration.");
    } else if (modes.has("live")) {
      result.clerkMode = "production";
      result.configuration = "public_key_only";
      result.reasons.push(
        "A Production public key was found. Confirm the API uses the same intended Clerk instance.",
      );
    } else {
      result.reasons.push("Could not establish Clerk mode from the public WFM build.");
    }
  } catch {
    // Do not print response bodies, keys, URLs from redirects, or provider errors.
    result.reasons.push("Public WFM configuration could not be checked safely.");
  }
  result.reasons.push(
    "An already-approved Production WFM test identity and authenticated gameplay acceptance are still required.",
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await checkWfmProductionAuth({ origin: process.argv[2] });
    console.log(JSON.stringify(report, null, 2));
    // This is a configuration check, never a complete release certification.
    process.exitCode = report.configuration === "public_key_only" ? 0 : 1;
  } catch {
    console.error("WFM check requires an HTTPS origin without credentials, a path, or query.");
    process.exitCode = 1;
  }
}
