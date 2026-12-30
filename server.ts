// Guardentra Main Server - Deployment Revision 2026-04-29-1952-v3
// MUST stay first: route modules read process.env at import time, and ESM evaluates
// imports before any statement below them. See server/loadEnv.ts.
import "./server/loadEnv.ts";
import express from "express";
import path from "path";
import type { Server } from "http";

import aiRoutes from "./server/routes/ai.ts";
import stripeRoutes from "./server/routes/stripe.ts";
import standardCheckRoutes from "./server/routes/standardCheck.ts";
import notifyRoutes from "./server/routes/notify.ts";
import portalRoutes from "./server/routes/portal.ts";
import brandingRoutes from "./server/routes/branding.ts";
import orgEvidenceRoutes from "./server/routes/orgEvidence.ts";
import { createPartnerRouter } from "./server/routes/partner.ts";
import auditRoutes from "./server/routes/audit.ts";
import scannerRoutes from "./server/routes/scanner.ts";
import { createClientErrorRouter } from "./server/routes/clientErrors.ts";
import { createSupportRouter, liveVerifyCaller, supportChatEnabled } from "./server/routes/support.ts";
import { createFirestoreSupportStore } from "./server/lib/supportNotes.ts";
import { createPhoneNotesRouter, supportPhoneEnabled } from "./server/routes/phoneNotes.ts";
import { createGeminiSupportModel } from "./server/lib/supportAssistant.ts";
import { assertEvidenceScannerRuntimeConfig } from "./server/lib/malwareScanner/types.ts";
import { assertAdminRuntimeConfig } from "./server/lib/adminConfig.ts";
import { ensureAdmin, requireFirebaseAuth } from "./server/middleware/requireFirebaseAuth.ts";
import { startAuditWorker } from "./server/lib/audit/worker.ts";
import { startAuditTamperCheck } from "./server/lib/audit/tamperCheck.ts";
import { assertAuditRuntimeConfig, closeAuditPool } from "./server/lib/audit/pool.ts";
import { assertDeploymentRegionConfig, deploymentRegionHealth } from "./server/lib/deploymentRegion.ts";
import { startAssessmentReminderWorker } from "./server/lib/reminders/worker.ts";
import { startAssessmentStatusMailWorker } from "./server/lib/reminders/statusMail.ts";
import { startVendorReviewReminderWorker } from "./server/lib/reminders/reviewDue.ts";
import { startVendorSignalsWorker } from "./server/lib/vendorSignals/worker.ts";
import { startWeeklySummaryWorker } from "./server/lib/reminders/weeklySummary.ts";
import { buildReleaseIdentity } from "./server/lib/releaseIdentity.ts";
import { resolveListenHost } from "./server/lib/listenHost.ts";
import { aiReviewFilesEnabled } from "./server/lib/aiFileReviewQuota.ts";
import { proveParserLimitBeforeListen } from "./server/lib/aiReviewFileReader.ts";
import { apiNotFound, applyEdgeSecurity } from "./server/middleware/edgeSecurity.ts";
import { mountSpaStatic } from "./server/lib/spaStatic.ts";
import { configureSharedRateLimitStore } from "./server/middleware/rateLimit.ts";
import { createFirestoreRateLimitStore, sharedRateLimitStoreEnabled } from "./server/lib/sharedRateLimitStore.ts";
import { getAdminDb } from "./server/lib/adminDb.ts";
import { getApps } from "firebase-admin/app";

/** Cloud Run / Firebase App Hosting: always prefer process.env.PORT, fallback 8080. */
export function resolvePort(): number {
  return parseInt(String(process.env.PORT || 8080), 10);
}

