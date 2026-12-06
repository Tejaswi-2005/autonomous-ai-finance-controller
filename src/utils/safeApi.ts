import type {
  AuditTrailResponse,
  ConnectionStatus,
  FeedsStatusResponse,
  PdfVerifyResult,
} from '../types';

export interface SafeFetchOptions<T> extends RequestInit {
  timeoutMs?: number;
  cacheKey?: string;
  validate?: (data: unknown) => data is T;
  fallbackData?: T;
}

export interface SafeFetchResult<T> {
  ok: boolean;
  data?: T;
  status: number;
  source: ConnectionStatus;
  error?: string;
}

const memoryCache = new Map<string, unknown>();
const STORAGE_PREFIX = 'finops_safe_cache_v1_';

export const DEFAULT_FALLBACK_FEEDS: FeedsStatusResponse = {
  fx_feed: {
    base: 'INR',
    rates_to_inr: { USD: 84.9, EUR: 92.15, GBP: 108.4, INR: 1 },
    as_of: '2026-12-05',
    source: 'Local Deterministic FX Cache (ECB Reference)',
    live: false,
    fetched_at: new Date().toISOString(),
    fallback_reason: 'Using deterministic offline FX reference rates',
  },
  sec_edgar_feed: {
    cik: '0001067491',
    entity_name: 'INFOSYS LIMITED',
    metrics: {
      Assets: { val: 17419000000, unit: 'USD', end: '2025-03-31', form: '20-F' },
      Revenue: { val: 18560000000, unit: 'USD', end: '2025-03-31', form: '20-F' },
    },
    source: 'Local Deterministic SEC EDGAR Cache',
    live: false,
    fetched_at: new Date().toISOString(),
    fallback_reason: 'Using deterministic SEC counterparty snapshot',
  },
  latest_batch: null,
};

function readCache<T>(key: string, validate?: (data: unknown) => data is T): T | undefined {
  const inMem = memoryCache.get(key);
  if (inMem !== undefined && (!validate || validate(inMem))) {
    return inMem as T;
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    if (!validate || validate(parsed)) {
      memoryCache.set(key, parsed);
      return parsed as T;
    }
  } catch {
    // Ignore restricted iframe storage errors
  }
  return undefined;
}

function writeCache<T>(key: string, data: T): void {
  memoryCache.set(key, data);
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(data));
  } catch {
    // Ignore quota / storage restrictions
  }
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFeedsStatusResponse(data: unknown): data is FeedsStatusResponse {
  if (!isRecordObject(data)) return false;
  const fx = data.fx_feed;
  const sec = data.sec_edgar_feed;
  return (
    isRecordObject(fx) &&
    isRecordObject(fx.rates_to_inr) &&
    isRecordObject(sec) &&
    typeof sec.entity_name === 'string'
  );
}

export function isAuditTrailResponse(data: unknown): data is AuditTrailResponse {
  if (!isRecordObject(data)) return false;
  return Array.isArray(data.records) && Array.isArray(data.batches);
}

export function isPdfVerifyResult(data: unknown): data is PdfVerifyResult {
  if (!isRecordObject(data)) return false;
  return (
    typeof data.matched === 'boolean' &&
    typeof data.status === 'string' &&
    isRecordObject(data.extracted_pdf) &&
    isRecordObject(data.checks)
  );
}

export async function safeFetch<T>(
  url: string,
  options: SafeFetchOptions<T> = {},
): Promise<SafeFetchResult<T>> {
  const {
    timeoutMs = 5000,
    cacheKey,
    validate,
    fallbackData,
    signal: externalSignal,
    ...fetchInit
  } = options;

  const resolvedCacheKey = cacheKey || `${(fetchInit.method || 'GET').toUpperCase()}:${url}`;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  const resolveWithCacheOrFallback = (status: number, reason: string): SafeFetchResult<T> => {
    const cached = (fetchInit.method || 'GET').toUpperCase() === 'GET'
      ? readCache<T>(resolvedCacheKey, validate)
      : undefined;
    if (cached !== undefined) {
      return { ok: true, data: cached, status, source: 'cache', error: reason };
    }
    if (fallbackData !== undefined) {
      return { ok: true, data: fallbackData, status, source: 'cache', error: reason };
    }
    return { ok: false, status, source: 'cache', error: reason };
  };

  try {
    const res = await fetch(url, { ...fetchInit, signal: controller.signal });
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const detail =
        isRecordObject(parsed) && typeof parsed.detail === 'string'
          ? parsed.detail
          : `HTTP ${res.status}`;
      return resolveWithCacheOrFallback(res.status, detail);
    }

    if (validate && !validate(parsed)) {
      return resolveWithCacheOrFallback(res.status, 'Response schema validation failed');
    }

    const typed = parsed as T;
    if ((fetchInit.method || 'GET').toUpperCase() === 'GET') {
      writeCache(resolvedCacheKey, typed);
    }
    return {
      ok: true,
      data: typed,
      status: res.status,
      source: 'live',
    };
  } catch (err) {
    const reason = timedOut
      ? `Request timed out after ${timeoutMs}ms`
      : err instanceof Error
        ? err.message
        : 'Network connection error';
    return resolveWithCacheOrFallback(0, reason);
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', forwardAbort);
    }
  }
}
