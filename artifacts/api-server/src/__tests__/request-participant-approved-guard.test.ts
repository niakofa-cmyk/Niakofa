import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const requestsPath = new URL("../routes/requests.ts", import.meta.url);

// Creating, claiming, and every lifecycle transition already required an
// approved account, and direct messages require one too — but the
// request-scoped participant powers mounted requireAuth only. A participant
// whose account was denied after joining kept editing the request (with a
// live broadcast), rating the counterparty (trust/goodwill score writes),
// listing joined helpers, and reading/sending request chat and attachments.
// Exit and safety stay open: cancel, safety ping/SOS, dispute filing, and
// pledge repayment/hardship must remain reachable for a denied participant.
describe("request participant approved-account guard", () => {
  it("requires an approved account for participant powers and chat", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    const guarded = [
      /router\.patch\("\/requests\/:id", requireAuth, requireApproved,/,
      /router\.post\("\/requests\/:id\/rate", requireAuth, requireApproved,/,
      /router\.get\("\/requests\/:id\/helpers", requireAuth, requireApproved,/,
      /router\.get\("\/requests\/:id\/messages", requireAuth, requireApproved,/,
      /router\.post\("\/requests\/:id\/messages\/attachments", requireAuth, requireApproved,/,
      /router\.get\("\/requests\/:id\/messages\/attachments\/:attachmentId", requireAuth, requireApproved,/,
      /router\.post\("\/requests\/:id\/messages", requireAuth, requireApproved,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }
  });

  it("keeps exit, safety, and repayment routes open", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    const open = [
      /router\.post\("\/requests\/:id\/cancel", requireAuth, async/,
      /router\.post\("\/requests\/:id\/safety-ping", requireAuth, async/,
      /router\.post\("\/requests\/:id\/safety-sos", requireAuth, async/,
      /router\.post\("\/requests\/:id\/pledge-repay", requireAuth, async/,
      /router\.post\("\/requests\/:id\/hardship", requireAuth, requestCreationLimiter,/,
      /router\.post\("\/requests\/:id\/repayment-plan", requireAuth, requestCreationLimiter,/,
    ];
    for (const pattern of open) {
      expect(src).toMatch(pattern);
    }
  });
});
