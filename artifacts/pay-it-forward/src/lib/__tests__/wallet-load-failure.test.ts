import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wallet = fs.readFileSync(path.join(__dirname, "../../pages/wallet.tsx"), "utf8");

describe("wallet load failure", () => {
  test("a failed transaction load is not rendered as no transactions", () => {
    assert.match(wallet, /setTxLoadFailed\(true\)/);
    assert.match(wallet, /txLoadFailed && transactions\.length === 0/);
    assert.match(wallet, /doesn't mean you have no transactions/);
    assert.match(wallet, /!txLoadFailed && transactions\.length === 0/);
    assert.doesNotMatch(wallet, /if \(!res\.ok\) return;/);
  });
  test("a failed refresh keeps cached history with a stale warning", () => {
    assert.match(wallet, /txLoadFailed && transactions\.length > 0/);
    assert.match(wallet, /showing your last loaded history/);
  });
  test("failed pledge/scheduled loads do not read as nothing owed or scheduled", () => {
    assert.match(wallet, /isError: pledgesLoadFailed/);
    assert.match(wallet, /isError: scheduledLoadFailed/);
    assert.match(wallet, /doesn't mean you owe nothing/);
    assert.match(wallet, /Nothing was paid, cancelled, or forgiven/);
  });
});
