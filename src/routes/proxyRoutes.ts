

import crypto from 'node:crypto';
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
import {
  type DeviceProfileOption,
  visitWithFreshIdentity,
} from '../services/proxy/browserPool.ts';
import { enqueueWorkerVisit } from '../services/proxy/workerQueue.ts';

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

const FORBIDDEN_AD_TARGET_KEYS: readonly string[] = [];

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getRawTargetUrl(body: Record<string, unknown>): string | null {
  const candidates = [
    body.smartlinkUrl,
    body.smartlink_url,
    body.adUrl,
    body.ad_url,
    body.adsterraUrl,
    body.adsterra_url,
    body.targetUrl,
    body.target_url,
    body.url,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim();
    }
  }
  return null;
}

function verifyWorkerKey(providedRaw: string, configuredRaw: string): boolean {
  const a = crypto.createHash('sha256').update(providedRaw.trim()).digest();
  const b = crypto.createHash('sha256').update(configuredRaw.trim()).digest();
  return crypto.timingSafeEqual(a, b);
}

async function probePythonWorker(): Promise<{
  reachable: boolean;
  latencyMs: number | null;
  hasProxyEnv: boolean | null;
  workerKeyConfigured: boolean | null;
  error: string | null;
}> {
  const workerUrl = process.env.PYTHON_WORKER_URL?.trim().replace(/\/$/, '');
  if (!workerUrl) {
    return {
      reachable: false,
      latencyMs: null,
      hasProxyEnv: null,
      workerKeyConfigured: null,
      error: 'PYTHON_WORKER_URL is not configured.',
    };
  }
  const startedAt = Date.now();
  try {
    const res = await fetch(`${workerUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(12_000),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const hasProxyEnv =
      typeof data?.has_proxy_env === 'boolean'
        ? data.has_proxy_env
        : typeof data?.hasProxyConfig === 'boolean'
          ? data.hasProxyConfig
          : null;
    const workerKeyConfigured =
      typeof data?.worker_api_key_configured === 'boolean'
        ? data.worker_api_key_configured
        : typeof data?.workerApiKeyConfigured === 'boolean'
          ? data.workerApiKeyConfigured
          : null;
    if (!res.ok || !data?.ok) {
      return {
        reachable: false,
        latencyMs,
        hasProxyEnv,
        workerKeyConfigured,
        error: `Worker health returned HTTP ${res.status}`,
      };
    }
    return {
      reachable: true,
      latencyMs,
      hasProxyEnv,
      workerKeyConfigured,
      error: null,
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      hasProxyEnv: null,
      workerKeyConfigured: null,
      error: err instanceof Error ? err.message : 'Failed to reach Python Worker.',
    };
  }
}

async function forwardToPythonWorkerVisit(params: {
  workerUrl: string;
  workerApiKey: string;
  targetUrl: string;
  countryCode: string;
}): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}> {
  return enqueueWorkerVisit(`proxy:${params.countryCode}`, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const workerRes = await fetch(`${params.workerUrl}/visit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': params.workerApiKey,
          },
          body: JSON.stringify({
            targetUrl: params.targetUrl,
            countryCode: params.countryCode,
          }),
          signal: AbortSignal.timeout(60_000),
        });

        const workerData = (await workerRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;

        if (
          attempt === 0 &&
          (workerRes.status === 502 || workerRes.status === 503 || workerRes.status === 504)
        ) {
          await fetch(`${params.workerUrl}/health`, { signal: AbortSignal.timeout(10_000) }).catch(
            () => null
          );
          continue;
        }

        return {
          ok: workerRes.ok,
          status: workerRes.status,
          data: workerData,
        };
      } catch (err) {
        if (attempt === 0) {
          await fetch(`${params.workerUrl}/health`, { signal: AbortSignal.timeout(10_000) }).catch(
            () => null
          );
          continue;
        }
        throw err;
      }
    }
    throw new Error('Failed to communicate with the Python Worker server.');
  });
}

