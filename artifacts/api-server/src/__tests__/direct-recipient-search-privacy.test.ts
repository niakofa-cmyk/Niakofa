import { readFileSync } from "node:fs";

const directMessages = readFileSync(
  new URL("../routes/direct-messages.ts", import.meta.url),
  "utf8",
);

describe("direct recipient search privacy", () => {
  it("excludes profiles that turned discoverability off", () => {
    expect(directMessages).toContain(
      ".leftJoin(userSettingsTable, eq(userSettingsTable.user_id, usersTable.id))",
    );
    expect(directMessages).toContain(
      "isNull(userSettingsTable.privacy_profile_visible)",
    );
    expect(directMessages).toContain(
      "eq(userSettingsTable.privacy_profile_visible, true)",
    );
  });

  it("searches by name only, never by email", () => {
    expect(directMessages).toContain("ilike(usersTable.name, pattern)");
    expect(directMessages).not.toContain("ilike(usersTable.email");
  });

  it("excludes disposable test accounts from the directory", () => {
    expect(directMessages).toContain(
      "eq(usersTable.is_disposable_test_account, false)",
    );
  });

  it("lists and messages only active accounts", () => {
    expect(directMessages).toContain(
      'eq(usersTable.deletion_status, "active")',
    );
    expect(directMessages).toContain('user.deletion_status !== "active"');
    expect(directMessages).toContain(
      'recipient.deletion_status !== "active"',
    );
  });
});
