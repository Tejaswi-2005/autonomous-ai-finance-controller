import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.FINOPS_DB_PATH ? path.resolve(process.cwd(), process.env.FINOPS_DB_PATH) : (process.env.VERCEL ? '/tmp/finops_controller.db' : path.resolve(process.cwd(), 'finops_controller.db'));
export const db = new DatabaseSync(DB_PATH);

export interface GLPosting {
  order_id: string;
  account_code: string;
  account_name: string;
  side: 'DEBIT' | 'CREDIT';
  amount_inr: number;
}

export interface SettlementAuditRow {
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
  status: string;
  engine_stage: string;
  reason_code: string;
  analyst_notes: string;
  auditor_notes: string;
  gl_postings_json: string;
  leaf_sha256: string;
  created_at: string;
}

export interface BatchManifestRow {
  id: number;
  batch_id: string;
  merkle_root: string;
  record_count: number;
  verified_count: number;
  exception_count: number;
  leakage_blocked_inr: number;
  policy_json: string;
  initial_snapshot_json: string;
  created_at: string;
}

export interface BatchSnapshotData {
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

export function initDatabase(): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settlement_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      source_channel TEXT NOT NULL,
      order_id TEXT NOT NULL,
      counterparty_name TEXT NOT NULL,
      gstin TEXT NOT NULL,
      pan_category TEXT NOT NULL,
      utr TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      fx_rate REAL NOT NULL DEFAULT 1.0,
      gross_inr REAL NOT NULL,
      gateway_fee_inr REAL NOT NULL,
      gst_on_fee_inr REAL NOT NULL,
      tds_receivable_inr REAL NOT NULL,
      expected_net_inr REAL NOT NULL,
      settled_inr REAL NOT NULL,
      variance_inr REAL NOT NULL,
      status TEXT NOT NULL,
      engine_stage TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      analyst_notes TEXT NOT NULL DEFAULT '',
      auditor_notes TEXT NOT NULL DEFAULT '',
      gl_postings_json TEXT NOT NULL DEFAULT '[]',
      leaf_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_batch ON settlement_audits(batch_id);
    CREATE INDEX IF NOT EXISTS idx_audit_order ON settlement_audits(order_id);
    CREATE INDEX IF NOT EXISTS idx_audit_status ON settlement_audits(status);

    CREATE TABLE IF NOT EXISTS batch_manifests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT UNIQUE NOT NULL,
      merkle_root TEXT NOT NULL,
      record_count INTEGER NOT NULL DEFAULT 0,
      verified_count INTEGER NOT NULL DEFAULT 0,
      exception_count INTEGER NOT NULL DEFAULT 0,
      leakage_blocked_inr REAL NOT NULL DEFAULT 0.0,
      policy_json TEXT NOT NULL DEFAULT '{}',
      initial_snapshot_json TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  try {
    db.exec(`ALTER TABLE batch_manifests ADD COLUMN initial_snapshot_json TEXT NOT NULL DEFAULT '';`);
  } catch {
    // Column already exists
  }
}

function canonicalRound(val: unknown): string {
  return Number(val ?? 0).toFixed(2);
}

