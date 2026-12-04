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
// NEW: stealth browser-based smartlink visit
import { visitWithFreshIdentity } from '../services/proxy/browserPool.ts';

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

// NOTE: smartlinkUrl / smartlink_url have been intentionally removed from this list
// so that the /test route can forward a smartlink URL to the browser pool.
const FORBIDDEN_AD_TARGET_KEYS = [
    'url',
  'targetUrl',
  'target_url',
  'destination',
] as const;

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function createProxyRouter(): Router {
  const router = Router();

  // Render & monitoring health-check endpoint (no secrets exposed)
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
          adsterraAttributionBlocked: false,
          arbitraryUrlBlocked: false,
          smartlinkVisitEnabled: true,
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

  // Execute compliant Residential IP connectivity & geolocation verification test
  // Also supports a browser-based smartlink visit via `smartlinkUrl`.
  router.post('/test', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;

      // Compliance guardrail: reject custom/ad keys still in the forbidden list.
      for (const forbiddenKey of FORBIDDEN_AD_TARGET_KEYS) {
        if (body[forbiddenKey] !== undefined && String(body[forbiddenKey]).trim() !== '') {
          res.status(400).json({
            error:
              'Compliance violation: Arbitrary custom target URLs are strictly prohibited via this field. Use smartlinkUrl for a smartlink visit.',
          });
          return;
        }
      }

      // Explicit user consent required
      if (body.consentAccepted !== true) {
        res.status(403).json({
          error:
            'Explicit user consent (consentAccepted: true) is required before running a proxy connectivity check.',
        });
        return;
      }

      // Validate requested country against the 7 supported countries
      const country = normalizeSupportedCountry(body.country);
      if (!country) {
        res.status(400).json({
          error:
            'Unsupported country. Allowed countries: USA (US), UK (GB), Canada (CA), Germany (DE), France (FR), Australia (AU), Bolivia (BO).',
        });
        return;
      }

      // Per-user sliding window rate limiter
      const rateCheck = proxyTestRateLimiter.check(user.uid);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
        res.status(429).json({
          error: `Rate limit exceeded. Please wait ${rateCheck.retryAfterSec}s before starting another geo-test.`,
          retryAfterSec: rateCheck.retryAfterSec,
        });
        return;
      }

      // Enforce per-user daily, per-user monthly MB, and global monthly MB caps
      const budget = getProxyBudgetConfig();
      const quotaBefore = await getUserProxyQuotaStatus(user.uid, budget);
      if (quotaBefore.remainingTestsToday <= 0) {
        res.status(429).json({
          error: `Daily limit of ${quotaBefore.dailyLimit} proxy connectivity checks reached for your account.`,
          quota: quotaBefore,
        });
        return;
      }
      if (quotaBefore.remainingMonthlyMb <= 0) {
        res.status(429).json({
          error: `Monthly user bandwidth cap (${quotaBefore.monthlyMbLimit} MB) reached.`,
          quota: quotaBefore,
        });
        return;
      }
      if (quotaBefore.globalMonthlyMbUsed >= quotaBefore.globalMonthlyMbCap) {
        res.status(429).json({
          error: `Global monthly testing bandwidth cap (${quotaBefore.globalMonthlyMbCap} MB) reached to protect budget.`,
          quota: quotaBefore,
        });
        return;
      }

      // ────────────────────────────────────────────────────────────────
      // NEW BRANCH: browser-based smartlink visit (Puppeteer + proxy)
      // ────────────────────────────────────────────────────────────────
      if (typeof body.smartlinkUrl === 'string' && body.smartlinkUrl.trim() !== '') {
        const targetUrl = body.smartlinkUrl.trim();

        if (!isHttpUrl(targetUrl)) {
          res.status(400).json({
            error: 'smartlinkUrl must be a valid http(s) URL.',
          });
          return;
        }

        let browserResult;
        try {
          browserResult = await visitWithFreshIdentity(targetUrl, country.code);
        } catch (err) {
          logProxyEvent('error', 'smartlink_visit_failed', {
            uid: user.uid,
            targetUrl,
            message: err instanceof Error ? err.message : 'unknown_error',
          });
          res.status(502).json({
            error:
              err instanceof Error
                ? `Smartlink visit failed: ${err.message}`
                : 'Smartlink visit failed.',
          });
          return;
        }

        const quotaAfter = await getUserProxyQuotaStatus(user.uid, budget);

        logProxyEvent('info', 'smartlink_visit_executed', {
          uid: user.uid,
          targetUrl,
          countryCode: country.code,
          status: browserResult.status,
          exitIp: browserResult.exitIp,
          latencyMs: browserResult.latencyMs,
        });

        const httpStatus = browserResult.status === 'failed' ? 502 : 200;
        res.status(httpStatus).json({
          ok: browserResult.status !== 'failed',
          mode: 'smartlink-visit',
          fallbackNote: null,
          result: browserResult,
          quota: quotaAfter,
        });
        return;
      }

      // Validate optional protocol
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

      // Resolve modular provider adapter (auto falls back to Mock Testing Mode if unconfigured)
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

      // Create or verify isolated test session for this test user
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
      handleProxyError(res, error, 'Failed to execute proxy geo-connectivity test.');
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

  // Admin user-wise statistics API (also exposed under /api/admin/proxy/stats)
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
