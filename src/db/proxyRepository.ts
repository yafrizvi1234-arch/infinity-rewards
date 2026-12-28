import crypto from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { DomainError } from './repository.ts';
import { proxyConnectivityLogs, proxyTestSessions } from './schema.ts';
import type { SupportedProxyCountryCode } from '../services/proxy/countries.ts';
import type {
  ProxyBudgetConfig,
  ProxyConnectivityCheckOutput,
  ProxyExecutionMode,
  ProxyProviderId,
} from '../services/proxy/providers.ts';

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function startOfUtcMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function checkProxyDbHealth(): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch (err) {
    console.error('Proxy DB health probe failed:', err);
    return false;
  }
}

export interface UserProxyQuotaStatus {
  testsToday: number;
  dailyLimit: number;
  remainingTestsToday: number;
  monthlyBytesUsed: number;
  monthlyMbUsed: number;
  monthlyMbLimit: number;
  remainingMonthlyMb: number;
  globalMonthlyBytesUsed: number;
  globalMonthlyMbUsed: number;
  globalMonthlyMbCap: number;
}

export async function getUserProxyQuotaStatus(
  uid: string,
  budget: ProxyBudgetConfig
): Promise<UserProxyQuotaStatus> {
  const dayStart = startOfUtcDay();
  const monthStart = startOfUtcMonth();

  const [dailyRows, userMonthRows, globalMonthRows] = await Promise.all([
    db
      .select({
        count: sql<number>`count(*)::int`,
      })
      .from(proxyConnectivityLogs)
      .where(and(eq(proxyConnectivityLogs.uid, uid), gte(proxyConnectivityLogs.createdAt, dayStart))),
    db
      .select({
        bytes: sql<number>`coalesce(sum(${proxyConnectivityLogs.bytesUsed}), 0)::bigint`,
      })
      .from(proxyConnectivityLogs)
      .where(
        and(eq(proxyConnectivityLogs.uid, uid), gte(proxyConnectivityLogs.createdAt, monthStart))
      ),
    db
      .select({
        bytes: sql<number>`coalesce(sum(${proxyConnectivityLogs.bytesUsed}), 0)::bigint`,
      })
      .from(proxyConnectivityLogs)
      .where(gte(proxyConnectivityLogs.createdAt, monthStart)),
  ]);

  const testsToday = Number(dailyRows[0]?.count ?? 0);
  const monthlyBytesUsed = Number(userMonthRows[0]?.bytes ?? 0);
  const globalMonthlyBytesUsed = Number(globalMonthRows[0]?.bytes ?? 0);
  const monthlyMbUsed = Number((monthlyBytesUsed / (1024 * 1024)).toFixed(4));
  const globalMonthlyMbUsed = Number((globalMonthlyBytesUsed / (1024 * 1024)).toFixed(4));

  return {
    testsToday,
    dailyLimit: budget.maxTestsPerUserDay,
    remainingTestsToday: Math.max(0, budget.maxTestsPerUserDay - testsToday),
    monthlyBytesUsed,
    monthlyMbUsed,
    monthlyMbLimit: budget.maxMbPerUserMonth,
    remainingMonthlyMb: Math.max(0, Number((budget.maxMbPerUserMonth - monthlyMbUsed).toFixed(4))),
    globalMonthlyBytesUsed,
    globalMonthlyMbUsed,
    globalMonthlyMbCap: budget.globalMonthlyMbCap,
  };
}