export function computeLeafSha256(payload: Record<string, unknown>): string {
  const canonicalObj: Record<string, string> = {
    analyst_notes: String(payload.analyst_notes ?? ''),
    auditor_notes: String(payload.auditor_notes ?? ''),
    batch_id: String(payload.batch_id ?? ''),
    counterparty_name: String(payload.counterparty_name ?? ''),
    currency: String(payload.currency ?? 'INR'),
    engine_stage: String(payload.engine_stage ?? ''),
    expected_net_inr: canonicalRound(payload.expected_net_inr),
    fx_rate: Number(payload.fx_rate ?? 1.0).toFixed(6),
    gateway_fee_inr: canonicalRound(payload.gateway_fee_inr),
    gl_postings_json: String(payload.gl_postings_json ?? '[]'),
    gross_inr: canonicalRound(payload.gross_inr),
    gst_on_fee_inr: canonicalRound(payload.gst_on_fee_inr),
    gstin: String(payload.gstin ?? ''),
    order_id: String(payload.order_id ?? ''),
    pan_category: String(payload.pan_category ?? ''),
    reason_code: String(payload.reason_code ?? ''),
    settled_inr: canonicalRound(payload.settled_inr),
    source_channel: String(payload.source_channel ?? ''),
    status: String(payload.status ?? ''),
    tds_receivable_inr: canonicalRound(payload.tds_receivable_inr),
    utr: String(payload.utr ?? ''),
    variance_inr: canonicalRound(payload.variance_inr),
  };

  const orderedKeys = Object.keys(canonicalObj).sort();
  const sortedObj: Record<string, string> = {};
  for (const key of orderedKeys) {
    sortedObj[key] = canonicalObj[key];
  }
  const serialized = JSON.stringify(sortedObj);
  return crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
}

export function computeMerkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) {
    return crypto.createHash('sha256').update('EMPTY_FINOPS_BATCH', 'utf8').digest('hex');
  }
  let level = [...leafHashes];
  while (level.length > 1) {
    const nextLevel: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      nextLevel.push(crypto.createHash('sha256').update(`${left}${right}`, 'utf8').digest('hex'));
    }
    level = nextLevel;
  }
  return level[0];
}

