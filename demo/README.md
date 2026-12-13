# demo.csv

A ready-to-upload row for the Create screen: one short stream, designed to fully vest within minutes so you don't have to wait around.

The `recipient` column holds a placeholder preprod address (`addr_test1qrjgwra5lk4t...`) that nobody controls. Swap it for an address you actually hold — your own second wallet is a good choice, since receiving the receipt there is what lets you try the Claim screen next.

`start`/`end` are plain local date-times (no timezone — the Create screen reads them in whatever timezone you're in), and they go stale fast since this file is static. **Before uploading, set them to real times**:

- `start`: at least 10 minutes from right now (the Create screen rejects anything sooner — room for the transaction to confirm).
- `end`: 10–15 minutes after `start`. Short on purpose, so the stream fully vests while you're still testing, not days later.

## The full demo, step by step

1. Edit `recipient`, `start`, `end` above, then upload on **Create**.
2. Wait for `start` to pass (a few minutes), then send the receipt NFT to a second wallet — any normal wallet-to-wallet transfer. Connect that wallet and check **Claim**: it shows up with whatever's vested so far.
3. Wait for `end` to pass, then claim the rest. **My streams**, from the first wallet, shows the stream as fully claimed.

That's the whole idea in one pass: lock once, trade the claim right like any other asset, whoever holds it at the end gets paid.
