import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const browse = fs.readFileSync(
  path.join(__dirname, "../../pages/requests-browse.tsx"),
  "utf8",
);

describe("requests browse load failure", () => {
  test("a failed first load is not rendered as no open requests", () => {
    // Helpers seeing "No open requests right now" after a failed load
    // would walk away from real, possibly emergency, requests.
    assert.match(browse, /isLoading, isError, refetch/);
    assert.match(browse, /\) : isError && requests\.length === 0 \? \(/);
    assert.match(browse, /this isn&rsquo;t an empty list/);
    assert.match(browse, /role="alert"/);
  });

  test("a failed refresh keeps cached requests with a stale warning", () => {
    assert.match(browse, /isError && requests\.length > 0/);
    assert.match(browse, /showing the last loaded requests/);
  });
});