export function insertAuditRows(rows: Array<Omit<SettlementAuditRow, 'id' | 'created_at'>>): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO settlement_audits (
      batch_id, source_channel, order_id, counterparty_name, gstin, pan_category,
      utr, currency, fx_rate, gross_inr, gateway_fee_inr, gst_on_fee_inr,
      tds_receivable_inr, expected_net_inr, settled_inr, variance_inr, status,
      engine_stage, reason_code, analyst_notes, auditor_notes, gl_postings_json,
      leaf_sha256, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(
        r.batch_id,
        r.source_channel,
        r.order_id,
        r.counterparty_name,
        r.gstin,
        r.pan_category,
        r.utr,
        r.currency,
        r.fx_rate,
        r.gross_inr,
        r.gateway_fee_inr,
        r.gst_on_fee_inr,
        r.tds_receivable_inr,
        r.expected_net_inr,
        r.settled_inr,
        r.variance_inr,
        r.status,
        r.engine_stage,
        r.reason_code,
        r.analyst_notes,
        r.auditor_notes,
        r.gl_postings_json,
        r.leaf_sha256,
        now,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function computeBatchGlBalances(
  rows: Array<{ gl_postings_json: string }>,
): {
  suspense_balance_inr: number;
  approved_variance_inr: number;
  disputed_receivable_inr: number;
} {
  let suspense = 0;
  let approved = 0;
  let disputed = 0;
  for (const row of rows) {
    try {
      const postings = JSON.parse(row.gl_postings_json || '[]') as GLPosting[];
      for (const p of postings) {
        const amt = Number(p.amount_inr || 0);
        if (p.account_code === '2190') suspense += amt;
        if (p.account_code === '5190') approved += amt;
        if (p.account_code === '1430') disputed += amt;
      }
    } catch {
      // Ignore malformed postings
    }
  }
  return {
    suspense_balance_inr: Math.round((suspense + Number.EPSILON) * 100) / 100,
    approved_variance_inr: Math.round((approved + Number.EPSILON) * 100) / 100,
    disputed_receivable_inr: Math.round((disputed + Number.EPSILON) * 100) / 100,
  };
}

export function refreshBatchManifest(
  batchId: string,
  policyObj?: Record<string, unknown>,
  leakageBlockedInr?: number,
): BatchManifestRow {
  const rows = db
    .prepare('SELECT status, leaf_sha256, gl_postings_json FROM settlement_audits WHERE batch_id = ? ORDER BY id ASC')
    .all(batchId) as Array<{ status: string; leaf_sha256: string; gl_postings_json: string }>;

  const merkleRoot = computeMerkleRoot(rows.map((r) => r.leaf_sha256));
  const verifiedCount = rows.filter((r) => r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED').length;
  const exceptionCount = rows.filter((r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED').length;
  const glBalances = computeBatchGlBalances(rows);

  const existing = db.prepare('SELECT * FROM batch_manifests WHERE batch_id = ?').get(batchId) as
    | BatchManifestRow
    | undefined;

  const now = new Date().toISOString();
  const resolvedLeakage =
    leakageBlockedInr !== undefined ? Number(leakageBlockedInr) : Number(existing?.leakage_blocked_inr ?? 0);

  const initialSnapshot: BatchSnapshotData = {
    merkle_root: merkleRoot,
    record_count: rows.length,
    verified_count: verifiedCount,
    exception_count: exceptionCount,
    suspense_balance_inr: glBalances.suspense_balance_inr,
    approved_variance_inr: glBalances.approved_variance_inr,
    disputed_receivable_inr: glBalances.disputed_receivable_inr,
    leakage_blocked_inr: resolvedLeakage,
    captured_at: now,
  };

  if (!existing) {
    db.prepare(`
      INSERT INTO batch_manifests (
        batch_id, merkle_root, record_count, verified_count, exception_count,
        leakage_blocked_inr, policy_json, initial_snapshot_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      batchId,
      merkleRoot,
      rows.length,
      verifiedCount,
      exceptionCount,
      resolvedLeakage,
      JSON.stringify(policyObj ?? {}),
      JSON.stringify(initialSnapshot),
      now,
    );
  } else {
    const preservedSnapshot =
      existing.initial_snapshot_json && existing.initial_snapshot_json.trim() !== ''
        ? existing.initial_snapshot_json
        : JSON.stringify(initialSnapshot);

    db.prepare(`
      UPDATE batch_manifests
      SET merkle_root = ?,
          record_count = ?,
          verified_count = ?,
          exception_count = ?,
          leakage_blocked_inr = ?,
          policy_json = ?,
          initial_snapshot_json = ?
      WHERE batch_id = ?
    `).run(
      merkleRoot,
      rows.length,
      verifiedCount,
      exceptionCount,
      resolvedLeakage,
      policyObj ? JSON.stringify(policyObj) : existing.policy_json,
      preservedSnapshot,
      batchId,
    );
  }

  return db
    .prepare('SELECT * FROM batch_manifests WHERE batch_id = ?')
    .get(batchId) as unknown as BatchManifestRow;
}

export function serializeAuditRow(row: SettlementAuditRow) {
  let glPostings: GLPosting[] = [];
  try {
    glPostings = JSON.parse(row.gl_postings_json || '[]') as GLPosting[];
  } catch {
    glPostings = [];
  }
  return {
    id: row.id,
    batch_id: row.batch_id,
    source_channel: row.source_channel,
    order_id: row.order_id,
    counterparty_name: row.counterparty_name,
    gstin: row.gstin,
    pan_category: row.pan_category,
    utr: row.utr,
    currency: row.currency,
    fx_rate: row.fx_rate,
    gross_inr: row.gross_inr,
    gateway_fee_inr: row.gateway_fee_inr,
    gst_on_fee_inr: row.gst_on_fee_inr,
    tds_receivable_inr: row.tds_receivable_inr,
    expected_net_inr: row.expected_net_inr,
    settled_inr: row.settled_inr,
    variance_inr: row.variance_inr,
    status: row.status,
    engine_stage: row.engine_stage,
    reason_code: row.reason_code,
    analyst_notes: row.analyst_notes,
    auditor_notes: row.auditor_notes,
    gl_postings: glPostings,
    leaf_sha256: row.leaf_sha256,
    created_at: row.created_at,
  };
}
