import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";
import type {
  deliverToSubs as DeliverToSubs,
  PushPayload,
  sendPushToAllHelpers as SendPushToAllHelpers,
  sendPushToUser as SendPushToUser,
  withinServiceRadius as WithinServiceRadius,
  nearbyRequestAlert as NearbyRequestAlert,
  pushTypeRequiresApprovedRecipient as PushTypeRequiresApprovedRecipient,
} from "../routes/push.js";

process.env.VAPID_PUBLIC_KEY = "test-public-key";
process.env.VAPID_PRIVATE_KEY = "test-private-key";

const deleteWhere = jest.fn().mockResolvedValue(undefined);
const pushSubscriptionsTable = { endpoint: "endpoint", user_id: "user_id", subscription: "subscription" };
const requestsTable = { id: "id", requester_id: "requester_id" };
const directMessageBlocksTable = { blocker_id: "blocker_id", blocked_id: "blocked_id" };
const usersTable = {
  id: "id", helper_mode_active: "helper_mode_active", approval_status: "approval_status",
  is_suspended: "is_suspended", trust_score: "trust_score", deletion_status: "deletion_status",
};
const approvedHelperRow = (id: number) => ({
  id, helper_mode_active: true, approval_status: "approved",
  is_suspended: false, trust_score: 5, deletion_status: "active",
});
const selectFrom = jest.fn();
const mockDb = {
  select: jest.fn(() => ({ from: selectFrom })),
  delete: jest.fn().mockReturnValue({ where: deleteWhere }),
};
const mockEq = jest.fn((column: unknown, value: unknown) => ({ column, value }));
const mockAnd = jest.fn((...conditions: unknown[]) => ({ conditions }));
const sendNotification = jest.fn();

jest.unstable_mockModule("@workspace/db", () => ({
  db: mockDb,
  pushSubscriptionsTable,
  requestsTable,
  directMessageBlocksTable,
  usersTable,
  userSettingsTable: {},
}));

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: mockEq,
  and: mockAnd,
  or: jest.fn((...conditions: unknown[]) => ({ conditions })),
  sql: jest.fn(),
  inArray: jest.fn((column: unknown, values: unknown) => ({ column, values })),
}));