export async function getOrCreateTestSession(params: {
  uid: string;
  userEmail: string;
  providerId: ProxyProviderId;
  mode: ProxyExecutionMode;
  requestedCountry: SupportedProxyCountryCode;
  sessionId?: string;
}) {
  const now = new Date();

  if (params.sessionId) {
    const existing = await db
      .select()
      .from(proxyTestSessions)
      .where(eq(proxyTestSessions.id, params.sessionId))
      .limit(1);

    if (existing.length === 0) {
      throw new DomainError('Proxy test session not found.', 404);
    }
    if (existing[0].uid !== params.uid) {
      throw new DomainError('You can only run tests inside your own session.', 403);
    }
    return existing[0];
  }

  const id = crypto.randomUUID();
  const sessionToken = `pxs_${crypto.randomBytes(12).toString('hex')}`;

  const [created] = await db
    .insert(proxyTestSessions)
    .values({
      id,
      uid: params.uid,
      userEmail: params.userEmail.slice(0, 120),
      sessionToken,
      providerId: params.providerId,
      mode: params.mode,
      requestedCountry: params.requestedCountry,
      consentAccepted: true,
      consentTimestamp: now,
      status: 'active',
      totalChecks: 0,
      successfulChecks: 0,
      totalBytesUsed: 0,
      lastLatencyMs: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created;
}

export async function recordProxyTestExecution(params: {
  sessionId: string;
  uid: string;
  userEmail: string;
  result: ProxyConnectivityCheckOutput;
}) {
  const logId = crypto.randomUUID();
  const now = new Date();
  const isSuccess = params.result.status === 'connected';

  return db.transaction(async (tx) => {
    const sessionRows = await tx
      .select()
      .from(proxyTestSessions)
      .where(and(eq(proxyTestSessions.id, params.sessionId), eq(proxyTestSessions.uid, params.uid)))
      .limit(1);

    if (sessionRows.length === 0) {
      throw new DomainError('Proxy test session not found.', 404);
    }

    const currentSession = sessionRows[0];

    const [insertedLog] = await tx
      .insert(proxyConnectivityLogs)
      .values({
        id: logId,
        sessionId: params.sessionId,
        uid: params.uid,
        userEmail: params.userEmail.slice(0, 120),
        providerId: params.result.providerId,
        mode: params.result.mode,
        requestedCountry: params.result.requestedCountry,
        verifiedCountryCode: params.result.verifiedCountryCode,
        verifiedCountryName: params.result.verifiedCountryName,
        city: params.result.city,
        exitIp: params.result.exitIp,
        isp: params.result.isp,
        asn: params.result.asn,
        countryMatched: params.result.countryMatched,
        status: params.result.status,
        latencyMs: params.result.latencyMs,
        bytesUsed: params.result.bytesUsed,
        errorMessage: params.result.errorMessage,
        complianceNote: params.result.complianceNote,
        createdAt: now,
      })
      .returning();

    const [updatedSession] = await tx
      .update(proxyTestSessions)
      .set({
        providerId: params.result.providerId,
        mode: params.result.mode,
        requestedCountry: params.result.requestedCountry,
        status: isSuccess ? 'completed' : params.result.status === 'failed' ? 'failed' : 'active',
        totalChecks: currentSession.totalChecks + 1,
        successfulChecks: currentSession.successfulChecks + (isSuccess ? 1 : 0),
        totalBytesUsed: Number(currentSession.totalBytesUsed || 0) + params.result.bytesUsed,
        lastLatencyMs: params.result.latencyMs,
        updatedAt: now,
      })
      .where(eq(proxyTestSessions.id, params.sessionId))
      .returning();

    return { session: updatedSession, log: insertedLog };
  });
}

export async function getUserProxySessionsAndLogs(params: {
  uid: string;
  countryCode?: SupportedProxyCountryCode;
  limit?: number;
}) {
  const safeLimit = Math.min(100, Math.max(1, params.limit ?? 25));

  const sessionCondition = params.countryCode
    ? and(
        eq(proxyTestSessions.uid, params.uid),
        eq(proxyTestSessions.requestedCountry, params.countryCode)
      )
    : eq(proxyTestSessions.uid, params.uid);

  const logCondition = params.countryCode
    ? and(
        eq(proxyConnectivityLogs.uid, params.uid),
        eq(proxyConnectivityLogs.requestedCountry, params.countryCode)
      )
    : eq(proxyConnectivityLogs.uid, params.uid);

  const [sessions, logs] = await Promise.all([
    db
      .select()
      .from(proxyTestSessions)
      .where(sessionCondition)
      .orderBy(desc(proxyTestSessions.updatedAt))
      .limit(safeLimit),
    db
      .select()
      .from(proxyConnectivityLogs)
      .where(logCondition)
      .orderBy(desc(proxyConnectivityLogs.createdAt))
      .limit(safeLimit),
  ]);

  return {
    sessions: sessions.map((s) => ({
      id: s.id,
      sessionToken: s.sessionToken,
      providerId: s.providerId,
      mode: s.mode,
      requestedCountry: s.requestedCountry,
      consentAccepted: s.consentAccepted,
      consentTimestampMs: s.consentTimestamp.getTime(),
      status: s.status,
      totalChecks: s.totalChecks,
      successfulChecks: s.successfulChecks,
      totalBytesUsed: Number(s.totalBytesUsed || 0),
      lastLatencyMs: s.lastLatencyMs,
      createdAtMs: s.createdAt.getTime(),
      updatedAtMs: s.updatedAt.getTime(),
    })),
    logs: logs.map((l) => ({
      id: l.id,
      sessionId: l.sessionId,
      providerId: l.providerId,
      mode: l.mode,
      requestedCountry: l.requestedCountry,
      verifiedCountryCode: l.verifiedCountryCode,
      verifiedCountryName: l.verifiedCountryName,
      city: l.city,
      exitIp: l.exitIp,
      isp: l.isp,
      asn: l.asn,
      countryMatched: l.countryMatched,
      status: l.status,
      latencyMs: l.latencyMs,
      bytesUsed: l.bytesUsed,
      errorMessage: l.errorMessage,
      complianceNote: l.complianceNote,
      createdAtMs: l.createdAt.getTime(),
    })),
  };
}

export async function getUserProxyUsageSummary(uid: string, budget: ProxyBudgetConfig) {
  const [quota, allUserLogs] = await Promise.all([
    getUserProxyQuotaStatus(uid, budget),
    db
      .select()
      .from(proxyConnectivityLogs)
      .where(eq(proxyConnectivityLogs.uid, uid))
      .orderBy(desc(proxyConnectivityLogs.createdAt))
      .limit(500),
  ]);

  let totalTests = 0;
  let connectedCount = 0;
  let mismatchCount = 0;
  let failedCount = 0;
  let totalBytes = 0;
  let totalLatency = 0;
  let latencyCount = 0;

  const byCountry = new Map<
    string,
    { country: string; tests: number; connected: number; bytesUsed: number; avgLatencyMs: number; _latSum: number }
  >();

  for (const row of allUserLogs) {
    totalTests += 1;
    totalBytes += row.bytesUsed;
    if (row.status === 'connected') connectedCount += 1;
    else if (row.status === 'country_mismatch') mismatchCount += 1;
    else failedCount += 1;

    if (row.latencyMs > 0) {
      totalLatency += row.latencyMs;
      latencyCount += 1;
    }

    const entry = byCountry.get(row.requestedCountry) ?? {
      country: row.requestedCountry,
      tests: 0,
      connected: 0,
      bytesUsed: 0,
      avgLatencyMs: 0,
      _latSum: 0,
    };
    entry.tests += 1;
    if (row.status === 'connected') entry.connected += 1;
    entry.bytesUsed += row.bytesUsed;
    entry._latSum += row.latencyMs;
    entry.avgLatencyMs = entry.tests > 0 ? Math.round(entry._latSum / entry.tests) : 0;
    byCountry.set(row.requestedCountry, entry);
  }

  return {
    quota,
    totals: {
      totalTests,
      connectedCount,
      mismatchCount,
      failedCount,
      successRatePct: totalTests > 0 ? Number(((connectedCount / totalTests) * 100).toFixed(1)) : 0,
      totalBytesUsed: totalBytes,
      totalMbUsed: Number((totalBytes / (1024 * 1024)).toFixed(4)),
      avgLatencyMs: latencyCount > 0 ? Math.round(totalLatency / latencyCount) : 0,
    },
    byCountry: Array.from(byCountry.values()).map(({ _latSum: _ignored, ...rest }) => rest),
  };
}

export async function getAdminProxyStatistics(budget: ProxyBudgetConfig) {
  const monthStart = startOfUtcMonth();

  const [sessionCountRows, logRows, monthGlobalRows] = await Promise.all([
    db
      .select({
        uid: proxyTestSessions.uid,
        sessionCount: sql<number>`count(*)::int`,
      })
      .from(proxyTestSessions)
      .groupBy(proxyTestSessions.uid),
    db
      .select()
      .from(proxyConnectivityLogs)
      .orderBy(desc(proxyConnectivityLogs.createdAt))
      .limit(2000),
    db
      .select({
        bytes: sql<number>`coalesce(sum(${proxyConnectivityLogs.bytesUsed}), 0)::bigint`,
      })
      .from(proxyConnectivityLogs)
      .where(gte(proxyConnectivityLogs.createdAt, monthStart)),
  ]);

  const sessionCountsByUid = new Map<string, number>();
  for (const s of sessionCountRows) {
    sessionCountsByUid.set(s.uid, Number(s.sessionCount || 0));
  }

  const userStatsMap = new Map<
    string,
    {
      uid: string;
      userEmail: string;
      sessionCount: number;
      totalTests: number;
      connectedTests: number;
      failedTests: number;
      mismatchTests: number;
      totalBytesUsed: number;
      avgLatencyMs: number;
      countriesTested: Set<string>;
      lastMode: string;
      lastProviderId: string;
      lastTestedAtMs: number;
      _latSum: number;
    }
  >();

  const countryStatsMap = new Map<
    string,
    {
      country: string;
      totalTests: number;
      connectedTests: number;
      totalBytesUsed: number;
      avgLatencyMs: number;
      _latSum: number;
    }
  >();

  let totalConnected = 0;
  let totalBytesAllTime = 0;

  for (const row of logRows) {
    totalBytesAllTime += row.bytesUsed;
    if (row.status === 'connected') totalConnected += 1;

    const u = userStatsMap.get(row.uid) ?? {
      uid: row.uid,
      userEmail: row.userEmail,
      sessionCount: sessionCountsByUid.get(row.uid) ?? 0,
      totalTests: 0,
      connectedTests: 0,
      failedTests: 0,
      mismatchTests: 0,
      totalBytesUsed: 0,
      avgLatencyMs: 0,
      countriesTested: new Set<string>(),
      lastMode: row.mode,
      lastProviderId: row.providerId,
      lastTestedAtMs: row.createdAt.getTime(),
      _latSum: 0,
    };

    u.totalTests += 1;
    if (row.status === 'connected') u.connectedTests += 1;
    else if (row.status === 'country_mismatch') u.mismatchTests += 1;
    else u.failedTests += 1;

    u.totalBytesUsed += row.bytesUsed;
    u._latSum += row.latencyMs;
    u.avgLatencyMs = Math.round(u._latSum / u.totalTests);
    u.countriesTested.add(row.requestedCountry);
    if (row.createdAt.getTime() > u.lastTestedAtMs) {
      u.lastTestedAtMs = row.createdAt.getTime();
      u.lastMode = row.mode;
      u.lastProviderId = row.providerId;
    }
    userStatsMap.set(row.uid, u);

    const c = countryStatsMap.get(row.requestedCountry) ?? {
      country: row.requestedCountry,
      totalTests: 0,
      connectedTests: 0,
      totalBytesUsed: 0,
      avgLatencyMs: 0,
      _latSum: 0,
    };
    c.totalTests += 1;
    if (row.status === 'connected') c.connectedTests += 1;
    c.totalBytesUsed += row.bytesUsed;
    c._latSum += row.latencyMs;
    c.avgLatencyMs = Math.round(c._latSum / c.totalTests);
    countryStatsMap.set(row.requestedCountry, c);
  }

  const globalMonthlyBytesUsed = Number(monthGlobalRows[0]?.bytes ?? 0);
  const globalMonthlyMbUsed = Number((globalMonthlyBytesUsed / (1024 * 1024)).toFixed(4));

  return {
    summary: {
      uniqueTestUsersCount: userStatsMap.size,
      totalTestsRecorded: logRows.length,
      totalConnectedTests: totalConnected,
      overallSuccessRatePct:
        logRows.length > 0 ? Number(((totalConnected / logRows.length) * 100).toFixed(1)) : 0,
      totalBytesAllTime,
      totalMbAllTime: Number((totalBytesAllTime / (1024 * 1024)).toFixed(4)),
      globalMonthlyBytesUsed,
      globalMonthlyMbUsed,
      globalMonthlyMbCap: budget.globalMonthlyMbCap,
    },
    users: Array.from(userStatsMap.values())
      .map(({ _latSum: _ignored, countriesTested, ...rest }) => ({
        ...rest,
        totalMbUsed: Number((rest.totalBytesUsed / (1024 * 1024)).toFixed(4)),
        successRatePct:
          rest.totalTests > 0
            ? Number(((rest.connectedTests / rest.totalTests) * 100).toFixed(1))
            : 0,
        countriesTested: Array.from(countriesTested),
      }))
      .sort((a, b) => b.totalTests - a.totalTests),
    byCountry: Array.from(countryStatsMap.values())
      .map(({ _latSum: _ignored, ...rest }) => ({
        ...rest,
        totalMbUsed: Number((rest.totalBytesUsed / (1024 * 1024)).toFixed(4)),
        successRatePct:
          rest.totalTests > 0
            ? Number(((rest.connectedTests / rest.totalTests) * 100).toFixed(1))
            : 0,
      }))
      .sort((a, b) => b.totalTests - a.totalTests),
  };
}
