import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import type { RawSettlementInput } from './reconciler.ts';

export interface ColumnMappingEntry {
  source_column: string;
  canonical_field: string;
  schema_type: string;
  confidence: number;
  match_method: 'exact' | 'synonym' | 'pattern';
  sample_value: string;
}

export interface MappedLedgerResult {
  filename: string;
  row_count: number;
  source_headers: string[];
  mappings: ColumnMappingEntry[];
  unmapped_headers: string[];
  records: RawSettlementInput[];
}

interface FieldRule {
  field: string;
  schemaType: string;
  exactNames: string[];
  synonyms: string[];
}

const CANONICAL_RULES: FieldRule[] = [
  {
    field: 'order_id',
    schemaType: 'str',
    exactNames: ['order_id', 'orderid', 'order_no', 'order_ref'],
    synonyms: ['order', 'merchant order', 'invoice no', 'invoice id', 'inv no', 'txn ref', 'payment id', 'reference id', 'doc no'],
  },
  {
    field: 'counterparty_name',
    schemaType: 'str',
    exactNames: ['counterparty_name', 'counterparty', 'merchant_name', 'vendor_name'],
    synonyms: ['party name', 'customer name', 'beneficiary', 'vendor', 'merchant', 'company', 'entity', 'account title', 'payee'],
  },
  {
    field: 'gstin',
    schemaType: 'str (15-char GSTIN)',
    exactNames: ['gstin', 'gst_no', 'gst_number', 'supplier_gstin'],
    synonyms: ['gst', 'gstin/uin', 'supplier gst', 'tax id', 'vendor gst'],
  },
  {
    field: 'pan_category',
    schemaType: 'Literal[COMPANY_2PCT | INDIVIDUAL_1PCT | TECH_10PCT]',
    exactNames: ['pan_category', 'tds_section', 'tds_category'],
    synonyms: ['pan type', 'tds type', 'deductee', 'vendor category', 'section', 'pan class'],
  },
  {
    field: 'utr',
    schemaType: 'str',
    exactNames: ['utr', 'utr_no', 'utr_number', 'bank_utr'],
    synonyms: ['rrn', 'bank rrn', 'settlement ref', 'neft', 'rtgs', 'imps', 'payout ref', 'bank reference'],
  },
  {
    field: 'currency',
    schemaType: 'str (ISO-4217)',
    exactNames: ['currency', 'ccy', 'curr'],
    synonyms: ['currency code', 'tx currency', 'forex'],
  },
  {
    field: 'fx_rate',
    schemaType: 'float',
    exactNames: ['fx_rate', 'exchange_rate'],
    synonyms: ['fx', 'conversion rate', 'forex rate', 'spot rate'],
  },
  {
    field: 'gross_inr',
    schemaType: 'float (INR)',
    exactNames: ['gross_inr', 'gross_amount', 'gross'],
    synonyms: ['invoice gross', 'bill value', 'order amount', 'taxable value', 'total amount', 'tx amount', 'invoice amount', 'gross value'],
  },
  {
    field: 'gateway_fee_inr',
    schemaType: 'float (INR)',
    exactNames: ['gateway_fee_inr', 'gateway_fee', 'mdr_inr', 'mdr'],
    synonyms: ['pg fee', 'pg charges', 'pg mdr', 'razorpay fee', 'processing fee', 'commission', 'fee inr'],
  },
  {
    field: 'gst_on_fee_inr',
    schemaType: 'float (INR)',
    exactNames: ['gst_on_fee_inr', 'gst_on_fee', 'fee_gst'],
    synonyms: ['gst on mdr', 'gst fee', 'igst', 'cgst', 'tax on fee', 'mdr gst'],
  },
  {
    field: 'tds_receivable_inr',
    schemaType: 'float (INR)',
    exactNames: ['tds_receivable_inr', 'tds_inr', 'tds'],
    synonyms: ['tds deducted', 'tds amount', 'withholding tax', 'sec 194', 'tds deduction'],
  },
  {
    field: 'settled_inr',
    schemaType: 'float (INR)',
    exactNames: ['settled_inr', 'net_settled', 'settled_amount', 'net_credit'],
    synonyms: ['credit received', 'bank settled', 'net payout', 'payout inr', 'credit amount', 'deposit', 'net amount', 'bank credit'],
  },
  {
    field: 'settlement_lag_days',
    schemaType: 'int',
    exactNames: ['settlement_lag_days', 'lag_days'],
    synonyms: ['lag', 't+days', 'settlement window', 'clearing days'],
  },
];

