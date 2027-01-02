# Guardentra API (first version)

Status: built, switched off in every environment (issue #529). Nothing here is available to customers until the owner turns it on.

The API lets another system read a workspace's vendors, its assessments and the decision recorded for each assessment. It is read only.

## Switches

| Switch | Where | Effect while off |
|---|---|---|
| `PUBLIC_API_ENABLED=true` | server environment | `/api/v1` and `/api/org/api-keys` answer 404 |
| `VITE_FEATURE_PUBLIC_API=true` | build environment | the "API keys" card in Settings is hidden |
| The workspace's plan | Enterprise ("API integrations", counted only while paid) or an active Elite partner plan; see `docs/PLAN_FEATURES.md` | that workspace cannot create keys and its keys do not work; existing keys can still be listed and revoked |

Turning any of them on in staging or production is an owner decision.

### Operator note

A key follows its creator's profile in the workspace, not the sign-in account. When an administrator's account is disabled after an incident, also revoke their keys (Settings, "API keys") or remove the person from the workspace.

### Before any switch-on

1. **Network address behind the proxy.** The limit per network address is only right when `TRUST_PROXY_HOPS` matches the hosting. On the environment, check which address the server sees for a request (`docs/ERROR_REPORTING.md` describes the check) and record the result. One hop too few puts all callers into one count; one too many lets a caller choose their own address.
2. **Limit per key.** It is counted per server process unless `RATE_LIMIT_SHARED_STORE=firestore`; with the shared store every API request costs one database write. Record which mode applies.
3. **Queries.** The emulator does not enforce indexes: on staging, confirm that the vendor and assessment list requests (also with `vendorId`) are answered without a new index.
4. **Partner reach.** A partner key reads a client only while the partner holds the Elite partner plan (a partner's own Enterprise plan covers its own workspace only); the client's own plan is not asked. The client sees the use in its activity history and ends it by removing the partner or the person's assignment. Confirm this with the owner.
4. Run the calls in this guide against the environment with a made-up workspace and record the result.

## Keys

A workspace administrator creates a key in Settings, under "API keys", and gives it a name.

- The key is shown once. Guardentra stores a hash of it, never the key.
- A workspace can have five working keys.
- A key works for one year.
- A key can be created only within 15 minutes of signing in. Later, the person signs out and in again first.
- A key acts as the administrator who created it. It stops working when that person is removed from the workspace or is no longer an administrator.
- A key that stopped for that reason works again if the same person becomes an administrator of the workspace again. The list marks such a key as not working; revoke it to close it for good.
- An administrator can revoke a key at any time. It stops working at once. Keys can be listed and revoked even when the workspace no longer has API access.
- Creating a key, revoking a key, and the first use of a key on a day are written to the workspace's activity history. Every answered request of a working key also leaves one line in the server log (key id, workspace, path pattern, status, network address; never the key).

## Calling the API

Send the key in the `Authorization` header:

```
GET /api/v1/vendors
Authorization: Bearer gek_...
```

Only `GET` exists. Answers are JSON and are never cached (`Cache-Control: no-store`).

| Path | Returns |
|---|---|
| `GET /api/v1/workspace` | id and name of the workspace the request reads |
| `GET /api/v1/vendors` | a page of vendors |
| `GET /api/v1/vendors/{id}` | one vendor |
| `GET /api/v1/assessments` | a page of assessments; `?vendorId=` narrows to one vendor |
| `GET /api/v1/assessments/{id}` | one assessment |

### Pages

Lists return `{ "data": [...], "nextCursor": "..." }`, ordered by id. Ask for the next page with `?cursor=<nextCursor>`. `nextCursor` is `null` on the last page. `?limit=` sets the page size (default 50, at most 100).

### Fields

Vendor: `id`, `name`, `category`, `criticality`, `status`, `residualRiskLevel`, `impactLevel`, `finalRating`, `nextReviewAt`, `lastAssessmentAt`, `createdAt`, `updatedAt`.

Assessment: `id`, `vendorId`, `vendorName`, `frameworks`, `status`, `dueDate`, `progressPct`, `createdAt`, `sentAt`, `completedAt`, `decision`.

`decision` is `null` until a reviewer has recorded one. Then it holds `outcome` (`approved`, `conditional`, `remediate` or `rejected`), `basis`, `decidedAt` and `remediationDueAt`. The residual risk level recorded with the latest decision is on the vendor (`residualRiskLevel`).

A field with no value is `null`.

Not returned in this version: a vendor's answers, evidence files, free-text notes, scores, and the names and email addresses of contacts, reviewers and team members. The vendor's own name is returned, and archived vendors are included with `status` `Archived`.

### Partners

A key created by a partner administrator reads the partner's own workspace by default. To read a client, name the client's workspace id in a header:

```
GET /api/v1/vendors
Authorization: Bearer gek_...
X-Guardentra-Workspace: <client workspace id>
```

This works only for clients the key's creator is assigned to, and only while the client keeps the partner connected. The use is written to the client's activity history.

### Errors

| Status | `code` | Meaning |
|---|---|---|
| 400 | `bad_cursor`, `bad_query`, `bad_workspace` | a parameter or the workspace header is not valid |
| 401 | `invalid_api_key` | no key, or a key that does not work |
| 403 | `plan_feature_required` | the plan of the key's workspace does not include the API |
| 403 | `key_owner_inactive` | the key's creator is no longer an administrator |
| 403 | `recent_sign_in_required` | (creating a key) sign in again first |
| 403 | `workspace_access_denied` | the key has no access to the named workspace |
| 404 | `not_found` | no such record in this workspace |
| 405 | `read_only` | a method other than `GET` |
| 429 | | too many requests; wait for the seconds in `Retry-After` |
| 503 | `unavailable` | try again shortly |

### Limits

120 requests a minute for one key and 300 a minute for one network address.

## Not in this version

Creating or changing anything through the API, webhooks, answers and evidence files.
