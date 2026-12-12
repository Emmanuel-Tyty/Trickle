import { vestingDatumToData } from "@contracts-library/meshjs";
import { serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { decodeVestingDatum, streamDatum } from "./datum.js";

// Real preprod datum (stream 1 of the Phase 4 deploy) — the cross-check
// that caught the bigint-vs-string bug: `locker` decoded as "script" when
// it should have been "key", because `fromPlutusDataToJson`'s
// `constructor` field is a bigint, not a string.
const REAL_PREPROD_DATUM_CBOR =
  "d8799fd87a9f581c355918c7916ddbd17cad0e34a31644530119e9d943ac03e34f593393ffd8799f581c3abfbf8e62f3bcb8e416ee512defc8ecb2dd10dafabb9f5aea7f3a9fff9fd8799f40401a004c4b40ffff1b000001a2691428e81b000001a26918bcc81b000001a4389514c8ff";

describe("decodeVestingDatum", () => {
  it("decodes a real preprod datum's credentials correctly (key vs script)", () => {
    const datum = decodeVestingDatum(REAL_PREPROD_DATUM_CBOR);
    expect(datum.beneficiary).toEqual({
      kind: "script",
      hash: "355918c7916ddbd17cad0e34a31644530119e9d943ac03e34f593393",
    });
    expect(datum.locker).toEqual({
      kind: "key",
      hash: "3abfbf8e62f3bcb8e416ee512defc8ecb2dd10dafabb9f5aea7f3a9f",
    });
  });

  it("decodes the schedule and vesting bundle", () => {
    const datum = decodeVestingDatum(REAL_PREPROD_DATUM_CBOR);
    expect(datum.startTime).toBe(1797059258600);
    expect(datum.endTime).toBe(1797059558600);
    expect(datum.recoveryTime).toBe(1804835558600);
    expect(datum.vesting).toEqual([{ policyId: "", assetName: "", total: 5_000_000n }]);
  });

  it("round-trips through streamDatum + vestingDatumToData for a freshly built datum", () => {
    const built = streamDatum({
      lockerPubKeyHash: "aa".repeat(28),
      vesting: [{ policyId: "", assetName: "", total: 123n }],
      startTime: 1000,
      endTime: 2000,
      recoveryTime: 3000,
    });
    const cbor = serializeData(vestingDatumToData(built), "Mesh");
    const decoded = decodeVestingDatum(cbor);
    expect(decoded).toEqual(built);
  });
});
