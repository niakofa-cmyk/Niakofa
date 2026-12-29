import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("profile admin entry", () => {
  test("Admin card renders only for admins, not every signed-in user", () => {
    const profile = source("../../pages/profile.tsx");
    // The 2026-12-29 in-app test found the ADMIN section visible to a
    // regular user (route denied on tap). The entry must be gated on the
    // RBAC flag; server-side admin standing remains the real enforcement.
    assert.match(
      profile,
      /\{currentUser\.is_admin === true && \(\s*<div className="bg-card border border-border rounded-2xl overflow-hidden">\s*<div className="p-4 border-b border-border">\s*<div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">\s*<Shield className="w-4 h-4 text-destructive" \/> Admin/,
    );
    // Exactly one /admin navigation in profile, inside that gated card.
    assert.strictEqual(profile.match(/setLocation\("\/admin"\)/g)?.length, 1);
    assert.ok(
      profile.indexOf("currentUser.is_admin === true") <
        profile.indexOf('setLocation("/admin")'),
    );
  });
});
