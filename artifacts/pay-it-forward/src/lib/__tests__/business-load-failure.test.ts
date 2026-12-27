import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(
  path.join(__dirname, "../../pages/business-apply.tsx"),
  "utf8",
);

describe("business page load failure", () => {
  test("a failed /businesses/mine load is not rendered as the application form", () => {
    // Falling through to the form after a failed load lets an existing
    // owner submit a duplicate business application.
    assert.match(page, /const \[businessLoadFailed, setBusinessLoadFailed\] = useState\(false\)/);
    assert.match(page, /if \(!r\.ok\) throw new Error\("Failed to load your business"\)/);
    assert.match(page, /if \(!Array\.isArray\(data\)\) throw new Error\("Failed to load your business"\)/);
    assert.match(page, /\) : businessLoadFailed \? \(/);
    assert.match(page, /your application is unchanged/);
    assert.match(page, /onRetry=\{loadBusiness\}/);
  });

  test("a failed members load is not rendered as no members yet", () => {
    assert.match(page, /if \(!r\.ok\) throw new Error\("Failed to load members"\)/);
    assert.match(page, /\) : loadFailed \? \(/);
    assert.match(page, /Your team is unchanged/);
  });

  test("request dashboards surface query errors instead of empty states", () => {
    assert.match(page, /const \{ data: requests, isLoading, isError, refetch \} = useGetBusinessRequests/);
    assert.match(page, /const \{ data: pending, isLoading, isError, refetch \} = useGetBusinessPendingRequests/);
    assert.equal(page.match(/\) : isError \? \(/g)?.length, 2);
  });
});
