# demo.csv

A ready-to-upload batch for the Create screen: two rows, each a one-week-ish
vesting stream.

The `recipient` column holds a placeholder preprod address
(`addr_test1qrjgwra5lk4t...`) that nobody controls — swap it for an address
you actually hold (your own second wallet is a good choice, since receiving
the receipt there is what lets you try the Claim screen next) before
uploading.

`start`/`end` are plain local date-times (no timezone — the Create screen
reads them in whatever timezone you're in) a few days out from when this
file was written. **Check them before uploading, not just the first time**:
the Create screen rejects a row whose `end` has already passed, and
separately requires `start` to be at least 20 minutes from the moment you
submit (room for the transaction to actually confirm) — if you're trying
this a while after this file was last touched, or just want a shorter wait
before a stream fully vests, edit both columns to real future times first.