jest.unstable_mockModule("web-push", () => ({
  default: {
    setVapidDetails: jest.fn(),
    sendNotification,
  },
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.unstable_mockModule("../lib/mailer.js", () => ({
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../middlewares/auth.js", () => ({
  requireAuth: jest.fn((_req: unknown, _res: unknown, next: unknown) => (next as () => void)()),
}));

jest.unstable_mockModule("../middlewares/authz.js", () => ({
  requireOwnership: jest.fn(() => (_req: unknown, _res: unknown, next: unknown) => (next as () => void)()),
}));

let deliverToSubs: typeof DeliverToSubs;
let sendPushToUser: typeof SendPushToUser;
let sendPushToAllHelpers: typeof SendPushToAllHelpers;
let withinServiceRadius: typeof WithinServiceRadius;
let nearbyRequestAlert: typeof NearbyRequestAlert;
let pushTypeRequiresApprovedRecipient: typeof PushTypeRequiresApprovedRecipient;

beforeAll(async () => {
  ({ deliverToSubs, sendPushToUser, sendPushToAllHelpers, withinServiceRadius, nearbyRequestAlert, pushTypeRequiresApprovedRecipient } = await import("../routes/push.js"));
});

beforeEach(() => {
  sendNotification.mockReset();
  deleteWhere.mockClear();
  mockDb.delete.mockClear();
  mockDb.select.mockReset().mockReturnValue({ from: selectFrom });
  selectFrom.mockReset();
  mockEq.mockClear();
  mockAnd.mockClear();
});

describe("web-push subscription cleanup", () => {
  it.each([404, 410])("removes only the owner's subscription for invalid status %s", async (statusCode) => {
    const endpoint = `https://push.example/${statusCode}`;
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("endpoint unavailable"), { statusCode }));

    const delivered = await deliverToSubs(
      [{ endpoint } as never],
      { title: "Test", body: "Test body", notifType: "nearby_requests" },
      37,
    );

    expect(delivered).toBe(0);
    expect(mockDb.delete).toHaveBeenCalledTimes(1);
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(mockAnd).toHaveBeenCalledWith(
      { column: "user_id", value: 37 },
      { column: "endpoint", value: endpoint },
    );
  });

  it("does not delete a subscription for a transient delivery failure", async () => {
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("temporary failure"), { statusCode: 503 }));

    const delivered = await deliverToSubs(
      [{ endpoint: "https://push.example/transient" } as never],
      { title: "Test", body: "Test body", notifType: "nearby_requests" },
      37,
    );

    expect(delivered).toBe(0);
    expect(mockDb.delete).not.toHaveBeenCalled();
  });

  it("waits for owner-scoped cleanup before returning and ignores cleanup errors", async () => {
    let finishDelete!: (error?: Error) => void;
    deleteWhere.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finishDelete = (error) => error ? reject(error) : resolve();
    }));
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("endpoint unavailable"), { statusCode: 410 }));

    let settled = false;
    const delivery = deliverToSubs(
      [{ endpoint: "https://push.example/race" } as never],
      { title: "Test", body: "Test body", notifType: "nearby_requests" },
      82,
    ).then((count) => {
      settled = true;
      return count;
    });

    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    finishDelete(new Error("database cleanup failed"));
    await expect(delivery).resolves.toBe(0);
    expect(mockAnd).toHaveBeenCalledWith(
      { column: "user_id", value: 82 },
      { column: "endpoint", value: "https://push.example/race" },
    );
  });

  it("skips delivery when a runtime caller omits the required notification type", async () => {
    const result = await sendPushToUser(
      37,
      { title: "Unclassified", body: "This must not bypass preferences" } as PushPayload,
    );

    expect(result.status).toBe("skipped");
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("respects community notification preferences in the all-helpers path", async () => {
    const endpoint = "https://push.example/community";
    selectFrom.mockImplementation((table: unknown) => {
      if (table === pushSubscriptionsTable) {
        return Promise.resolve([{ user_id: 37, subscription: { endpoint } }]);
      }
      if (table === usersTable) {
        return { where: jest.fn(() => Promise.resolve([approvedHelperRow(37)])) };
      }
      return {
        where: jest.fn(() => ({
          limit: jest.fn().mockResolvedValue([{ notif_community_activity: false }]),
        })),
      };
    });

    await sendPushToAllHelpers({
      title: "Community update",
      body: "A community update",
      notifType: "community",
    });

    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("all-helpers broadcast reaches only approved in-good-standing helpers", async () => {
    const subs = [37, 38, 39, 40].map((user_id) => ({
      user_id, subscription: { endpoint: `https://push.example/${user_id}` },
    }));
    selectFrom.mockImplementation((table: unknown) => {
      if (table === pushSubscriptionsTable) return Promise.resolve(subs);
      if (table === usersTable) {
        return { where: jest.fn(() => Promise.resolve([
          approvedHelperRow(37),
          { ...approvedHelperRow(38), approval_status: "denied" },
          { ...approvedHelperRow(39), helper_mode_active: false },
          { ...approvedHelperRow(40), is_suspended: true },
        ])) };
      }
      return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) };
    });
    sendNotification.mockResolvedValue(undefined);

    await sendPushToAllHelpers({
      title: "Urgent Request Nearby", body: "A neighbor needs help", notifType: "nearby_requests",
    });

    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification.mock.calls[0][0]).toEqual({ endpoint: "https://push.example/37" });
  });

it("all-helpers request broadcast skips helpers blocked with the requester", async () => {
    const subs = [37, 38].map((user_id) => ({
      user_id, subscription: { endpoint: `https://push.example/${user_id}` },
    }));
    selectFrom.mockImplementation((table: unknown) => {
      if (table === pushSubscriptionsTable) return Promise.resolve(subs);
      if (table === usersTable) {
        return { where: jest.fn(() => Promise.resolve([approvedHelperRow(37), approvedHelperRow(38)])) };
      }
      if (table === requestsTable) {
        return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ requester_id: 99 }]) })) };
      }
      if (table === directMessageBlocksTable) {
        // Requester 99 blocked helper 37; helper 38 has no block either way.
        return { where: jest.fn(() => Promise.resolve([{ blocker_id: 99, blocked_id: 37 }])) };
      }
      return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) };
    });
    sendNotification.mockResolvedValue(undefined);

    await sendPushToAllHelpers({
      title: "Urgent Request Nearby", body: "A neighbor needs help",
      notifType: "nearby_requests", requestId: 123,
    });

    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification.mock.calls[0][0]).toEqual({ endpoint: "https://push.example/38" });
  });

  it("treats a missing settings row as schema defaults, not opt-in", async () => {
    const endpoint = "https://push.example/defaults";
    selectFrom.mockImplementation((table: unknown) => {
      if (table === pushSubscriptionsTable) {
        return { where: jest.fn(() => Promise.resolve([{ subscription: { endpoint } }])) };
      }
      if (table === usersTable) {
        return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([approvedHelperRow(37)]) })) };
      }
      return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) };
    });

    // Opt-in discovery types stay off until the member enables them.
    for (const notifType of ["community", "exchange", "exchange_digest"] as const) {
      const result = await sendPushToUser(37, { title: "T", body: "B", notifType });
      expect(result.status).toBe("skipped");
    }
    expect(sendNotification).not.toHaveBeenCalled();

    // Default-on types still deliver.
    sendNotification.mockResolvedValue(undefined);
    const delivered = await sendPushToUser(37, {
      title: "Nearby request",
      body: "A neighbor needs help",
      notifType: "nearby_requests",
    });
    expect(delivered.status).toBe("delivered");
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("gates pledge reminders on notif_pledge_reminders, not wallet updates", async () => {
    const endpoint = "https://push.example/pledge";
    const settings = (row: Record<string, boolean>) => {
      selectFrom.mockImplementation((table: unknown) => {
        if (table === pushSubscriptionsTable) {
          return {
            where: jest.fn(() =>
              Promise.resolve([{ subscription: { endpoint } }]),
            ),
          };
        }
        return {
          where: jest.fn(() => ({
            limit: jest.fn().mockResolvedValue([row]),
          })),
        };
      });
    };

    // Toggle off: skipped even though wallet updates are on.
    settings({ notif_pledge_reminders: false, notif_wallet_updates: true });
    const skipped = await sendPushToUser(37, {
      title: "Pay It Forward — Repayment Reminder",
      body: "Your contribution is due soon",
      notifType: "pledge_reminders",
    });
    expect(skipped.status).toBe("skipped");
    expect(sendNotification).not.toHaveBeenCalled();

    // Toggle on: delivered even though wallet updates are off.
    sendNotification.mockResolvedValue(undefined);
    settings({ notif_pledge_reminders: true, notif_wallet_updates: false });
    const delivered = await sendPushToUser(37, {
      title: "Pay It Forward — Repayment Reminder",
      body: "Your contribution is due soon",
      notifType: "pledge_reminders",
    });
    expect(delivered.status).toBe("delivered");
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it.each(["task_accepted", "messages", "admin_alerts"] as const)(
    "delivers essential %s notifications without consulting optional preferences",
    async (notifType) => {
      const endpoint = "https://push.example/task-coordination";
      selectFrom.mockImplementation((table: unknown) => {
        if (table === pushSubscriptionsTable) {
          return {
            where: jest.fn(() =>
              Promise.resolve([{ user_id: 37, subscription: { endpoint } }]),
            ),
          };
        }
        return {
          where: jest.fn(() => ({
            limit: jest.fn().mockResolvedValue([{
              notif_task_accepted: false,
              notif_optional_paused: true,
            }]),
          })),
        };
      });
      sendNotification.mockResolvedValue(undefined);

      const result = await sendPushToUser(37, {
        title: "Your request is live",
        body: "A helper can now respond",
        notifType,
      });

      expect(result.status).toBe("delivered");
      expect(sendNotification).toHaveBeenCalledTimes(1);
      expect(selectFrom).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps discovery push off pending/denied recipients, own notices unaffected", async () => {
    for (const notifType of ["exchange", "exchange_digest", "community", "nearby_requests"] as const) {
      expect(pushTypeRequiresApprovedRecipient(notifType)).toBe(true);
    }
    for (const notifType of ["task_accepted", "wallet", "pledge_reminders", "messages", "admin_alerts", "emergency", "nia_checkin"] as const) {
      expect(pushTypeRequiresApprovedRecipient(notifType)).toBe(false);
    }
    const endpoint = "https://push.example/discovery";
    selectFrom.mockImplementation((table: unknown) => {
      if (table === pushSubscriptionsTable) {
        return { where: jest.fn(() => Promise.resolve([{ subscription: { endpoint } }])) };
      }
      if (table === usersTable) {
        return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([
          { ...approvedHelperRow(37), approval_status: "denied" },
        ]) })) };
      }
      return { where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([
        { notif_exchange_activity: true, notif_exchange_digest: true },
      ]) })) };
    });
    sendNotification.mockResolvedValue(undefined);
    for (const notifType of ["exchange", "exchange_digest"] as const) {
      const result = await sendPushToUser(37, {
        title: "New Exchange offer near you",
        body: "A listing title (Neighborhood)",
        notifType,
      }, { fallbackEmail: "denied@example.com" });
      expect(result.status).toBe("skipped");
      expect(result.fallbackEmailSent).toBe(false);
    }
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("honors the helper service radius for non-emergency nearby alerts", () => {
    expect(withinServiceRadius(0.5, 1, false)).toBe(true);
    expect(withinServiceRadius(4.9, 1, false)).toBe(false);
    expect(withinServiceRadius(4.9, 5, false)).toBe(true);
    // No saved setting: caller radius alone decides.
    expect(withinServiceRadius(4.9, undefined, false)).toBe(true);
    expect(withinServiceRadius(4.9, null, false)).toBe(true);
    // Emergency bypasses the radius like other preference gates.
    expect(withinServiceRadius(14, 1, true)).toBe(true);
  });

  it("keeps emergency/high go-live alerts at 15 miles with the right class", () => {
    const emergency = nearbyRequestAlert({ urgency: "emergency", title: "Need help now", id: 7 });
    expect(emergency.radiusMiles).toBe(15);
    expect(emergency.payload.notifType).toBe("emergency");
    expect(emergency.payload.requestId).toBe(7);

    const high = nearbyRequestAlert({ urgency: "high", title: "Urgent", id: 8 });
    expect(high.radiusMiles).toBe(15);
    expect(high.payload.notifType).toBe("nearby_requests");

    const normal = nearbyRequestAlert({ urgency: "medium", title: "Groceries", id: 9 });
    expect(normal.radiusMiles).toBe(5);
    expect(normal.payload.notifType).toBe("nearby_requests");
    expect(normal.payload.body).toBe("Groceries");
  });
});
