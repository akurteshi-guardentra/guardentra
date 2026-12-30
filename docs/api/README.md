# Guardentra API (first version)

Status: built, switched off in every environment (issue #529). Nothing here is available to customers until the owner turns it on.

The API lets another system read a workspace's vendors, its assessments and the decision recorded for each assessment. It is read only.

## Switches

| Switch | Where | Effect while off |
|---|---|---|
| `PUBLIC_API_ENABLED=true` | server environment | `/api/v1` and `/api/org/api-keys` answer 404 |
| `VITE_FEATURE_PUBLIC_API=true` | build environment | the "API keys" card in Settings is hidden |
| `organizations/{id}/serverSettings/apiAccess` with `enabled: true` | set by hand with the Admin SDK, per workspace | that workspace cannot create keys and its keys do not work |

Turning any of them on in staging or production is an owner decision.

## Keys

A workspace administrator creates a key in Settings, under "API keys", and gives it a name.

- The key is shown once. Guardentra stores a hash of it, never the key.
- A workspace can have five working keys.
- A key works for one year.
- A key acts as the administrator who created it. It stops working when that person is removed from the workspace or is no longer an administrator.
- An administrator can revoke a key at any time. It stops working at once.
- Creating a key, revoking a key, and the first use of a key on a day are written to the workspace's activity history.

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

`decision` is `null` until a reviewer has recorded one. Then it holds `outcome` (`approved`, `conditional`, `remediate` or `rejected`), `residualRiskLevel`, `basis`, `decidedAt` and `remediationDueAt`.

A field with no value is `null`.

Not returned in this version: a vendor's answers, evidence files, free-text notes, scores, and any name or email address of a person.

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
| 403 | `api_access_off` | the workspace has no API access |
| 403 | `key_owner_inactive` | the key's creator is no longer an administrator |
| 403 | `workspace_access_denied` | the key has no access to the named workspace |
| 404 | `not_found` | no such record in this workspace |
| 405 | `read_only` | a method other than `GET` |
| 429 | | too many requests; wait for the seconds in `Retry-After` |
| 503 | `unavailable` | try again shortly |

### Limits

120 requests a minute for one key and 300 a minute for one network address.

## Not in this version

Creating or changing anything through the API, webhooks, answers and evidence files, turning API access on automatically from the plan.
