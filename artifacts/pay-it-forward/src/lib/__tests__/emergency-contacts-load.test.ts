import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profile = fs.readFileSync(
  path.join(__dirname, "../../pages/profile.tsx"),
  "utf8",
);
const manager = profile.slice(
  profile.indexOf("function EmergencyContactsManager()"),
  profile.indexOf("function SafetyDialog("),
);

describe("emergency contacts load failure", () => {
  test("a failed load is not treated as an empty contact list", () => {
    // Saving replaces the whole server list, so a failed load rendered as
    // "no contacts" would let one added number wipe the saved SOS list.
    assert.match(manager, /if \(!r\.ok\) throw new Error/);
    assert.match(manager, /setLoadFailed\(true\)/);
    assert.doesNotMatch(manager, /r\.ok \? r\.json\(\) : null/);
  });

  test("saving is blocked and a retry is offered while load failed", () => {
    assert.match(manager, /if \(!currentUser\?\.id \|\| loadFailed\) return;/);
    assert.match(manager, /if \(loadFailed\) \{/);
    assert.match(manager, /setReloadKey\(key => key \+ 1\)/);
    assert.match(manager, /Your saved contacts are/);
  });
});
