import { LivePresenceSummary } from '../types';
import { apiRequest } from './apiClient';

export const EMPTY_LIVE_PRESENCE: LivePresenceSummary = {
  onlineCount: 0,
  workingCount: 0,
  totalMembers: 0,
  updatedAtMs: 0,
};

export async function pingLivePresence(working: boolean): Promise<LivePresenceSummary> {
  return apiRequest<LivePresenceSummary>('/api/presence/ping', {
    method: 'POST',
    body: { working },
  });
}

export async function fetchLivePresenceSummary(): Promise<LivePresenceSummary> {
  return apiRequest<LivePresenceSummary>('/api/presence/summary', {
    method: 'GET',
  });
}

export async function markLivePresenceOffline(): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>('/api/presence/offline', {
      method: 'POST',
    });
  } catch {
    // Non-blocking on sign-out
  }
}
