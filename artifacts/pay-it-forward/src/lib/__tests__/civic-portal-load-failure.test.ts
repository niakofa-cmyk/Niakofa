import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const portal = fs.readFileSync(
  path.join(__dirname, "../../pages/civic-portal.tsx"),
  "utf8",
);
const apply = fs.readFileSync(
  path.join(__dirname, "../../pages/gov-sponsor-apply.tsx"),
  "utf8",
);

describe("civic portal / gov sponsor load failure", () => {
  test("a failed sponsor check does not tell an approved sponsor to apply again", () => {
    assert.match(portal, /setSponsorLoadFailed\(true\)/);
    assert.match(portal, /sponsorLoadFailed && !sponsor/);
    assert.match(portal, /If you&rsquo;re already\s+approved, this doesn&rsquo;t mean that changed/);
    // Non-OK sponsor responses are failures, not an empty application list.
    assert.doesNotMatch(portal, /r\.ok \? r\.json\(\) as Promise<GovSponsorApp\[\]> : \[\]/);
  });

  test("a failed civic-requests load is not rendered as no needs posted", () => {
    assert.match(portal, /setRequestsLoadFailed\(true\)/);
    assert.match(portal, /requestsLoadFailed && requests\.length === 0/);
    assert.match(portal, /this isn&rsquo;t an empty list/);
    // The true-empty state only shows when the load did not fail.
    assert.match(portal, /!requestsLoadFailed && requests\.length === 0/);
  });

  test("a failed refresh keeps cached civic requests with a stale warning", () => {
    assert.match(portal, /requestsLoadFailed && requests\.length > 0/);
    assert.match(portal, /showing your last loaded civic requests/);
  });

  test("a failed existing-applications check blocks a duplicate gov-sponsor application", () => {
    assert.match(apply, /setAppsLoadFailed\(true\)/);
    assert.match(apply, /appsLoadFailed \? \(/);
    assert.match(apply, /this doesn&rsquo;t\s+mean you have none/);
    assert.doesNotMatch(apply, /r\.ok \? r\.json\(\) as Promise<GovSponsorApp\[\]> : \[\]/);
    // The form also waits for the check, so it cannot be submitted blind.
    assert.match(apply, /loadingApps \? \(/);
    assert.match(apply, /Checking your existing applications/);
  });
});
