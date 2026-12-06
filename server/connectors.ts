import crypto from 'node:crypto';

const FRANKFURTER_URL = 'https://api.frankfurter.app/latest?from=USD&to=INR,EUR,GBP';
const SEC_EDGAR_URL = 'https://data.sec.gov/api/xbrl/companyfacts/CIK0001067491.json';

export const WEBHOOK_SECRET = 'rzp_test_whsec_finops_2026';

export function getWebhookSecret(): string {
  return WEBHOOK_SECRET;
}

export interface FxFeedData {
  base: string;
  rates_to_inr: Record<string, number>;
  as_of: string;
  source: string;
  live: boolean;
  fetched_at: string;
  fallback_reason?: string;
}

export interface SecMetric {
  val: number;
  unit: string;
  end: string;
  filed?: string;
  form?: string;
}

export interface SecEdgarFeedData {
  cik: string;
  entity_name: string;
  metrics: Record<string, SecMetric>;
  source: string;
  live: boolean;
  fetched_at: string;
  fallback_reason?: string;
}

let cachedFx: FxFeedData = {
  base: 'INR',
  rates_to_inr: {
    USD: 84.42,
    EUR: 89.18,
    GBP: 107.15,
    INR: 1.0,
  },
  as_of: '2026-12-05',
  source: 'Frankfurter Cached Benchmark',
  live: false,
  fetched_at: new Date().toISOString(),
};

let cachedSec: SecEdgarFeedData = {
  cik: '0001067491',
  entity_name: 'INFOSYS LIMITED',
  metrics: {
    Assets: { val: 17419000000, unit: 'USD', end: '2025-03-31', form: '20-F' },
    ProfitLoss: { val: 3162000000, unit: 'USD', end: '2025-03-31', form: '20-F' },
    CashAndCashEquivalents: { val: 2861000000, unit: 'USD', end: '2025-03-31', form: '20-F' },
    Revenue: { val: 10939000000, unit: 'USD', end: '2018-03-31', form: '20-F' },
  },
  source: 'SEC EDGAR XBRL Cached Fallback',
  live: false,
  fetched_at: new Date().toISOString(),
};

export async function fetchLiveFxRates(): Promise<FxFeedData> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const res = await fetch(FRANKFURTER_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = (await res.json()) as { date?: string; rates?: Record<string, number> };
    const rates = data.rates ?? {};
    const usdToInr = Number(rates.INR);
    const usdToEur = Number(rates.EUR);
    const usdToGbp = Number(rates.GBP);

    if (!usdToInr || !usdToEur || !usdToGbp) {
      throw new Error('Missing USD/EUR/GBP/INR rate keys');
    }

    const fresh: FxFeedData = {
      base: 'INR',
      rates_to_inr: {
        USD: Number(usdToInr.toFixed(4)),
        EUR: Number((usdToInr / usdToEur).toFixed(4)),
        GBP: Number((usdToInr / usdToGbp).toFixed(4)),
        INR: 1.0,
      },
      as_of: data.date || new Date().toISOString().slice(0, 10),
      source: 'https://api.frankfurter.app/latest?from=USD&to=INR',
      live: true,
      fetched_at: new Date().toISOString(),
    };
    cachedFx = fresh;
    return fresh;
  } catch (err) {
    return {
      ...cachedFx,
      fetched_at: new Date().toISOString(),
      fallback_reason: err instanceof Error ? err.message : 'Network error',
    };
  }
}

interface SecFactUnit {
  val?: number;
  end?: string;
  filed?: string;
  form?: string;
}

function extractLatestFact(facts: Record<string, unknown>, tag: string): SecMetric | null {
  const factsRoot = (facts.facts as Record<string, unknown>) ?? {};
  for (const taxonomy of ['ifrs-full', 'us-gaap']) {
    const taxRoot = (factsRoot[taxonomy] as Record<string, unknown>) ?? {};
    const node = taxRoot[tag] as { units?: { USD?: SecFactUnit[] } } | undefined;
    const usdList = node?.units?.USD;
    if (!usdList || usdList.length === 0) continue;

    const annual = usdList.filter(
      (item) =>
        (item.form === '20-F' || item.form === '10-K' || item.form === '10-Q' || item.form === '6-K') &&
        typeof item.val === 'number',
    );
    const pool = annual.length > 0 ? annual : usdList.filter((item) => typeof item.val === 'number');
    if (pool.length === 0) continue;

    pool.sort((a, b) => {
      const endCmp = (a.end || '').localeCompare(b.end || '');
      return endCmp !== 0 ? endCmp : (a.filed || '').localeCompare(b.filed || '');
    });
    const latest = pool[pool.length - 1];
    return {
      val: Number(latest.val),
      unit: 'USD',
      end: String(latest.end || ''),
      filed: latest.filed,
      form: latest.form,
    };
  }
  return null;
}

export async function fetchSecCounterpartyFacts(): Promise<SecEdgarFeedData> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(SEC_EDGAR_URL, {
      headers: {
        'User-Agent': 'FinOpsController/1.0 audit@finops.local',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const payload = (await res.json()) as Record<string, unknown>;
    const metrics: Record<string, SecMetric> = {};
    for (const tag of [
      'Assets',
      'ProfitLoss',
      'CashAndCashEquivalents',
      'Revenue',
      'Revenues',
      'CashAndCashEquivalentsAtCarryingValue',
    ]) {
      const fact = extractLatestFact(payload, tag);
      if (fact) metrics[tag] = fact;
    }

    const fresh: SecEdgarFeedData = {
      cik: String(payload.cik ?? '0001067491').padStart(10, '0'),
      entity_name: String(payload.entityName ?? 'SEC Registered Counterparty'),
      metrics,
      source: SEC_EDGAR_URL,
      live: true,
      fetched_at: new Date().toISOString(),
    };
    cachedSec = fresh;
    return fresh;
  } catch (err) {
    return {
      ...cachedSec,
      fetched_at: new Date().toISOString(),
      fallback_reason: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function signRazorpayPayload(rawBody: Buffer | string, secret: string = getWebhookSecret()): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyRazorpaySignature(
  rawBody: Buffer | string,
  signature: string,
  secret: string = getWebhookSecret(),
): boolean {
  if (!signature) return false;
  const expected = signRazorpayPayload(rawBody, secret);
  const sigBuf = Buffer.from(signature.trim(), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}
