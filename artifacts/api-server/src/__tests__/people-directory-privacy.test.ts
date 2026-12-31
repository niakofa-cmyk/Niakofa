import { readFileSync } from "node:fs";

const messagesSocial = readFileSync(
  new URL("../routes/messages-social.ts", import.meta.url),
  "utf8",
);

describe("people directory privacy", () => {
  it("excludes profiles that turned discoverability off", () => {
    expect(messagesSocial).toContain(
      ".leftJoin(userSettingsTable, eq(userSettingsTable.user_id, usersTable.id))",
    );
    expect(messagesSocial).toContain(
      "isNull(userSettingsTable.privacy_profile_visible)",
    );
    expect(messagesSocial).toContain(
      "eq(userSettingsTable.privacy_profile_visible, true)",
    );
  });

  it("searches by name only, never by email", () => {
    expect(messagesSocial).toContain("ilike(usersTable.name, pattern)");
    expect(messagesSocial).not.toContain("ilike(usersTable.email");
  });

  it("hides blocked-pair accounts and their live presence", () => {
    expect(messagesSocial).toContain(
      'import { blockedAuthorExclusion } from "../lib/user-blocks";',
    );
    expect(messagesSocial).toContain(
      "blockedAuthorExclusion(userId, usersTable.id)",
    );
  });

  it("excludes disposable test accounts from the directory", () => {
    expect(messagesSocial).toContain(
      "eq(usersTable.is_disposable_test_account, false)",
    );
  });

  it("lists only active accounts", () => {
    expect(messagesSocial).toContain(
      'eq(usersTable.deletion_status, "active")',
    );
  });
});
