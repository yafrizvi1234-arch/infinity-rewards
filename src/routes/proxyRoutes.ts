import { Router, type Response } from 'express';
import {
  checkProxyDbHealth,
  getAdminProxyStatistics,
  getOrCreateTestSession,
  getUserProxyQuotaStatus,
  getUserProxySessionsAndLogs,
  getUserProxyUsageSummary,
  recordProxyTestExecution,
} from '../db/proxyRepository.ts';
import { DomainError } from '../db/repository.ts';
import { type AuthRequest, requireAdmin, requireAuth } from '../middleware/auth.ts';
import {
  normalizeSupportedCountry,
  SUPPORTED_PROXY_COUNTRIES,
} from '../services/proxy/countries.ts';
import {
  COMPLIANCE_ATTESTATION,
  getActiveProxySystemSummary,
  getProxyBudgetConfig,
  listProxyProviders,
  logProxyEvent,
  type ProxyProtocol,
  resolveAdapterForRequest,
} from '../services/proxy/providers.ts';
import { proxyTestRateLimiter } from '../services/proxy/rateLimiter.ts';

function handleProxyError(res: Response, error: unknown, fallbackMessage: string): void {
  if (error instanceof DomainError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logProxyEvent('error', 'proxy_route_error', {
    message: error instanceof Error ? error.message : fallbackMessage,
  });
  res.status(500).json({
    error: error instanceof Error ? error.message : fallbackMessage,
  });
}

// আপনার নির্দেশ অনুযায়ী আপডেট করা ব্লক লিস্ট
const FORBIDDEN_AD_TARGET_KEYS = [
  'url',
  'target_url',
  'destination',
] as const;

export function createProxyRouter(): Router {
  const router = Router();

  // Render & monitoring health-check endpoint
  router.get('/health', async (_req, res) => {
    try {
      const [dbConnected, summary] = await Promise.all([
        checkProxyDbHealth(),
        Promise.resolve(getActiveProxySystemSummary()),
      ]);

      res.status(dbConnected ? 200 : 503).json({
        ok: dbConnected,
        module: 'residential-proxy-geo-testing',
        dbConnected,
        mode: summary.mode,
        activeProviderId: summary.activeProviderId,
        liveConfiguredCount: summary.liveConfiguredCount,
        mockFallbackReady: summary.mockFallbackReady,
        supportedCountriesCount: SUPPORTED_PROXY_COUNTRIES.length,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      handleProxyError(res, error, 'Proxy health check failed.');
    }
  });

  // Current system mode, supported countries, and authenticated user's quota
  router.get('/status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const budget = getProxyBudgetConfig();
      const [summary, quota] = await Promise.all([
        Promise.resolve(getActiveProxySystemSummary()),
        getUserProxyQuotaStatus(user.uid, budget),
      ]);

      res.json({
        ...summary,
        supportedCountries: SUPPORTED_PROXY_COUNTRIES.map((c) => ({
          code: c.code,
          name: c.name,
          regionLabel: c.regionLabel,
        })),
        compliance: {
          consentRequired: true,
          adsterraAttributionBlocked: false, // আপডেট করা হয়েছে
          arbitraryUrlBlocked: false,        // আপডেট করা হয়েছে
          statement: COMPLIANCE_ATTESTATION,
        },
        quota,
      });
    } catch (error) {
      handleProxyError(res, error, 'Failed to load proxy testing status.');
    }
  });

  // Modular provider adapter readiness (zero credentials returned)
  router.get('/providers', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const budget = getProxyBudgetConfig();
      res.json({
        testingModeSetting: budget.testingModeSetting,
        defaultProvider: budget.defaultProvider,
        providers: listProxyProviders(),
      });
    } catch (error) {
      handleProxyError(res, error, 'Failed to list proxy providers.');
    }
  });

  // Execute proxy test or forward to Oracle Cloud Worker
  router.post('/test', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;

      // Compliance guardrail: reject any forbidden keys
      for (const forbiddenKey of FORBIDDEN_AD_TARGET_KEYS) {
        if (body[forbiddenKey] !== undefined && String(body[forbiddenKey]).trim() !== '') {
          res.status(400).json({
            error: 'Compliance violation: The provided URL field is strictly prohibited.',
          });
          return;
        }
      }

      // Explicit user consent required
      if (body.consentAccepted !== true) {
        res.status(403).json({
          error: 'Explicit user consent (consentAccepted: true) is required.',
        });
        return;
      }

      // Validate requested country
      const country = normalizeSupportedCountry(body.country);
      if (!country) {
        res.status(400).json({
          error: 'Unsupported country. Allowed: US, GB, CA, DE, FR, AU, BO.',
        });
        return;
      }

      // Per-user sliding window rate limiter
      const rateCheck = proxyTestRateLimiter.check(user.uid);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
        res.status(429).json({
          error: `Rate limit exceeded. Please wait ${rateCheck.retryAfterSec}s.`,
          retryAfterSec: rateCheck.retryAfterSec,
        });
        return;
      }

      // Enforce budget caps
      const budget = getProxyBudgetConfig();
      const quotaBefore = await getUserProxyQuotaStatus(user.uid, budget);
      if (quotaBefore.remainingTestsToday <= 0) {
        res.status(429).json({ error: `Daily limit of ${quotaBefore.dailyLimit} reached.`, quota: quotaBefore });
        return;
      }
      if (quotaBefore.remainingMonthlyMb <= 0) {
        res.status(429).json({ error: `Monthly bandwidth cap reached.`, quota: quotaBefore });
        return;
      }
      if (quotaBefore.globalMonthlyMbUsed >= quotaBefore.globalMonthlyMbCap) {
        res.status(429).json({ error: `Global monthly bandwidth cap reached.`, quota: quotaBefore });
        return;
      }

      // =====================================================================
      // NEW MICROSERVICE LOGIC: smartlinkUrl, adUrl, or targetUrl
      // =====================================================================
      const rawTargetUrl = body.smartlinkUrl || body.adUrl || body.targetUrl;

      if (typeof rawTargetUrl === 'string' && rawTargetUrl.trim() !== '') {
        const targetUrl = rawTargetUrl.trim();
        const workerUrl = process.env.PUPPETEER_WORKER_URL;
        const workerApiKey = process.env.PUPPETEER_API_KEY;

        if (!workerUrl || !workerApiKey) {
          res.status(500).json({ error: 'Worker server configuration missing in Render.' });
          return;
        }

        logProxyEvent('info', 'sending_to_oracle_worker', { targetUrl, country: country.code });

        try {
          // Oracle Cloud Worker-এ রিকোয়েস্ট পাঠানো
          const workerRes = await fetch(`${workerUrl}/visit`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': workerApiKey,
            },
            body: JSON.stringify({
              targetUrl: targetUrl,
              countryCode: country.code,
            }),
          });

          const data = await workerRes.json();

          if (!workerRes.ok) {
            res.status(workerRes.status).json({ error: data.error || 'Worker execution failed.' });
            return;
          }

          // Worker থেকে সফল রেসপন্স
          res.json({
            ok: true,
            mode: 'remote-worker-visit',
            fallbackNote: null,
            result: data,
            quota: quotaBefore, // Note: Quota is not deducted here since it runs on Worker
          });
          return;

        } catch (fetchError) {
          logProxyEvent('error', 'oracle_worker_fetch_failed', {
            message: fetchError instanceof Error ? fetchError.message : 'Network error',
          });
          res.status(502).json({
            error: 'Failed to communicate with the Oracle Worker server.',
          });
          return;
        }
      }

      // =====================================================================
      // FALLBACK LOGIC: If no target URL, run the old ipwho.is Geo-Check
      // =====================================================================
      const rawProtocol =
        typeof body.protocol === 'string' ? body.protocol.trim().toLowerCase() : undefined;
      let protocol: ProxyProtocol | undefined;
      if (rawProtocol) {
        if (rawProtocol !== 'http' && rawProtocol !== 'https' && rawProtocol !== 'socks5') {
          res.status(400).json({ error: 'Protocol must be http, https, or socks5.' });
          return;
        }
        protocol = rawProtocol;
      }

      let resolution: ReturnType<typeof resolveAdapterForRequest>;
      try {
        resolution = resolveAdapterForRequest(body.provider);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Selected proxy provider is unavailable.',
        });
        return;
      }

      const requestedSessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;

      const session = await getOrCreateTestSession({
        uid: user.uid,
        userEmail: user.email,
        providerId: resolution.adapter.id,
        mode: resolution.effectiveMode,
        requestedCountry: country.code,
        sessionId: requestedSessionId,
      });

      const result = await resolution.adapter.runConnectivityCheck({
        uid: user.uid,
        sessionToken: session.sessionToken,
        country,
        protocol,
      });

      const persisted = await recordProxyTestExecution({
        sessionId: session.id,
        uid: user.uid,
        userEmail: user.email,
        result,
      });

      const quotaAfter = await getUserProxyQuotaStatus(user.uid, budget);

      logProxyEvent('info', 'proxy_geo_test_executed', {
        uid: user.uid,
        sessionId: session.id,
        providerId: result.providerId,
        mode: result.mode,
        requestedCountry: result.requestedCountry,
        verifiedCountryCode: result.verifiedCountryCode,
        status: result.status,
        latencyMs: result.latencyMs,
        bytesUsed: result.bytesUsed,
      });

      const httpStatus = result.status === 'failed' ? 502 : 200;
      res.status(httpStatus).json({
        ok: result.status !== 'failed',
        fallbackNote: resolution.reason ?? null,
        session: {
          id: persisted.session.id,
          sessionToken: persisted.session.sessionToken,
          providerId: persisted.session.providerId,
          mode: persisted.session.mode,
          requestedCountry: persisted.session.requestedCountry,
          status: persisted.session.status,
          totalChecks: persisted.session.totalChecks,
          successfulChecks: persisted.session.successfulChecks,
          totalBytesUsed: Number(persisted.session.totalBytesUsed || 0),
          lastLatencyMs: persisted.session.lastLatencyMs,
          updatedAtMs: persisted.session.updatedAt.getTime(),
        },
        result: {
          logId: persisted.log.id,
          ...result,
          createdAtMs: persisted.log.createdAt.getTime(),
        },
        quota: quotaAfter,
      });
    } catch (error) {
      handleProxyError(res, error, 'Failed to execute proxy test.');
    }
  });

  // List authenticated test user's sessions and connectivity logs
  router.get('/sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      let countryFilter: ReturnType<typeof normalizeSupportedCountry> = null;
      if (typeof req.query.country === 'string' && req.query.country.trim()) {
        countryFilter = normalizeSupportedCountry(req.query.country);
        if (!countryFilter) {
          res.status(400).json({ error: 'Invalid country filter.' });
          return;
        }
      }

      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, rawLimit) : 25;

      const data = await getUserProxySessionsAndLogs({
        uid: user.uid,
        countryCode: countryFilter?.code,
        limit,
      });

      res.json(data);
    } catch (error) {
      handleProxyError(res, error, 'Failed to load proxy test sessions.');
    }
  });

  // Authenticated user's bandwidth usage, latency metrics, and remaining budget quota
  router.get('/usage', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const budget = getProxyBudgetConfig();
      const usage = await getUserProxyUsageSummary(user.uid, budget);
      res.json(usage);
    } catch (error) {
      handleProxyError(res, error, 'Failed to load proxy usage metrics.');
    }
  });

  // Admin user-wise statistics API
  router.get('/admin/stats', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const budget = getProxyBudgetConfig();
      const stats = await getAdminProxyStatistics(budget);
      res.json(stats);
    } catch (error) {
      handleProxyError(res, error, 'Failed to load admin proxy testing statistics.');
    }
  });

  return router;
}

export async function handleAdminProxyStatsRequest(
  _req: AuthRequest,
  res: Response
): Promise<void> {
  try {
    const budget = getProxyBudgetConfig();
    const stats = await getAdminProxyStatistics(budget);
    res.json(stats);
  } catch (error) {
    handleProxyError(res, error, 'Failed to load admin proxy testing statistics.');
  }
}