export function createProxyRouter(): Router {
  const router = Router();

  router.get('/health', async (req, res) => {
    try {
      const shouldProbeWorker = req.query.probe === 'true' || req.query.checkWorker === 'true';
      const [dbConnected, summary, workerProbe] = await Promise.all([
        checkProxyDbHealth(),
        Promise.resolve(getActiveProxySystemSummary()),
        shouldProbeWorker ? probePythonWorker() : Promise.resolve(null),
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
        pythonWorkerConfigured: Boolean(
          process.env.PYTHON_WORKER_URL?.trim() && process.env.WORKER_API_KEY?.trim()
        ),
        ...(workerProbe ? { pythonWorker: workerProbe } : {}),
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      handleProxyError(res, error, 'Proxy health check failed.');
    }
  });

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
          statement: COMPLIANCE_ATTESTATION,
        },
        quota,
      });
    } catch (error) {
      handleProxyError(res, error, 'Failed to load proxy testing status.');
    }
  });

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

  router.get('/check-proxy', async (req, res) => {
    try {
      const workerUrl = process.env.PYTHON_WORKER_URL?.trim().replace(/\/$/, '');
      const workerApiKey = process.env.WORKER_API_KEY?.trim();

      if (!workerUrl || !workerApiKey) {
        res.status(500).json({
          error: 'Python Worker config missing (PYTHON_WORKER_URL / WORKER_API_KEY).',
        });
        return;
      }

      const providedKey =
        typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key'].trim() !== ''
          ? req.headers['x-api-key']
          : typeof req.query.key === 'string'
            ? req.query.key
            : '';

      if (!providedKey || !verifyWorkerKey(providedKey, workerApiKey)) {
        res.status(401).json({ error: 'Unauthorized: invalid worker key.' });
        return;
      }

      const countryParam = typeof req.query.country === 'string' ? req.query.country : 'US';
      const customTarget =
        typeof req.query.targetUrl === 'string' && req.query.targetUrl.trim() !== ''
          ? req.query.targetUrl.trim()
          : 'https://ipwho.is/';

      if (!isValidHttpUrl(customTarget)) {
        res.status(400).json({ error: 'targetUrl must be a valid http(s) URL.' });
        return;
      }

      const country = normalizeSupportedCountry(countryParam);
      if (!country) {
        res.status(400).json({
          error: `Invalid country. Allowed: ${SUPPORTED_PROXY_COUNTRIES.map((c) => c.code).join(', ')}`,
        });
        return;
      }

      const workerResult = await forwardToPythonWorkerVisit({
        workerUrl,
        workerApiKey,
        targetUrl: customTarget,
        countryCode: country.code,
      });

      if (!workerResult.ok) {
        res.status(workerResult.status).json({
          error: 'Python worker returned an error.',
          workerResponse: workerResult.data,
        });
        return;
      }

      res.json({
        ok: workerResult.data?.status !== 'failed',
        countryRequested: country.code,
        workerResponse: workerResult.data,
      });
    } catch (error) {
      handleProxyError(res, error, 'Failed to check proxy via Python Worker.');
    }
  });

  router.post('/test', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;

      for (const forbiddenKey of FORBIDDEN_AD_TARGET_KEYS) {
        if (body[forbiddenKey] !== undefined && String(body[forbiddenKey]).trim() !== '') {
          res.status(400).json({
            error: `Compliance violation: "${forbiddenKey}" field is prohibited.`,
          });
          return;
        }
      }

      if (body.consentAccepted !== true) {
        res.status(403).json({
          error: 'Explicit user consent (consentAccepted: true) is required.',
        });
        return;
      }

      const country = normalizeSupportedCountry(body.country);
      if (!country) {
        res.status(400).json({
          error: `Unsupported country. Allowed: ${SUPPORTED_PROXY_COUNTRIES.map((c) => c.code).join(', ')}.`,
        });
        return;
      }

      const rateCheck = proxyTestRateLimiter.check(user.uid);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
        res.status(429).json({
          error: `Rate limit exceeded. Please wait ${rateCheck.retryAfterSec}s.`,
          retryAfterSec: rateCheck.retryAfterSec,
        });
        return;
      }

      const budget = getProxyBudgetConfig();
      const quotaBefore = await getUserProxyQuotaStatus(user.uid, budget);
      if (quotaBefore.remainingTestsToday <= 0) {
        res.status(429).json({ error: `Daily limit reached.`, quota: quotaBefore });
        return;
      }
      if (quotaBefore.remainingMonthlyMb <= 0) {
        res.status(429).json({ error: 'Monthly bandwidth cap reached.', quota: quotaBefore });
        return;
      }
      if (quotaBefore.globalMonthlyMbUsed >= quotaBefore.globalMonthlyMbCap) {
        res.status(429).json({ error: 'Global monthly bandwidth cap reached.', quota: quotaBefore });
        return;
      }

      // Obscura / Python Worker-এ ফরওয়ার্ড
      const rawTargetUrl = getRawTargetUrl(body);
      if (rawTargetUrl) {
        if (!isValidHttpUrl(rawTargetUrl)) {
          res.status(400).json({ error: 'Target URL must be a valid http(s) URL.' });
          return;
        }

        const rawEngine = (process.env.VISIT_ENGINE || 'chromium').toLowerCase().trim();
        const rawDevice =
          typeof body.deviceProfile === 'string' ? body.deviceProfile.toLowerCase().trim() : 'mixed';
        const deviceProfile: DeviceProfileOption =
          rawDevice === 'mobile' || rawDevice === 'desktop' ? rawDevice : 'mixed';

        if (rawEngine === 'chromium' || rawEngine === 'obscura' || rawEngine === 'hybrid') {
          const browserRes = await enqueueWorkerVisit(
            `proxy-browser:${country.code}`,
            () => visitWithFreshIdentity(rawTargetUrl, country.code, deviceProfile)
          );

          if (browserRes.status === 'success' || rawEngine === 'chromium' || rawEngine === 'obscura') {
            res.status(browserRes.status === 'success' ? 200 : 502).json({
              ok: browserRes.status === 'success',
              mode: browserRes.engineUsed === 'chromium' ? 'chromium-browser' : 'obscura-browser',
              engineUsed: browserRes.engineUsed,
              fallbackNote: null,
              result: {
                status: browserRes.status,
                error: browserRes.error,
                httpStatus: browserRes.httpStatus,
                latencyMs: browserRes.latencyMs,
                exitIp: browserRes.exitIp,
                countryRequested: country.code,
                deviceLabel: browserRes.deviceLabel,
                finalUrl: browserRes.finalUrl,
                proxy_ip_details: {
                  ip: browserRes.exitIp ?? undefined,
                  country: browserRes.exitCountry || country.code,
                  city: browserRes.exitCity ?? undefined,
                  isp: browserRes.exitIsp ?? undefined,
                },
              },
              quota: quotaBefore,
            });
            return;
          }
        }

        const workerUrl = process.env.PYTHON_WORKER_URL?.trim().replace(/\/$/, '');
        const workerApiKey = process.env.WORKER_API_KEY?.trim();
        if (!workerUrl || !workerApiKey) {
          res.status(500).json({
            error: 'Proxy visit engine config missing (PROXY_HOST/PORT or PYTHON_WORKER_URL).',
          });
          return;
        }

        try {
          const workerResult = await forwardToPythonWorkerVisit({
            workerUrl,
            workerApiKey,
            targetUrl: rawTargetUrl,
            countryCode: country.code,
          });

          if (!workerResult.ok) {
            res.status(workerResult.status).json({
              error:
                (workerResult.data?.detail as string | undefined) ||
                (workerResult.data?.error as string | undefined) ||
                'Python Worker execution failed.',
              workerResponse: workerResult.data,
            });
            return;
          }

          res.json({
            ok: workerResult.data?.status !== 'failed',
            mode: 'python-worker-visit',
            fallbackNote: null,
            result: workerResult.data,
            quota: quotaBefore,
          });
          return;
        } catch {
          res.status(502).json({
            error: 'Failed to communicate with the Python Worker server.',
          });
          return;
        }
      }

      // ফলব্যাক পুরোনো ipwho.is জিও-চেক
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
