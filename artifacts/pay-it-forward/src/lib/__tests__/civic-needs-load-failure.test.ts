import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(
  path.join(__dirname, "../../pages/civic-needs.tsx"),
  "utf8",
);

describe("civic needs load failure", () => {
  test("a failed open-needs load is not rendered as no open needs", () => {
    assert.match(page, /setOpenLoadFailed\(true\)/);
    assert.match(page, /openLoadFailed && openNeeds\.length === 0/);
    assert.match(page, /this isn&rsquo;t an empty list/);
    // The true-empty state only shows when the load did not fail.
    assert.match(page, /!openLoadFailed && openNeeds\.length === 0/);
  });

  test("a failed refresh keeps cached needs with a stale warning", () => {
    assert.match(page, /openLoadFailed && openNeeds\.length > 0/);
    assert.match(page, /showing the last loaded open needs/);
    assert.match(page, /showing your last loaded posted needs/);
  });

  test("claimed and posted needs failures are surfaced, not hidden", () => {
    assert.match(page, /setClaimedLoadFailed\(true\)/);
    assert.match(page, /needs you've taken on may not be showing/);
    assert.match(page, /mineLoadFailed && myPosted\.length === 0/);
    assert.match(page, /Your needs haven&rsquo;t vanished/);
  });

  test("a failed sponsor check does not tell an approved sponsor to apply", () => {
    assert.match(page, /sponsorLoadFailed && !sponsor/);
    assert.match(page, /if you&rsquo;re already approved, this doesn&rsquo;t mean that changed/);
    // Non-OK sponsor responses are failures, not an empty application list.
    assert.doesNotMatch(page, /r\.ok \? r\.json\(\) as Promise<GovSponsorApp\[\]> : \[\]/);
  });

  test("a failed invoice load is not rendered as no invoices", () => {
    assert.match(page, /invoicesLoadFailed && invoices\.length === 0/);
    assert.match(page, /this doesn&rsquo;t mean there are none/);
  });
});
