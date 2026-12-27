/**
 * Helpers for the emulator-flows suite. They talk only to the loopback Firebase
 * emulators of the demo-guardentra-local project; anything else is refused.
 */
const PROJECT = 'demo-guardentra-local';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

for (const host of [AUTH, FIRESTORE]) {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
    throw new Error(`emulator host must be loopback, got ${host}`);
  }
}

const DOCS = `http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
// "Bearer owner" is the emulator's admin bypass; it is not accepted by any cloud project.
const ADMIN = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };

function decode(value) {
  if (!value) return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('nullValue' in value) return null;
  return value;
}

/** Signs in with the auth emulator and returns { idToken, uid }. */
export async function emulatorSignIn(email, password) {
  const r = await fetch(
    `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  const body = await r.json();
  if (!r.ok) throw new Error(`emulator sign-in failed: ${body?.error?.message || r.status}`);
  return { idToken: body.idToken, uid: body.localId };
}

export async function getDocFields(path) {
  const r = await fetch(`${DOCS}/${path}`, { headers: ADMIN });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`read ${path}: ${r.status}`);
  const fields = (await r.json()).fields || {};
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)]));
}

/** Sets integer fields on a document with the emulator admin bypass. */
export async function setIntegerFields(path, values) {
  const mask = Object.keys(values).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const fields = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, { integerValue: String(v) }]),
  );
  const r = await fetch(`${DOCS}/${path}?${mask}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) throw new Error(`write ${path}: ${r.status}`);
}

/** Polls until the user's profile has an organizationId. */
export async function waitForProfile(uid, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const profile = await getDocFields(`users/${uid}`);
    if (profile?.organizationId) return profile;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`profile for ${uid} has no organizationId`);
}

/** Marks an auth-emulator user's email as verified (what clicking the verification link does). */
export async function markEmailVerified(uid) {
  const r = await fetch(
    `http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`,
    { method: 'POST', headers: ADMIN, body: JSON.stringify({ localId: uid, emailVerified: true }) },
  );
  if (!r.ok) throw new Error(`verify email ${uid}: ${r.status}`);
}

/** Email-verification codes the auth emulator "sent" to this address. */
export async function verificationEmailsFor(email) {
  const r = await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/oobCodes`);
  if (!r.ok) throw new Error(`oobCodes: ${r.status}`);
  const { oobCodes = [] } = await r.json();
  return oobCodes.filter((c) => c.email === email && c.requestType === 'VERIFY_EMAIL');
}

/** Sets string fields on a document with the emulator admin bypass. */
export async function setStringFields(path, values) {
  const mask = Object.keys(values).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const fields = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { stringValue: String(v) }]));
  const r = await fetch(`${DOCS}/${path}?${mask}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) throw new Error(`write ${path}: ${r.status}`);
}

/** Id of the first document in `collection` whose string `field` equals `value`, or null. */
export async function findDocId(collection, field, value) {
  const r = await fetch(`${DOCS}:runQuery`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } },
        limit: 1,
      },
    }),
  });
  if (!r.ok) throw new Error(`query ${collection}: ${r.status}`);
  const name = (await r.json())[0]?.document?.name;
  return name ? name.split('/').pop() : null;
}

/** Creates or replaces a document from Firestore REST `fields`, with the emulator admin bypass. */
export async function putDocFields(path, fields) {
  const r = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error(`write ${path}: ${r.status}`);
}

/** Password-reset codes the auth emulator "sent" to this address and that are still unused. */
export async function passwordResetCodesFor(email) {
  const r = await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/oobCodes`);
  if (!r.ok) throw new Error(`oobCodes: ${r.status}`);
  const { oobCodes = [] } = await r.json();
  return oobCodes.filter((c) => c.email === email && c.requestType === 'PASSWORD_RESET');
}

/** Sets a new password with a reset code (what the reset page behind the emailed link does). */
export async function setPasswordWithResetCode(oobCode, newPassword) {
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=emulator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oobCode, newPassword }),
  });
  if (!r.ok) throw new Error(`password reset failed: ${(await r.json())?.error?.message || r.status}`);
}
