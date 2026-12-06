export interface GLPosting {
  order_id: string;
  account_code: string;
  account_name: string;
  side: 'DEBIT' | 'CREDIT';
  amount_inr: number;
}

export interface SettlementRecord {
  id: number;
  batch_id: string;
  source_channel: string;
  order_id: string;
  counterparty_name: string;
  gstin: string;
  pan_category: string;
  utr: string;
  currency: string;
  fx_rate: number;
  gross_inr: number;
  gateway_fee_inr: number;
  gst_on_fee_inr: number;
  tds_receivable_inr: number;
  expected_net_inr: number;
  settled_inr: number;
  variance_inr: number;
  status: 'VERIFIED' | 'EXCEPTION' | 'CONTROLLER_APPROVED' | 'DISPUTED' | 'RECOVERY_SUBMITTED';
  engine_stage: string;
  reason_code: string;
  analyst_notes: string;
  auditor_notes: string;
  gl_postings: GLPosting[];
  leaf_sha256: string;
  created_at: string;
}

export interface BatchSnapshotSummary {
  merkle_root: string;
  record_count: number;
  verified_count: number;
  exception_count: number;
  suspense_balance_inr: number;
  approved_variance_inr: number;
  disputed_receivable_inr: number;
  leakage_blocked_inr: number;
  captured_at: string;
}

export interface BatchSummary {
  batch_id: string;
  merkle_root: string;
  manifest_merkle_root: string;
  integrity_verified: boolean;
  record_count: number;
  verified_count: number;
  exception_count: number;
  leakage_blocked_inr: number;
  initial_snapshot?: BatchSnapshotSummary | null;
  policy: {
    max_tolerance_inr?: number;
    strict_pan_tds?: boolean;
    quarantine_duplicates?: boolean;
  };
  stage_breakdown?: Record<string, number>;
  stage_timings_ms?: Record<string, number>;
}

export interface BatchListItem {
  batch_id: string;
  record_count: number;
  exception_count: number;
  created_at: string;
}

export interface FxFeed {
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

export interface SecEdgarFeed {
  cik: string;
  entity_name: string;
  metrics: Record<string, SecMetric>;
  source: string;
  live: boolean;
  fetched_at: string;
  fallback_reason?: string;
}

export interface FeedsStatusResponse {
  fx_feed: FxFeed;
  sec_edgar_feed: SecEdgarFeed;
  latest_batch: {
    batch_id: string;
    merkle_root: string;
    record_count: number;
    verified_count: number;
    exception_count: number;
    leakage_blocked_inr: number;
  } | null;
}

export interface AuditTrailResponse {
  batches: BatchListItem[];
  batch: BatchSummary | null;
  records: SettlementRecord[];
}

export interface PdfVerifyResult {
  matched: boolean;
  status: string;
  extracted_pdf: {
    invoice_no: string | null;
    order_id: string | null;
    gstin: string | null;
    utr: string | null;
    gross_inr: number | null;
    gateway_fee_inr: number | null;
    gst_on_fee_inr: number | null;
    tds_receivable_inr: number | null;
    expected_net_inr: number | null;
    page_count: number;
    raw_excerpt: string;
  };
  ledger_record: SettlementRecord | null;
  checks: {
    order_id_match: boolean;
    gstin_match: boolean;
    utr_match: boolean;
    gross_match?: boolean;
    tds_match?: boolean;
    net_payout_match: boolean;
  };
}

export interface ColumnMappingEntry {
  source_column: string;
  canonical_field: string;
  schema_type: string;
  confidence: number;
  match_method: 'exact' | 'synonym' | 'pattern';
  sample_value: string;
}

export interface SchemaMappingResult {
  filename: string;
  row_count: number;
  source_headers: string[];
  mappings: ColumnMappingEntry[];
  unmapped_headers: string[];
}

export type ConnectionStatus = 'live' | 'cache';

export interface RecoveryTicket {
  ticketId: string;
  auditId: number;
  orderId: string;
  utr: string;
  gstin: string;
  counterpartyName: string;
  category: string;
  claimAmountInr: number;
  submittedAt: string;
  leafSha256: string;
}
