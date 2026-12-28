import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const helpersPath = new URL("../routes/helpers.ts", import.meta.url);

// GET /helpers/:id checked helper_status and the discoverability toggle but
// not account lifecycle. helper_status stays "approved" when the account is
// denied, suspended/banned, or pending deletion, so a non-live member's
// name/avatar/bio/online state still resolved to any signed-in caller — the
// same gap the direct profile lookups (/users/:id/public, /users/handle)
// already close via isProfileLookupHidden.
describe("helper profile lifecycle guard", () => {
  it("selects lifecycle fields and applies the profile-lookup guard", async () => {
    const src = await fs.readFile(helpersPath, "utf8");
    expect(src).toMatch(/approval_status: usersTable\.approval_status/);
    expect(src).toMatch(/is_suspended: usersTable\.is_suspended/);
    expect(src).toMatch(/deletion_status: usersTable\.deletion_status/);
    expect(src).toMatch(/isProfileLookupHidden\(\{\s*target: helper,/);
    expect(src).not.toMatch(/isHelperProfileHidden/);
  });
});
