import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getStoredAdminEmails } from '../db/repository.ts';

export const SUPER_ADMIN_EMAIL = 'yafrizvi1234@gmail.com';
export const ADMIN_EMAIL = SUPER_ADMIN_EMAIL;

const ADMIN_CACHE_TTL_MS = 15_000;
let cachedSecondaryAdmins: Set<string> = new Set();
let cachedAtMs = 0;
let pendingAdminLoad: Promise<Set<string>> | null = null;

export function invalidateAdminEmailsCache(): void {
  cachedAtMs = 0;
  pendingAdminLoad = null;
}

async function getSecondaryAdminSet(): Promise<Set<string>> {
  const now = Date.now();
  if (now - cachedAtMs < ADMIN_CACHE_TTL_MS) {
    return cachedSecondaryAdmins;
  }
  if (!pendingAdminLoad) {
    pendingAdminLoad = getStoredAdminEmails()
      .then((emails) => {
        cachedSecondaryAdmins = new Set(emails);
        cachedAtMs = Date.now();
        return cachedSecondaryAdmins;
      })
      .finally(() => {
        pendingAdminLoad = null;
      });
  }
  return pendingAdminLoad;
}

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === SUPER_ADMIN_EMAIL;
}

export async function isAdminEmailServer(
  email: string | null | undefined
): Promise<boolean> {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === SUPER_ADMIN_EMAIL) return true;
  const secondarySet = await getSecondaryAdminSet();
  return secondarySet.has(normalized);
}

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  verifiedUser?: VerifiedAuthUser;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required (Bearer token missing).' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required (empty token).' });
    return;
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    if (decodedToken.email_verified !== true || typeof decodedToken.email !== 'string') {
      res.status(403).json({ error: 'Verified email address is required.' });
      return;
    }

    req.user = decodedToken;
    req.verifiedUser = {
      uid: decodedToken.uid,
      email: decodedToken.email.trim().toLowerCase(),
      emailVerified: true,
    };
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired token.' });
  }
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const verified = req.verifiedUser;
    if (!verified || !verified.emailVerified || !(await isAdminEmailServer(verified.email))) {
      res.status(403).json({ error: 'Unauthorized: Verified admin email required.' });
      return;
    }
    next();
  } catch (error) {
    console.error('Error verifying admin access:', error);
    res.status(500).json({ error: 'Failed to verify admin access.' });
  }
};

export const requireSuperAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void => {
  const verified = req.verifiedUser;
  if (!verified || !verified.emailVerified || !isSuperAdminEmail(verified.email)) {
    res.status(403).json({ error: 'Unauthorized: Primary Super Admin access required.' });
    return;
  }
  next();
};

