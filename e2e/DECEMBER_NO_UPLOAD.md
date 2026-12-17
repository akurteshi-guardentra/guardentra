# December no-upload staging preflight (#124 / #299)

This is the read-only entry point for the December staging rehearsal. The legacy
scanner journey remains held. Do not dispatch it or repin it for December.

1. With the independently approved staging app SHA and revision, run:
   `node e2e/scripts/no-upload-preflight.mjs health APPROVED_SHA APPROVED_REVISION`.
   This issues one GET to the single staging origin, refuses redirects, checks
   exact identity, and sends no mail. This is not a rules or journey pass.
2. Before a separately authorized one-invite run, verify the live named rules,
   upload switch, controlled vendor/admin/member access, and mailbox against the
   December runbook. Do not reuse a receipt or retry a send of uncertain outcome.
3. Record the synthetic journey using the December evidence template. Review
   actual evidence for each row, not just status labels. Then run:
   `node e2e/scripts/no-upload-preflight.mjs receipt APPROVED_SHA APPROVED_REVISION PRIVATE_RECEIPT.json`.
   This checks completeness and refuses to print the evidence content. It does
   not validate truth of evidence, deploy, promote, or authorize any action.

Offline tests: `node --test e2e/scripts/no-upload-preflight.test.mjs`.
