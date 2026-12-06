import type { SettlementRecord } from '../types';

export function safeNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function safeRatio(
  numerator: number | null | undefined,
  denominator: number | null | undefined,
  fallback = 0,
): number {
  const num = safeNumber(numerator, 0);
  const den = safeNumber(denominator, 0);
  if (den <= 0 || !Number.isFinite(den)) return fallback;
  const result = num / den;
  return Number.isFinite(result) ? result : fallback;
}

export function safePercent(
  numerator: number | null | undefined,
  denominator: number | null | undefined,
  fallback = 0,
): number {
  return safeRatio(numerator, denominator, fallback / 100) * 100;
}

export function formatINR(value: number | null | undefined): string {
  const num = safeNumber(value, 0);
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatInr(value: number | null | undefined): string {
  return formatINR(value);
}

export function formatCompactInr(value: number | null | undefined): string {
  const num = safeNumber(value, 0);
  const abs = Math.abs(num);
  if (abs >= 10_000_000) {
    return `${(num / 10_000_000).toFixed(2)} Cr`;
  }
  if (abs >= 100_000) {
    return `${(num / 100_000).toFixed(2)} L`;
  }
  return formatINR(num);
}

export function shortHash(hash: string | null | undefined, prefix = 10, suffix = 8): string {
  if (!hash) return '--';
  if (hash.length <= prefix + suffix + 3) return hash;
  return `${hash.slice(0, prefix)}...${hash.slice(-suffix)}`;
}

export type AnomalyCategory =
  | 'FEE_DISCREPANCY'
  | 'CHARGEBACK_CLAWBACK'
  | 'ORPHAN_LEDGER'
  | 'AMBIGUOUS_DUPLICATE';

export function classifyAnomaly(record: SettlementRecord): {
  category: AnomalyCategory;
  severity: number;
  exposureInr: number;
} {
  const code = String(record?.reason_code ?? '').toUpperCase();
  const settled = safeNumber(record?.settled_inr, 0);
  const gross = safeNumber(record?.gross_inr, 0);
  const variance = safeNumber(record?.variance_inr, 0);
  const fee = safeNumber(record?.gateway_fee_inr, 0);
  const expectedNet = safeNumber(record?.expected_net_inr, 0);

  if (code.includes('CHARGEBACK') || code.includes('REFUND') || record?.status === 'DISPUTED') {
    return {
      category: 'CHARGEBACK_CLAWBACK',
      severity: 92,
      exposureInr: Math.abs(settled) + gross,
    };
  }
  if (code.includes('DUPLICATE')) {
    return {
      category: 'AMBIGUOUS_DUPLICATE',
      severity: 78,
      exposureInr: Math.max(Math.abs(settled), gross),
    };
  }
  if (code.includes('FEE')) {
    return {
      category: 'FEE_DISCREPANCY',
      severity: 64,
      exposureInr: Math.max(Math.abs(variance), Math.max(0, fee - gross * 0.02)),
    };
  }
  return {
    category: 'ORPHAN_LEDGER',
    severity: 71,
    exposureInr: Math.max(Math.abs(variance), Math.abs(expectedNet - settled)),
  };
}