export async function createApp() {
  assertEvidenceScannerRuntimeConfig(process.env);
  assertAdminRuntimeConfig(process.env);
  assertAuditRuntimeConfig(process.env);
  assertDeploymentRegionConfig(process.env);
  const app = express();
  const appEnv = process.env.APP_ENV || process.env.NODE_ENV || "development";

  console.log(`[BOOT] Creating app...`);
  console.log(`[BOOT] APP_ENV: ${appEnv}`);
  console.log(`[BOOT] NODE_ENV: ${process.env.NODE_ENV}`);
  console.log(`[BOOT] GEMINI_API_KEY set: ${Boolean(process.env.GEMINI_API_KEY)}`);

  // Behind Google Front End / App Hosting the socket peer is the proxy, so without this
  // req.ip is the same for every visitor and the IP-keyed portal limiters
  // (20 sessions/min) become one global bucket shared by all vendors.
  // Hop count is environment-specific — verify req.ip in staging before relying on it.
  app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));

  // #436 B12: AI and email limits counted once for all server processes. Off unless
  // RATE_LIMIT_SHARED_STORE=firestore; a store failure falls back to per-process counting.
  const sharedLimits = sharedRateLimitStoreEnabled(process.env);
  configureSharedRateLimitStore(
    sharedLimits
      ? createFirestoreRateLimitStore(() => {
          if (getApps().length === 0) ensureAdmin();
          return getAdminDb();
        })
      : null,
  );
  console.log(`[BOOT] Shared rate limits: ${sharedLimits ? "firestore" : "off (per process)"}`);

  // Security headers, /api CORS allowlist and security.txt (#219). Must precede all routes.
  applyEdgeSecurity(app);

  // Stripe webhook requires raw body for signature verification
  app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));

  // Browser error reports. Open on purpose (sign-in page, public pages and the
  // vendor portal report too). Mounted before the global JSON parser so its own
  // rate limit runs before any body is read, with its own 8 KB body cap.
  app.use("/api/client-errors", createClientErrorRouter());

  // AI support chat and the team's inbox of saved conversations (#531). Open to
  // visitors, so like the error reports it is mounted before the global JSON
  // parser with its own limits and body cap. 404 unless SUPPORT_CHAT_ENABLED=true.
  app.use(
    "/api/support",
    createSupportRouter({
      store: createFirestoreSupportStore(() => {
        if (getApps().length === 0) ensureAdmin();
        return getAdminDb();
      }),
      model: supportChatEnabled(process.env) ? createGeminiSupportModel(process.env) : null,
      verifyCaller: liveVerifyCaller,
    }),
  );
  console.log(`[BOOT] Support chat: ${supportChatEnabled(process.env) ? "on" : "off"}`);

  // Notes of support calls from the AI phone assistant (#547). The phone
  // service signs each push, so like the payment webhook this is mounted before
  // the global JSON parser and checks the signature over the raw body.
  // 404 unless SUPPORT_PHONE_ENABLED=true and RETELL_WEBHOOK_KEY is set.
  app.use(
    "/api/phone-notes",
    createPhoneNotesRouter({
      store: createFirestoreSupportStore(() => {
        if (getApps().length === 0) ensureAdmin();
        return getAdminDb();
      }),
    }),
  );
  console.log(
    `[BOOT] Phone call notes: ${supportPhoneEnabled(process.env) && process.env.RETELL_WEBHOOK_KEY ? "on" : "off"}`,
  );

  // A workspace's own questionnaires (#528) can hold more text than the usual 100 KB
  // request: the save gets a larger cap, the handler checks the total itself.
  app.use("/api/org/questionnaires", express.json({ limit: "512kb" }));

  app.use(express.json());

  // API routes FIRST
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      message: "Guardentra API is online.",
      release: buildReleaseIdentity(process.env),
      ...deploymentRegionHealth(process.env),
    });
  });

  app.use("/api/ai", requireFirebaseAuth, aiRoutes);
  app.use("/api/standard-check", requireFirebaseAuth, standardCheckRoutes);
  app.use("/api/notify", requireFirebaseAuth, notifyRoutes);
  app.use("/api/audit", requireFirebaseAuth, auditRoutes);
  app.use("/api/stripe", stripeRoutes);
  // Intentionally NOT behind requireFirebaseAuth — this endpoint is what mints the
  // vendor portal's session, so requiring one would be circular. It rate-limits and
  // verifies the assessment is open itself. See server/routes/portal.ts.
  app.use("/api/portal", portalRoutes);
  app.use("/api/org", orgEvidenceRoutes);
  // Partner (MSP) links and memberships. Verifies the ID token itself; answers 404
  // while PARTNER_WORKSPACES_ENABLED is not "true".
  app.use("/api/partner", createPartnerRouter());
  // Public company-logo images shown to vendors (#359); serves only PNGs this server encoded.
  app.use("/api/branding", brandingRoutes);
  // Internal malware scanner (shared secret). Not behind Firebase Auth —
  // Eventarc/PubSub and post-validate enqueue use EVIDENCE_SCANNER_SECRET.
  app.use("/api/internal", scannerRoutes);
  // Unknown /api paths must not fall through to the SPA shell (HTML 200).
  app.use("/api", apiNotFound);

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    mountSpaStatic(app, path.join(process.cwd(), "dist"));
  }

  return app;
}

export async function startServer(): Promise<Server> {
  const app = await createApp();
  const PORT = resolvePort();

  console.log(`[BOOT] process.env.PORT: ${process.env.PORT}`);
  console.log(`[BOOT] Resolved PORT to listen: ${PORT}`);
  const host = resolveListenHost();
  console.log(`[BOOT] Binding host: ${host}`);

  // Where the AI review may read uploaded files (#437), prove the parser's memory limit before
  // listening, while the instance still has its start-up CPU. The log of every start then says
  // whether files can be read on this platform. The wait is capped.
  if (aiReviewFilesEnabled()) await proveParserLimitBeforeListen();

  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(PORT, host, () => {
      console.log(`Server running on http://${host}:${PORT}`);
      startAuditWorker();
      startAuditTamperCheck();
      startAssessmentReminderWorker();
      startAssessmentStatusMailWorker();
      startVendorReviewReminderWorker();
      startVendorSignalsWorker();
      startWeeklySummaryWorker();
      resolve(server);
    });
    server.on("error", reject);
    const shutdown = () => {
      void closeAuditPool();
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  });
}

// Allow tests to import createApp/startServer without auto-listen
if (process.env.SKIP_LISTEN !== "1") {
  startServer().catch((err) => {
    console.error("[FATAL STARTUP ERROR] server failed to start:", err);
    process.exit(1);
  });
}
