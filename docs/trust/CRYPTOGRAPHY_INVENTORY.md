# Cryptography inventory and post-quantum position

Issue #442. Status: **engineering inventory**, read from the release candidate on
24 Dec 2026. It is not a certification, an audit report or a customer commitment.
Customer-facing wording stays subject to `LEGAL_RELEASE_CHECKLIST.md`.

## Position

Guardentra does not implement cryptographic algorithms or protocols of its own. It
relies on managed Google Cloud and Firebase services for encryption in transit,
encryption at rest and identity signatures, and on Node's standard library for
hashing. The post-quantum migration therefore follows the platform. The rules for
new work are:

1. No home-made cryptography and no home-made transport security.
2. No new long-lived RSA or elliptic-curve key owned by the application. A feature
   that needs its own signing or wrapping key uses Cloud KMS and picks a
   post-quantum or hybrid algorithm where the service offers one.
3. Every new use of encryption, signing or hashing is added to the table below in
   the same pull request.

## Where cryptography is used

| Use | Mechanism | Operated by | Quantum exposure |
|---|---|---|---|
| Browser to the application | TLS 1.3 and 1.2 at the Google front end of Firebase App Hosting | Google | Key exchange is the "record now, decrypt later" surface. See the check below. |
| Server certificate | Google-managed certificate, RSA 2048 | Google | Authentication only. It cannot be attacked from recorded traffic; it changes with Google's certificate roll-out. |
| Stored records and files (Firestore, Cloud Storage, Cloud SQL) | Provider default encryption at rest (symmetric) | Google | Low. Symmetric encryption with 256-bit keys is not considered broken by known quantum attacks. |
| Sign-in and session tokens | Firebase Authentication ID tokens (signed by Google) | Google | Signature forgery needs a quantum computer at the time of the attack. Follows Google's identity roadmap. |
| Vendor portal sessions | Firebase custom tokens signed through Google IAM | Google | Same as above. |
| Server to Google APIs (Firestore, Storage, Tasks) | TLS from the Node runtime to `*.googleapis.com`; service identity through IAM | Google and the Node runtime | Key exchange depends on the Node/OpenSSL version of the runtime image. Not measured yet. |
| Server to the AI model (Gemini) | TLS from the Node runtime; a server-side API key held as a platform secret (`server/routes/ai.ts`) | Google and the Node runtime | Same as above. The key is a shared secret, not a signature. |
| Server to the audit database | TLS as set by the connection string; when `AUDIT_DATABASE_CA_CERT` is set, the pool requires TLS and checks the server certificate chain against the instance CA, without comparing the host name (`server/lib/audit/pool.ts`) | Google Cloud SQL and the Node runtime | Same as above. Only when the audit spine is enabled. |
| Evidence scanner callbacks | Shared secret compared in constant time (`server/routes/scanner.ts`) on the internal route; a Google-signed identity token on the Cloud Tasks route (`server/lib/malwareScanner/taskAuth.ts`); both over TLS | Application | Low. Only where uploads and the scanner are switched on. |
| Outbound mail | Two code paths: the Gmail API with a service identity through IAM and no exported key (`server/mailWorkerGmailFunctions.ts`), and a mail provider API with an API key (`server/lib/mailWorker/provider.ts`); both over TLS | Google or the provider | Same as the server-to-Google row. Which path is deployed is recorded with the mail work (#72), not here. |
| Audit record | SHA-256 hash chain over canonical records (`server/lib/audit/`), when the audit spine is enabled (`AUDIT_SPINE_ENABLED`); its live acceptance is tracked in `SECURITY_OVERVIEW.md` | Application | Low. Hash functions keep an adequate margin. The chain is hashed, not signed. |
| Audit and journal identifiers | SHA-256 digests; SHA-1 only for RFC 4122 version 5 identifiers (`eventIdentity.ts`), not for security | Application | None. |
| Vendor portal link key | 256 random bits from the system generator, compared through SHA-256 in constant time (`server/lib/portalLink.ts`) | Application | Low. |
| AI review source stamp, scan task names, logo names | SHA-256 digests | Application | None. |
| Payment webhook integrity | Provider signature check (HMAC), not configured in any environment yet | Stripe library | Low. |

No customer data is encrypted with a key the application manages itself, and the
repository contains no private key material.

## Outside check of production

| Date | Host | Result | Tool |
|---|---|---|---|
| 24 Dec 2026 12:57 UTC | `guardentra.com` | TLS 1.3 with `X25519MLKEM768` first in the server's group order; current Chrome, Firefox and Edge profiles negotiate it. TLS 1.0 and 1.1 off. HSTS on. Overall rating A+. | Qualys SSL Labs server test; result lines recorded on #442 (evidence comment of 24 Dec 2026). Repeat: run the public SSL Labs server test for the host. |

Limits of this check: it covers the public host only. Older clients still
negotiate classical key exchange, which is expected. The staging host and the
server-to-Google leg were not measured.

## Open items

- Measure the key exchange of the server-to-Google leg on the deployed runtime.
- Re-run the outside check after any change of hosting, domain or front end, and
  once a year.
- No DNS CAA record and no HSTS preload entry for the domain (DNS is an owner
  gate; tracked with the existing DNS work).
- Certificates and identity signatures move with the provider. Review the
  provider roadmap once a year and record the result here.
