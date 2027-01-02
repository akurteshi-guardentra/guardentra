# GuardEntra legal and customer-trust release checklist

This checklist coordinates engineering evidence with Owner/counsel decisions. It is **not legal advice** and does not provide final contract language.

## Must be approved before production/customer acceptance

### Privacy notice
- [ ] `PENDING_COUNSEL` Controller/processor roles and purposes reviewed.
- [ ] Categories of personal data reflect the actual current product.
- [ ] Service/provider disclosures match the actual production service register.
- [ ] Retention/deletion language matches an approved operational policy.
- [ ] International-transfer/residency language matches actual deployment.
- [ ] Contact and data-subject/customer request path approved.
- [ ] Version, effective date and public URL recorded.

### Terms of Service / pilot terms
- [ ] `PENDING_COUNSEL` contracting entity and jurisdiction approved.
- [ ] Service description matches active GuardEntra product scope.
- [ ] No unsupported certification or compliance guarantees.
- [ ] Availability/support/security commitments are operationally supportable.
- [ ] Pilot limitations, fees/billing terms and termination behavior approved.
- [ ] Version, effective date and acceptance mechanism recorded.

### Data Processing Agreement
- [ ] `PENDING_COUNSEL` DPA template or customer-negotiated path approved.
- [ ] Processing instructions and data categories match this engineering inventory.
- [ ] Security-measures exhibit references current controls, not roadmap controls.
- [ ] Subprocessor notice/change mechanism approved.
- [ ] Deletion/return and assistance obligations are operationally supportable.
- [ ] International-transfer mechanism, if needed, approved.
- [ ] Execution/archival owner identified.

### Subprocessor/service disclosure
- [ ] Each production service has an Owner/counsel classification.
- [ ] Planned/unverified services are not listed as active.
- [ ] Purpose and relevant data category are accurate.
- [ ] Change-notification method is approved.
- [ ] Public URL or contractual disclosure path is recorded.

### Security and incident response
- [ ] Monitored security contact approved.
- [ ] Privacy/legal escalation contact approved.
- [ ] Incident response owner/on-call path approved.
- [ ] Customer incident-notification obligation is counsel-approved and operationally achievable.
- [ ] Current production control limitations (#72/#73/#74) are resolved or explicitly accepted before customer claims are made.

## Product/public-surface follow-up

Repository preparation alone does not authorize UI changes. After counsel approves the customer-facing documents, create a separate bounded task to add any required links/acceptance controls to:
- signup/login/footer;
- pricing/checkout;
- organization Settings;
- invitation/portal surfaces where required.

That task must bind to the approved document URLs, effective dates and acceptance requirements rather than embedding draft legal text.

### Prepared pages (23 Dec 2026, #436 item B6)

The Privacy, Terms and Security pages are built. Privacy and Terms are published since January 2027 (see the last section); Security stays unpublished. This repository is public, so it holds no draft wording: a file in `src/lib/legal/content/` is empty until its text is approved. Drafts stay outside the repository.

A page is reachable at `/privacy`, `/terms` or `/security`, and linked in the footer, only when all of these hold:

1. the build switch `VITE_FEATURE_LEGAL_PAGES=true` (or `1`) is set (since January 2027 it is in the staging and production App Hosting files);
2. the page's entry in `src/lib/legal/legalIndex.ts` says `status: 'approved'` with a version and an effective date;
3. its text has no blank and its `openItems` list is empty.

Otherwise the address answers "Page not found", and a build without the switch does not contain the pages at all.

To publish after counsel and the owner approve: put the approved wording into the content file, empty `openItems`, set status, version and date, update `src/tests/legalPages.test.tsx` (it asserts today's draft state), then set the switch per environment, staging first. Production is an owner step.

`VITE_FEATURE_LEGAL_PAGES=preview` shows the pages with a draft banner on `localhost` / `127.0.0.1` only, for review. It shows nothing on a hosted address, but a build made with it contains the content files, so never deploy a `preview` build.

Not built: recording acceptance of the Terms at sign-up (counsel decision), a DPA page, links from sign-up, pricing, Settings or the vendor portal.

## Go-live evidence

The #69 production readiness gate for customer trust/privacy/legal may reach `production_verified` only after approved/public or executable contractual evidence exists. Draft docs or this checklist alone may advance engineering readiness but **not** production-live readiness.

### Privacy Policy and Terms of Service, version 1.0 (January 2027, #119)

The owner wrote both texts and approved them without counsel; a lawyer's review is planned for February 2027, so every `PENDING_COUNSEL` item above stays open. Both are in `src/lib/legal/content/` with `status: 'approved'`, version 1.0, effective 4 January 2027. The Security page is still a draft and stays empty and unpublished.

A change to either text is a new version with a new effective date, approved by the owner first. Still not built: recording acceptance of the Terms at sign-up, and links from sign-up.
