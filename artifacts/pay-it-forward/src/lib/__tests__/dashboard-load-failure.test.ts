import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboard = fs.readFileSync(path.join(__dirname, "../../pages/dashboard.tsx"), "utf8");

describe("dashboard load failure", () => {
  test("a failed activity load is not rendered as no requests", () => {
    assert.match(dashboard, /setActivityLoadFailed\(asRequester === null \|\| asHelper === null\)/);
    assert.match(dashboard, /activityLoadFailed && myRequests\.length === 0/);
    assert.match(dashboard, /doesn't mean you have no requests/);
    assert.match(dashboard, /!activityLoadFailed && myRequests\.length === 0/);
    assert.doesNotMatch(dashboard, /\.then\(r => \(r\.ok \? r\.json\(\) : \[\]\)\)\.catch\(\(\) => \[\]\)/);
  });
  test("a partial activity failure keeps loaded rows with a retry", () => {
    assert.match(dashboard, /activityLoadFailed && myRequests\.length > 0/);
    assert.match(dashboard, /setReloadTick\(t => t \+ 1\)/);
  });
  test("a failed pool load is not silently hidden, but no-pool 404 stays empty", () => {
    assert.match(dashboard, /r\.status === 404 \? null : undefined/);
    assert.match(dashboard, /setPoolLoadFailed\(poolStats === undefined\)/);
    assert.match(dashboard, /poolLoadFailed && !pool/);
    assert.match(dashboard, /your balance hasn't changed/);
  });
});