function normalizeToken(header: string): string {
  return header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeCompact(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function parseIndianNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  const str = String(val ?? '')
    .replace(/[₹,\s]/g, '')
    .replace(/^(INR|RS\.?)/i, '')
    .trim();
  if (!str) return fallback;
  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePanCategory(val: unknown): string {
  const s = String(val ?? '').trim().toUpperCase();
  if (!s) return 'COMPANY_2PCT';
  if (s.includes('194J') || s.includes('10') || s.includes('TECH') || s.includes('PROF')) {
    return 'TECH_10PCT';
  }
  if (s.includes('1%') || s.includes('1PCT') || s.includes('IND') || s.includes('HUF')) {
    return 'INDIVIDUAL_1PCT';
  }
  return 'COMPANY_2PCT';
}

function scoreColumn(
  header: string,
  samples: string[],
  rule: FieldRule,
): { score: number; method: 'exact' | 'synonym' | 'pattern' } {
  const compact = normalizeCompact(header);
  const spaced = normalizeToken(header);

  if (rule.exactNames.includes(compact)) {
    return { score: 1.0, method: 'exact' };
  }

  for (const syn of rule.synonyms) {
    if (spaced === syn) {
      return { score: 0.94, method: 'synonym' };
    }
    if (spaced.includes(syn) || syn.includes(spaced)) {
      if (spaced.length >= 3) {
        return { score: 0.86, method: 'synonym' };
      }
    }
  }

  // Token overlap fallback
  const headerTokens = new Set(spaced.split(' ').filter(Boolean));
  let bestOverlap = 0;
  for (const syn of [...rule.exactNames.map((n) => n.replace(/_/g, ' ')), ...rule.synonyms]) {
    const synTokens = syn.split(' ').filter(Boolean);
    const hits = synTokens.filter((t) => headerTokens.has(t)).length;
    if (hits > 0) {
      const ratio = hits / Math.max(synTokens.length, headerTokens.size);
      bestOverlap = Math.max(bestOverlap, ratio);
    }
  }
  if (bestOverlap >= 0.5) {
    return { score: Number((0.68 + bestOverlap * 0.16).toFixed(2)), method: 'synonym' };
  }

  // Pattern sniffing on sample values
  const nonEmpty = samples.filter((s) => s.trim().length > 0);
  if (nonEmpty.length > 0) {
    if (rule.field === 'gstin' && nonEmpty.every((v) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(v.trim()))) {
      return { score: 0.88, method: 'pattern' };
    }
    if (rule.field === 'currency' && nonEmpty.every((v) => /^(INR|USD|EUR|GBP)$/i.test(v.trim()))) {
      return { score: 0.85, method: 'pattern' };
    }
    if (rule.field === 'utr' && nonEmpty.some((v) => /^(RZP|UTR|HDFC|ICIC|AXIS|SBIN)/i.test(v.trim()))) {
      return { score: 0.78, method: 'pattern' };
    }
  }

  return { score: 0, method: 'synonym' };
}

export function autoMapAndParseLedger(buffer: Buffer, filename: string): MappedLedgerResult {
  const lower = filename.toLowerCase();
  if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx') && !lower.endsWith('.xls')) {
    throw new Error('Unsupported file format. Upload .csv or .xlsx');
  }

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) {
    return {
      filename,
      row_count: 0,
      source_headers: [],
      mappings: [],
      unmapped_headers: [],
      records: [],
    };
  }

  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[firstSheet], {
    defval: '',
  });

  if (rawRows.length === 0) {
    return {
      filename,
      row_count: 0,
      source_headers: [],
      mappings: [],
      unmapped_headers: [],
      records: [],
    };
  }

  const sourceHeaders = Object.keys(rawRows[0]).filter((h) => h.trim().length > 0);
  const candidates: Array<{
    source_column: string;
    canonical_field: string;
    schema_type: string;
    confidence: number;
    match_method: 'exact' | 'synonym' | 'pattern';
    sample_value: string;
  }> = [];

  for (const header of sourceHeaders) {
    const samples = rawRows.slice(0, 5).map((r) => String(r[header] ?? '').trim());
    const sampleVal = samples.find((s) => s.length > 0) ?? '';
    for (const rule of CANONICAL_RULES) {
      const { score, method } = scoreColumn(header, samples, rule);
      if (score >= 0.65) {
        candidates.push({
          source_column: header,
          canonical_field: rule.field,
          schema_type: rule.schemaType,
          confidence: score,
          match_method: method,
          sample_value: sampleVal,
        });
      }
    }
  }

  // Greedy bipartite assignment by highest confidence
  candidates.sort((a, b) => b.confidence - a.confidence);
  const assignedSources = new Set<string>();
  const assignedTargets = new Set<string>();
  const mappings: ColumnMappingEntry[] = [];
  const fieldToSource = new Map<string, string>();

  for (const cand of candidates) {
    if (assignedSources.has(cand.source_column) || assignedTargets.has(cand.canonical_field)) {
      continue;
    }
    assignedSources.add(cand.source_column);
    assignedTargets.add(cand.canonical_field);
    fieldToSource.set(cand.canonical_field, cand.source_column);
    mappings.push(cand);
  }

  const unmappedHeaders = sourceHeaders.filter((h) => !assignedSources.has(h));

  const getVal = (row: Record<string, unknown>, field: string): unknown => {
    const src = fieldToSource.get(field);
    return src ? row[src] : undefined;
  };

  const records: RawSettlementInput[] = rawRows.map((raw, idx) => {
    const gross = parseIndianNumber(getVal(raw, 'gross_inr'), 0);
    const feeRaw = getVal(raw, 'gateway_fee_inr');
    const fee =
      feeRaw !== undefined && String(feeRaw).trim() !== ''
        ? parseIndianNumber(feeRaw, Number((gross * 0.02).toFixed(2)))
        : Number((gross * 0.02).toFixed(2));
    const gstRaw = getVal(raw, 'gst_on_fee_inr');
    const gst =
      gstRaw !== undefined && String(gstRaw).trim() !== ''
        ? parseIndianNumber(gstRaw, Number((fee * 0.18).toFixed(2)))
        : Number((fee * 0.18).toFixed(2));
    const panCat = normalizePanCategory(getVal(raw, 'pan_category'));
    const tdsRate = panCat === 'TECH_10PCT' ? 0.10 : panCat === 'INDIVIDUAL_1PCT' ? 0.01 : 0.02;
    const tdsRaw = getVal(raw, 'tds_receivable_inr');
    const tds =
      tdsRaw !== undefined && String(tdsRaw).trim() !== ''
        ? parseIndianNumber(tdsRaw, Number((gross * tdsRate).toFixed(2)))
        : Number((gross * tdsRate).toFixed(2));
    const settledRaw = getVal(raw, 'settled_inr');
    const settled =
      settledRaw !== undefined && String(settledRaw).trim() !== ''
        ? parseIndianNumber(settledRaw, Number((gross - fee - gst - tds).toFixed(2)))
        : Number((gross - fee - gst - tds).toFixed(2));

    const rawOrder = String(getVal(raw, 'order_id') ?? '').trim();
    const rawUtr = String(getVal(raw, 'utr') ?? '').trim();

    return {
      source_channel: 'ERP_CSV_BATCH',
      order_id: rawOrder || `ORD-MAP-${String(idx + 1).padStart(3, '0')}`,
      counterparty_name: String(getVal(raw, 'counterparty_name') ?? 'Uploaded Counterparty').trim() || 'Uploaded Counterparty',
      gstin: String(getVal(raw, 'gstin') ?? '29AABCF1042M1Z9').trim() || '29AABCF1042M1Z9',
      pan_category: panCat,
      utr: rawUtr || `RZP_UPL_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      currency: String(getVal(raw, 'currency') ?? 'INR').trim().toUpperCase() || 'INR',
      fx_rate: parseIndianNumber(getVal(raw, 'fx_rate'), 1.0) || 1.0,
      gross_inr: gross,
      gateway_fee_inr: fee,
      gst_on_fee_inr: gst,
      tds_receivable_inr: tds,
      settled_inr: settled,
      settlement_lag_days: Math.max(0, Math.round(parseIndianNumber(getVal(raw, 'settlement_lag_days'), 1))),
    };
  });

  return {
    filename,
    row_count: rawRows.length,
    source_headers: sourceHeaders,
    mappings,
    unmapped_headers: unmappedHeaders,
    records,
  };
}
