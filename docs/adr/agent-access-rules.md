# ADR: rules for AI agents that touch Guardentra

Status: **accepted** (24 Dec 2026), issue #442. The plan the owner read listed these
seven rules, and its step 4 was to record them as a design decision; the owner chose
"Start steps 1 to 4" on the plan's decision card in the project thread on
24 Dec 2026 12:56Z. The owner can still object to any rule; an objection returns
this record to proposed. It sets rules for design and review. It does not
authorize building a public API or an MCP server, creating credentials, or any
change to production, IAM or secrets.

## Context

- Three kinds of agent exist or are expected:
  1. Guardentra's own AI review, which reads vendor answers and, once file
     reading ships (#437), vendor files.
  2. The Claude sessions that build and operate the product
     (`docs/agent-ops/AGENT_TEAM.md`).
  3. Agents run by customers or vendors that would call Guardentra directly. None
     can today: there is no public API, no API key and no MCP server. Only
     signed-in people and vendor portal sessions reach the application.
- Messages between agents travel over the same transport security as every other
  request (`docs/trust/CRYPTOGRAPHY_INVENTORY.md`). The risks specific to agents
  are identity, permission, and text that steers them, not the encryption of
  their messages.

## Decision

Any agent that reads or changes Guardentra data follows these rules.

1. **Own identity.** An agent has its own identity and credentials. It never uses
   a person's password or session. Access is short-lived and bound to one
   organization.
2. **Read and draft, not decide.** An agent may read and prepare drafts. A
   recorded decision on a vendor or an assessment, sending email, deleting, and
   changing settings, members or billing need a person.
3. **Outside text is data.** Anything a vendor wrote or uploaded, and anything
   fetched from outside, is passed to a model as data and never as instructions.
   Model output that reaches a person is tied to its source, as the AI review does
   with quotes.
4. **On the record.** Every agent action is written to the audit journal, marked
   as an agent action and naming the agent and the person or organization it
   acted for.
5. **Limits.** Each organization has request limits, and where a paid model is
   called, spend limits, for agents.
6. **Off switch.** Any agent, key or AI feature can be switched off without a
   deployment.
7. **Standard protocols.** Agent access uses established authorization (OAuth 2.1
   where MCP is offered) over the platform's transport security. No home-made
   encryption or message format between agents.

A change that gives an agent a new capability is reviewed against the OWASP Top 10
for Agentic Applications before it merges.

## Where the rules already hold

| Rule | AI review today | Gap |
|---|---|---|
| 1 | Runs inside the server under the signed-in reviewer's request; no separate agent credential exists | None while no outside agent exists |
| 2 | Produces draft findings; a reviewer accepts or rejects each; the reviewer records the decision | None |
| 3 | Vendor text is passed as JSON data; findings need a quote found in the vendor's words (`docs/AI_EVIDENCE_REVIEW.md`) | File reading needs hidden-instruction test files in the quality gate (#437) |
| 4 | `ai_review.generated` and `ai_review.finding_decided` are journaled | The "AI provenance" slice of #436 completes this |
| 5 | Shared limit per organization on the generate routes | No spend limit, only a request limit |
| 6 | The AI routes stop when the server-side model key is withdrawn | No switch per feature; withdrawing the key is a secrets change (owner gate) |
| 7 | No agent interface exists | Applies when one is built |

## Consequences

- A public API or MCP server for customers' agents is built only on customer
  demand and only on these rules; it needs its own issue, threat review and owner
  decision.
- The build and operations agents stay under the owner gates in `AGENTS.md`
  (production, spend, IAM and secrets, DNS, deletion). A periodic review lists
  what each agent credential can reach and removes what is not needed; its
  detail is kept outside this public repository.
- Rollback: this record can be superseded by a later ADR. It changes no code.
