import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.join(__dirname, "../../pages/helper-dashboard.tsx"), "utf8");

describe("helper dashboard load failure", () => {
  test("a failed nearby load is not rendered as no open requests", () => {
    assert.match(page, /isError: nearbyError, refetch: refetchNearby/);
    assert.match(page, /nearbyLoadFailed = nearbyError && openNearby\.length === 0/);
    assert.match(page, /Couldn't load nearby requests/);
    assert.match(page, /doesn't mean there are none/);
    // The "online and ready / no requests" banner must not show on failure.
    assert.match(page, /helperModeActive && !nearbyLoadFailed && !activeLoadFailed/);
  });
  test("a failed refresh keeps the loaded queue with a stale banner", () => {
    assert.match(page, /nearbyStale = nearbyError && openNearby\.length > 0/);
    assert.match(page, /showing the last loaded list/);
  });
  test("failed active-claims and help-history loads are not silently empty", () => {
    assert.match(page, /activeLoadFailed = activeError && myActiveRequests\.length === 0/);
    assert.match(page, /Couldn't load your active claims/);
    // §11.2 (2026-12-31): the earnings-projection card is gone; the
    // transactions load failure is surfaced on the mutual-aid card instead.
    assert.match(page, /transactionsError && \(/);
    assert.match(page, /Couldn't load your help history/);
    assert.match(page, /refetchActive\(\)/);
    assert.match(page, /refetchTransactions\(\)/);
  });
});
