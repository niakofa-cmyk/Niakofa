import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const recurring = fs.readFileSync(
  path.join(__dirname, "../../pages/recurring.tsx"),
  "utf8",
);

describe("recurring load failure", () => {
  test("a failed first load is not rendered as no recurring requests", () => {
    // The empty state invites creating a schedule; showing it after a
    // failed load could duplicate a schedule that already exists.
    assert.match(recurring, /const \[loadFailed, setLoadFailed\] = useState\(false\)/);
    assert.match(recurring, /if \(!Array\.isArray\(data\)\) throw new Error/);
    assert.match(recurring, /setLoadFailed\(true\)/);
    assert.match(recurring, /\) : loadFailed \? \(/);
    assert.match(recurring, /Your saved schedules are unchanged/);
    assert.match(recurring, /onClick=\{\(\) => void load\(\)\}/);
  });

  test("matched-helpers non-OK responses are failures, not empty matches", () => {
    assert.match(recurring, /if \(!r\.ok\) throw new Error\("Failed to load matched helpers"\)/);
  });
});
