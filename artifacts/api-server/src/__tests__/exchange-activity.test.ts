import { selectExchangeActivityRecipients } from "../lib/exchange-activity";

// Fort Worth-ish listing location.
const listing = {
  seller_id: 1,
  latitude: 32.7555,
  longitude: -97.3308,
  neighborhood: "Near Southside",
};

describe("selectExchangeActivityRecipients", () => {
  it("includes nearby members, excludes the seller and far-away members", () => {
    const ids = selectExchangeActivityRecipients([
      { id: 1, lat: 32.7555, lng: -97.3308, area: null }, // seller
      { id: 2, lat: 32.76, lng: -97.33, area: null }, // ~0.3 mi
      { id: 3, lat: 32.9, lng: -97.04, area: null }, // ~20 mi
    ], listing);
    expect(ids).toEqual([2]);
  });

  it("falls back to coarse area match when coordinates are missing", () => {
    const ids = selectExchangeActivityRecipients([
      { id: 2, lat: null, lng: null, area: " near southside " },
      { id: 3, lat: null, lng: null, area: "Eastside" },
      { id: 4, lat: null, lng: null, area: null },
    ], listing);
    expect(ids).toEqual([2]);
  });

  it("known far coordinates override a matching area label", () => {
    const ids = selectExchangeActivityRecipients([
      { id: 2, lat: 32.9, lng: -97.04, area: "Near Southside" },
    ], listing);
    expect(ids).toEqual([]);
  });

  it("uses area match when the listing has no coordinates, nearest first", () => {
    const ids = selectExchangeActivityRecipients([
      { id: 5, lat: null, lng: null, area: "Near Southside" },
      { id: 2, lat: 32.76, lng: -97.33, area: "Near Southside" },
    ], { ...listing, latitude: null, longitude: null });
    expect(ids).toEqual([2, 5]);
  });
});
