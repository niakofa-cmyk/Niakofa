import { toPublicBusiness, toBusinessMemberView } from "../lib/business-public";

describe("toPublicBusiness", () => {
  it("strips stripe_customer_id and keeps member-facing fields", () => {
    const view = toPublicBusiness({
      id: 1,
      legal_name: "Acme LLC",
      display_name: "Acme",
      address: "1 Main St",
      phone: "555-0100",
      stripe_customer_id: "cus_secret",
      approval_status: "approved",
      created_by_user_id: 7,
    });
    expect(view).not.toHaveProperty("stripe_customer_id");
    expect(view.legal_name).toBe("Acme LLC");
    expect(view.approval_status).toBe("approved");
  });
});

describe("toBusinessMemberView", () => {
  const member = {
    id: 3,
    user_id: 9,
    role: "staff",
    status: "active",
    name: "Sam Staff",
    email: "sam@example.com",
    spending_cap_cents: 5000,
  };

  it("owner sees email and spending cap", () => {
    const view = toBusinessMemberView(member, { userId: 7, role: "owner" });
    expect(view.email).toBe("sam@example.com");
    expect(view.spending_cap_cents).toBe(5000);
  });

  it("member sees their own email and cap", () => {
    const view = toBusinessMemberView(member, { userId: 9, role: "staff" });
    expect(view.email).toBe("sam@example.com");
    expect(view.spending_cap_cents).toBe(5000);
  });

  it("other staff see neither email nor cap", () => {
    const view = toBusinessMemberView(member, { userId: 11, role: "staff" });
    expect(view.email).toBeNull();
    expect(view.spending_cap_cents).toBeNull();
    expect(view.name).toBe("Sam Staff");
  });
});
