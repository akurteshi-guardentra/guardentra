# Company sign-in (single sign-on)

Issue 532. Built switched off. This page says what it does, what protects it, how it is switched on, and what is not proven yet.

## What it does

An administrator of an Enterprise workspace connects the company's own sign-in provider (Okta, Microsoft Entra, Google Workspace or any other SAML 2.0 provider). After that:

- Staff type their work email on the sign-in page, press **Company sign-in (SSO)**, and are sent to the company's provider.
- A person who signs in this way for the first time becomes a **member** of that workspace, while a seat is free.
- A person who already has a Guardentra account (password or Google) connects company sign-in once under Settings.
- Passwords and Google keep working. Nobody can be locked out by a broken provider.

Setup is three steps in Settings:

1. **Confirm the email domain.** The administrator types the domain and adds one TXT record to its DNS. The server looks the record up.
2. **Connect the provider.** Guardentra shows its two values (identifier and reply address). The administrator pastes the provider's identifier, sign-in address and signing certificate.
3. **Try it, then switch it on.** The administrator connects their own account first. Only then is it switched on for everyone.

## Switches

| Switch | Where | Default |
|---|---|---|
| `SSO_ENABLED` | server (`apphosting.<env>.yaml`, RUNTIME) | not set = off: every `/api/sso` path answers 404 before a token is read |
| `VITE_FEATURE_SSO` | browser build (`apphosting.<env>.yaml`, BUILD) | not set = off: no button on the sign-in page, no card in Settings, no change to how a session starts |

Neither is set in any environment by this change.

Other settings the server reads: `PUBLIC_APP_URL` (already set; used for our identifier), the project id (used for the reply address `https://<project>.firebaseapp.com/__/auth/handler`), and the optional `SSO_AUTH_DOMAIN` if the sign-in domain ever differs from that.

## What is stored, and who can read it

| Record | Holds | Written by | Read by |
|---|---|---|---|
| `organizations/{orgId}/serverSettings/sso` | domain, DNS record value, provider entry id, the provider's identifier and sign-in address, certificate fingerprint and expiry, state | server only | server only |
| `sso_domains/{domain}` | which workspace confirmed the domain, its provider entry id, whether it is on | server only | server only |
| `users/{uid}` of a new member | as any member, plus `joinedVia: "sso"` and the provider entry id | server | as today |

No security rule matches the first two paths, so no browser can read or write them. `firestore.rules` is not changed; the rules test proves the refusals.

The provider entry itself lives in Google Identity Platform. The signing certificate is public information. No secret is stored anywhere.

Every change (domain confirmed, provider saved, on, off) and every new member is written to the audit journal in the same transaction as the change.

## What protects it

- **Who may set it up.** Only an administrator of a workspace whose plan is `enterprise` with a paid subscription status. Checked inside every transaction.
- **A domain belongs to one workspace.** It is claimed only after the server has seen the workspace's own random record in the domain's DNS. A second workspace is refused even with its own record in place.
- **Who is let in.** The server reads the provider and the email address from the verified session, never from the request. A person joins a workspace only when the provider they signed in with is the provider of the workspace that confirmed the domain of their address. A provider of another workspace can assert any address; it never matches someone else's domain record.
- **The browser decides nothing.** A session that came through a company provider never creates a workspace in the browser, also not when the server refuses.
- **Seat limit.** Checked and counted in the same transaction that creates the member.
- **Nobody is moved.** A person who already has a profile in another workspace stays there.
- **Off means off.** Switching off closes our own record first, then disables the provider entry.
- **The email address counts as confirmed** only for a person who is in: the address came from the workspace's own provider and lies in its confirmed domain.

## What the first version does not do

- Require company sign-in for everyone (with one emergency administrator). This needs a `firestore.rules` change and its own owner approval.
- OIDC providers, automatic removal (SCIM), group to role mapping, more than one provider or domain per workspace.
- Sign-in started from the provider's own app list. Google's service supports only sign-in started at Guardentra.
- Re-checking the DNS record later, or changing a confirmed domain without support.

## Things to know

- **Removing a member** in Guardentra does not keep them out while the company's provider still lets them through: they join again on their next company sign-in. The card says so. To keep someone out, remove them in the provider.
- **A workspace that stops paying** for Enterprise can no longer change the setup. Sign-in that is already on keeps working until someone switches it off.
- **An address that is already taken.** A person (or another customer's provider) can create a sign-in account for an address before its real owner does, as with any email sign-up today. Such an account gets into no workspace. The real owner then has to use "Forgot password" once. A sign-in hook at Google's service would close this; it is a follow-up, not part of this change.

## Cost

Google Identity Platform bills SAML sign-ins per project: free for the first 50 monthly active users, then US$0.015 per user per month (pricing page read 30 December 2026). A monthly active user is an account that signed in that month. 1,000 staff using company sign-in in production is about US$14.25 a month.

## Before it is switched on (staging first)

Each line needs the owner's own yes where marked.

1. **Owner: permission (IAM).** The app's server account must be allowed to manage sign-in provider entries (`firebaseauth.configs.create`, `.update`, `.get`; role "Firebase Authentication Admin" or a narrower custom role). First a read-only check of what it has today.
2. **Owner: switch on staging.** A small change that sets the two switches in `apphosting.staging.yaml`.
3. Set one made-up test workspace on staging to the Enterprise plan (Admin SDK).
4. Prove on staging with a test identity provider, and record the results on issue 532:
   - domain confirmation with a real DNS record;
   - provider saved, administrator connects own account, switch on;
   - first sign-in of a new person: becomes a member, seat counted, journal entry;
   - sign-in with an address outside the domain, and through a second test workspace's provider: refused;
   - a person with an existing password account: gets the "connect under Settings" message, then connects;
   - the email address shows as confirmed after the first sign-in and stays so on the next;
   - sign-in window on phone Safari;
   - switch off: the next sign-in is refused.
5. **Owner: production.** The same permission and the two switches in `apphosting.prod.yaml`, with a release.
6. The pricing pages say "planned" for single sign-on until step 5 is done.

## Not proven yet

Nothing here has run against Google's real service. Unit tests and the local database emulator prove the server's decisions and the screens. The list in step 4 is what only staging can prove; the three most likely surprises are how Google reports an address that already has an account, whether the "confirmed" mark on the address survives the next company sign-in, and the sign-in window on phone Safari.

## Rollback

Set the switches back (or revert the change). With the switches off nothing reads the new code paths and the stored records are inert. Provider entries left in Identity Platform can be disabled or deleted in the console.
