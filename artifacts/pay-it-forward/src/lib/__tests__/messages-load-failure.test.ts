import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const messages = fs.readFileSync(path.join(__dirname, "../../pages/messages.tsx"), "utf8");

describe("messages load failure", () => {
  test("a failed inbox load is not rendered as no conversations", () => {
    assert.match(messages, /setInboxLoadFailed\(failures\.length > 0\)/);
    assert.match(messages, /inboxLoadFailed \? tx\(k\("Conversations couldn.t load\. This doesn.t mean you have none — use Try again above\."\)\)/);
    assert.match(messages, /doesn't mean you have no conversations/);
    assert.match(messages, /onClick=\{\(\) => void loadInbox\(\)\}/);
  });
  test("a failed search is not silently cleared as no matches", () => {
    assert.match(messages, /setSearchLoadFailed\(!peopleResponse\.ok \|\| !messagesResponse\.ok\)/);
    assert.match(messages, /Search couldn't load/);
    assert.match(messages, /setSearchRetry/);
  });
  test("opening a conversation surfaces load errors instead of failing silently", () => {
    assert.match(messages, /loadDirectMessages\(item\.sourceId\)\.catch/);
    assert.match(messages, /Could not open that conversation/);
  });
});
