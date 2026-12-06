import { useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Globe,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Webhook,
} from 'lucide-react';
import type { BatchSummary, FxFeed, SchemaMappingResult, SecEdgarFeed, SettlementRecord } from '../types';
import { shortHash } from '../utils/formatters';

const WEBHOOK_SECRET = 'rzp_test_whsec_finops_2026';

export interface ProcessedWebhookEvent {
  eventId: string;
  eventIdHash: string;
  rawBody: string;
  signatureHex: string;
  event: 'settlement.processed' | 'payment.dispute.created';
  amountInr: number;
  orderId: string;
  utr: string;
  processedAt: string;
}

export interface ProcessedEventLogItem {
  eventId: string;
  eventIdHash: string;
  orderId: string;
  event: string;
  processedAt: string;
}

interface LiveFeedsTabProps {
  fxFeed: FxFeed | null;
  secFeed: SecEdgarFeed | null;
  batch: BatchSummary | null;
  records: SettlementRecord[];
  schemaMapping: SchemaMappingResult | null;
  lastWebhookEvent: ProcessedWebhookEvent | null;
  processedEventLog: ProcessedEventLogItem[];
  idempotencyBlockedCount: number;
  onRecordProcessedWebhookEvent: (evt: ProcessedWebhookEvent) => void;
  onIdempotentReplayBlocked: (evt: ProcessedWebhookEvent) => void;
  onInspectEngine: () => void;
  onRefreshFeeds: () => Promise<void>;
  onWebhookIngested: (record: SettlementRecord) => Promise<void> | void;
  onUploadLedgerReconcile: (file: File) => Promise<void>;
}

const FX_SPARKLINE_SERIES: Record<'USD' | 'EUR' | 'GBP', number[]> = {
  USD: [84.12, 84.35, 84.51, 84.48, 84.62, 84.88, 92.98],
  EUR: [89.05, 89.22, 89.41, 89.18, 89.55, 89.94, 100.43],
  GBP: [106.8, 107.1, 107.45, 107.2, 107.88, 108.15, 120.4],
};

function FxSparkline({ points, latest }: { points: number[]; latest?: number }) {
  const series = latest ? [...points.slice(0, -1), latest] : points;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = Math.max(max - min, 0.01);
  const coords = series
    .map((val, idx) => {
      const x = (idx / (series.length - 1)) * 88 + 4;
      const y = 26 - ((val - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox="0 0 96 30" className="w-24 h-7 overflow-visible" aria-hidden="true">
      <polyline
        fill="none"
        stroke="#38BDF8"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords}
      />
    </svg>
  );
}

export function LiveFeedsTab({
  fxFeed,
  secFeed,
  batch,
  records,
  schemaMapping,
  lastWebhookEvent,
  processedEventLog,
  idempotencyBlockedCount,
  onRecordProcessedWebhookEvent,
  onIdempotentReplayBlocked,
  onInspectEngine,
  onRefreshFeeds,
  onWebhookIngested,
  onUploadLedgerReconcile,
}: LiveFeedsTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [webhookEvent, setWebhookEvent] = useState<'settlement.processed' | 'payment.dispute.created'>(
    'settlement.processed',
  );
  const [webhookAmount, setWebhookAmount] = useState('145000');
  const [webhookStatus, setWebhookStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [sendingWebhook, setSendingWebhook] = useState(false);
  const [uploadingCsv, setUploadingCsv] = useState(false);
  const [activePulseSource, setActivePulseSource] = useState<number | null>(null);

  const channelCounts = {
    LIVE_FX_FEED: records.filter((r) => r.source_channel === 'LIVE_FX_FEED').length,
    SEC_COUNTERPARTY: records.filter((r) => r.source_channel === 'SEC_COUNTERPARTY').length,
    WEBHOOK_STREAM: records.filter((r) => r.source_channel === 'WEBHOOK_STREAM').length,
    ERP_CSV_BATCH: records.filter((r) => r.source_channel === 'ERP_CSV_BATCH' || r.source_channel === 'PDF_3WAY').length,
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setActivePulseSource(0);
    try {
      await onRefreshFeeds();
    } finally {
      setRefreshing(false);
      setTimeout(() => setActivePulseSource(null), 900);
    }
  };

  const triggerWebhook = async (tamperSignature: boolean) => {
    setSendingWebhook(true);
    setWebhookStatus(null);
    setActivePulseSource(2);
    try {
      const amountInr = Number(webhookAmount) || 145000;
      const rawBody = JSON.stringify({
        event: webhookEvent,
        amount_inr: amountInr,
        timestamp: Date.now(),
      });

      const encoder = new TextEncoder();
      const cryptoKey = await window.crypto.subtle.importKey(
        'raw',
        encoder.encode(WEBHOOK_SECRET),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const sigBuffer = await window.crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(rawBody));
      const expectedHex = Array.from(new Uint8Array(sigBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const receivedHex = tamperSignature
        ? `${expectedHex.startsWith('0000') ? '1111' : '0000'}${expectedHex.slice(4)}`
        : expectedHex;

      if (receivedHex !== expectedHex) {
        setWebhookStatus({
          ok: false,
          msg: `HTTP 401: Invalid Razorpay HMAC-SHA256 webhook signature (sig ${receivedHex.slice(0, 16)}...)`,
        });
        return;
      }

      const eventId = `evt_rzp_${expectedHex.slice(0, 12)}`;
      const eventHashBuf = await window.crypto.subtle.digest('SHA-256', encoder.encode(eventId));
      const eventIdHash = Array.from(new Uint8Array(eventHashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const suffix = Math.random().toString(16).slice(2, 6).toUpperCase();
      const orderId = `ORD-WH-${suffix}`;
      const utr = `RZP_WH_${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
      const grossInr = round2(amountInr);
      const feeInr = round2(grossInr * 0.02);
      const gstInr = round2(feeInr * 0.18);
      const tdsInr = round2(grossInr * 0.02);
      const expectedNet = round2(grossInr - feeInr - gstInr - tdsInr);
      const isDispute = webhookEvent === 'payment.dispute.created';
      const settledInr = isDispute ? -grossInr : expectedNet;
      const varianceInr = round2(expectedNet - settledInr);
      const status: SettlementRecord['status'] = isDispute ? 'DISPUTED' : 'VERIFIED';

      const glPostings: SettlementRecord['gl_postings'] = [
        {
          order_id: orderId,
          account_code: '1010',
          account_name: '1010 Razorpay Nodal Bank',
          side: settledInr >= 0 ? 'DEBIT' : 'CREDIT',
          amount_inr: Math.abs(settledInr),
        },
        {
          order_id: orderId,
          account_code: '5120',
          account_name: '5120 Payment Gateway Charges',
          side: 'DEBIT',
          amount_inr: feeInr,
        },
        {
          order_id: orderId,
          account_code: '1410',
          account_name: '1410 GST Input Tax Credit 18%',
          side: 'DEBIT',
          amount_inr: gstInr,
        },
        {
          order_id: orderId,
          account_code: '1420',
          account_name: '1420 TDS Receivable 194C/194J',
          side: 'DEBIT',
          amount_inr: tdsInr,
        },
        {
          order_id: orderId,
          account_code: '1200',
          account_name: '1200 Trade Receivables',
          side: 'CREDIT',
          amount_inr: grossInr,
        },
      ];

      if (Math.abs(varianceInr) >= 0.01) {
        glPostings.push({
          order_id: orderId,
          account_code: '2190',
          account_name: '2190 Unreconciled Suspense',
          side: 'DEBIT',
          amount_inr: round2(grossInr - feeInr - gstInr - tdsInr - settledInr),
        });
      }

      const leafBuf = await window.crypto.subtle.digest(
        'SHA-256',
        encoder.encode(`${orderId}|${utr}|${rawBody}|${expectedHex}`),
      );
      const leafSha256 = Array.from(new Uint8Array(leafBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const nowIso = new Date().toISOString();
      const newRecord: SettlementRecord = {
        id: Date.now(),
        batch_id: batch?.batch_id ?? 'BATCH-20261205-INIT',
        source_channel: 'WEBHOOK_STREAM',
        order_id: orderId,
        counterparty_name: 'Godavari Agro Exports Pvt Ltd',
        gstin: '37AABCG4410P1Z2',
        pan_category: 'COMPANY_2PCT',
        utr,
        currency: 'INR',
        fx_rate: 1.0,
        gross_inr: grossInr,
        gateway_fee_inr: feeInr,
        gst_on_fee_inr: gstInr,
        tds_receivable_inr: tdsInr,
        expected_net_inr: expectedNet,
        settled_inr: settledInr,
        variance_inr: varianceInr,
        status,
        engine_stage: 'WEBHOOK_HMAC_VERIFIED',
        reason_code: isDispute ? 'CHARGEBACK_CLAWBACK' : 'WEBHOOK_SETTLEMENT_VERIFIED',
        analyst_notes: `Ingested verified Razorpay webhook event '${webhookEvent}' (${eventId}).`,
        auditor_notes: `HMAC-SHA256 verified via SubtleCrypto (${expectedHex.slice(0, 16)}...) · Event ${eventId} hashed for idempotency.`,
        gl_postings: glPostings,
        leaf_sha256: leafSha256,
        created_at: nowIso,
      };

      onRecordProcessedWebhookEvent({
        eventId,
        eventIdHash,
        rawBody,
        signatureHex: expectedHex,
        event: webhookEvent,
        amountInr: grossInr,
        orderId,
        utr,
        processedAt: nowIso,
      });

      setWebhookStatus({
        ok: true,
        msg: `HTTP 200: Verified Razorpay HMAC-SHA256 Signature (${expectedHex.slice(0, 16)}...) · ${eventId} → ${orderId} ingested (${status})`,
      });
      await onWebhookIngested(newRecord);
    } catch (err) {
      setWebhookStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Web Crypto HMAC verification failed',
      });
    } finally {
      setSendingWebhook(false);
      setTimeout(() => setActivePulseSource(null), 900);
    }
  };

  const replayLastWebhook = async () => {
    if (!lastWebhookEvent) return;
    setSendingWebhook(true);
    setWebhookStatus(null);
    setActivePulseSource(2);
    try {
      const encoder = new TextEncoder();
      const cryptoKey = await window.crypto.subtle.importKey(
        'raw',
        encoder.encode(WEBHOOK_SECRET),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const sigBuffer = await window.crypto.subtle.sign(
        'HMAC',
        cryptoKey,
        encoder.encode(lastWebhookEvent.rawBody),
      );
      const expectedHex = Array.from(new Uint8Array(sigBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      if (expectedHex !== lastWebhookEvent.signatureHex) {
        setWebhookStatus({
          ok: false,
          msg: 'HTTP 401: Invalid Razorpay HMAC-SHA256 webhook signature on replay',
        });
        return;
      }

      const replayHashBuf = await window.crypto.subtle.digest(
        'SHA-256',
        encoder.encode(lastWebhookEvent.eventId),
      );
      const replayEventIdHash = Array.from(new Uint8Array(replayHashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const alreadyProcessed = processedEventLog.some((e) => e.eventIdHash === replayEventIdHash);
      if (alreadyProcessed) {
        setWebhookStatus({
          ok: true,
          msg: `HTTP 200: Duplicate Event ID Ignored (Idempotent No-Op) — ${lastWebhookEvent.eventId} (hash ${replayEventIdHash.slice(0, 16)}...) already mapped to ${lastWebhookEvent.orderId}; 0 double-postings.`,
        });
        onIdempotentReplayBlocked(lastWebhookEvent);
      }
    } catch (err) {
      setWebhookStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Replay idempotency verification failed',
      });
    } finally {
      setSendingWebhook(false);
      setTimeout(() => setActivePulseSource(null), 900);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadingCsv(true);
    setActivePulseSource(3);
    try {
      await onUploadLedgerReconcile(file);
    } finally {
      setUploadingCsv(false);
      setTimeout(() => setActivePulseSource(null), 900);
    }
  };

  const topologyLanes = [
    { id: 0, label: 'Frankfurter FX Feed', count: channelCounts.LIVE_FX_FEED, color: '#38BDF8', y: 46 },
    { id: 1, label: 'SEC EDGAR XBRL', count: channelCounts.SEC_COUNTERPARTY, color: '#818CF8', y: 112 },
    { id: 2, label: 'Razorpay HMAC Stream', count: channelCounts.WEBHOOK_STREAM, color: '#10B981', y: 178 },
    { id: 3, label: 'ERP CSV / XLSX Drop', count: channelCounts.ERP_CSV_BATCH, color: '#F59E0B', y: 244 },
  ];

  return (
    <div className="space-y-6">
      {/* Visual Centerpiece: Source-to-Queue Pulse Topology */}
      <section className="finops-card rounded-lg p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">02 · Real-World Multi-Source Ingestion</div>
            <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              Source-to-Queue Pulse Topology
            </h2>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            <span>Sync Live External Feeds</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
          {/* Source Nodes Column */}
          <div className="lg:col-span-4 space-y-2.5">
            {topologyLanes.map((lane) => (
              <div
                key={lane.id}
                className="flex items-center justify-between px-3.5 py-2.5 rounded-md border border-[#1E293B] bg-[#0F172A]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: lane.color }}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-medium text-[#F1F5F9] truncate">{lane.label}</span>
                </div>
                <span className="text-xs font-mono tabular-nums text-[#94A3B8] shrink-0">
                  {lane.count} rows
                </span>
              </div>
            ))}
          </div>

          {/* Animated SVG Pulse Topology */}
          <div className="lg:col-span-5">
            <svg viewBox="0 0 420 290" className="w-full h-56 sm:h-64" role="img" aria-label="Source to SQLite staging topology">
              {topologyLanes.map((lane, idx) => {
                const pathD = `M 16 ${lane.y} C 165 ${lane.y}, 235 145, 388 145`;
                const isHighlighted = activePulseSource === lane.id;
                return (
                  <g key={lane.id}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={isHighlighted ? lane.color : '#334155'}
                      strokeWidth={isHighlighted ? 2.5 : 1.5}
                      strokeDasharray={isHighlighted ? undefined : '4 4'}
                    />
                    <motion.circle
                      r={isHighlighted ? 5.5 : 4}
                      fill={lane.color}
                      initial={{ offsetDistance: '0%', opacity: 0.25 }}
                      animate={{
                        cx: [16, 140, 265, 388],
                        cy: [lane.y, lane.y * 0.72 + 145 * 0.28, lane.y * 0.22 + 145 * 0.78, 145],
                        opacity: [0, 1, 1, 0],
                      }}
                      transition={{
                        duration: 2.6,
                        repeat: Infinity,
                        delay: idx * 0.55,
                        ease: 'easeInOut',
                      }}
                    />
                  </g>
                );
              })}

              <rect x="370" y="106" width="40" height="78" rx="8" fill="#0F172A" stroke="#38BDF8" strokeWidth="1.5" />
              <text x="390" y="149" textAnchor="middle" fill="#F1F5F9" fontSize="10" fontFamily="JetBrains Mono">
                DB
              </text>
            </svg>
          </div>

          {/* Staging Queue Target */}
          <div className="lg:col-span-3 border border-[#1E293B] rounded-lg p-4 bg-[#0F172A] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <Database className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
              <span>SQLite Staging Ledger</span>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-[#94A3B8]">
                <span>Active Batch</span>
                <span className="font-mono text-[#F1F5F9]">{batch?.batch_id ?? '--'}</span>
              </div>
              <div className="flex justify-between text-[#94A3B8]">
                <span>Queued Records</span>
                <span className="font-mono tabular-nums text-[#F1F5F9]">{records.length}</span>
              </div>
              <div className="flex justify-between text-[#94A3B8]">
                <span>Merkle Root</span>
                <span className="font-mono text-[#10B981]">
                  {batch?.merkle_root ? shortHash(batch.merkle_root, 8, 6) : '--'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4 Live Connectors Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. Frankfurter Central Bank FX API */}
        <section className="finops-card rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Globe className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">Frankfurter Central Bank FX API</h3>
                <div className="text-xs text-[#94A3B8] font-mono">
                  {fxFeed?.live ? 'Live Market Feed' : 'Cached Benchmark'} · As of {fxFeed?.as_of ?? '--'}
                </div>
              </div>
            </div>
            <span className="text-xs font-mono text-[#10B981] font-medium">INR Base</span>
          </div>

          <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded-md bg-[#0F172A]">
            {(['USD', 'EUR', 'GBP'] as const).map((curr) => {
              const rate = fxFeed?.rates_to_inr?.[curr];
              return (
                <div key={curr} className="px-4 py-2.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-[#F1F5F9]">{curr} / INR</div>
                    <div className="text-[11px] text-[#64748B]">Cross-border settlement conversion</div>
                  </div>
                  <FxSparkline points={FX_SPARKLINE_SERIES[curr]} latest={rate} />
                  <div className="text-sm font-mono font-semibold tabular-nums text-[#38BDF8]">
                    ₹{rate ? rate.toFixed(4) : '--'}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 2. SEC EDGAR Counterparty Feed */}
        <section className="finops-card rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">
                  {secFeed?.entity_name ?? 'SEC EDGAR Enterprise Counterparty'}
                </h3>
                <div className="text-xs text-[#94A3B8] font-mono tabular-nums">
                  CIK {secFeed?.cik ?? '0001067491'} · {secFeed?.live ? 'Live XBRL API' : 'Cached Filing'}
                </div>
              </div>
            </div>
            <span className="text-xs font-mono text-[#38BDF8] font-medium">Form 20-F</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {Object.entries(secFeed?.metrics ?? {})
              .slice(0, 4)
              .map(([tag, metric]) => (
                <div key={tag} className="p-3 bg-[#0F172A] border border-[#1E293B] rounded-md">
                  <div className="text-[11px] text-[#94A3B8] truncate">{tag}</div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-[#F1F5F9]">
                    ${(metric.val / 1_000_000_000).toFixed(2)}B
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[#64748B]">
                    {metric.form} · {metric.end}
                  </div>
                </div>
              ))}
          </div>
        </section>

        {/* 3. Razorpay HMAC Webhook Simulator */}
        <section className="finops-card rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Webhook className="w-4 h-4 text-[#10B981]" strokeWidth={1.75} />
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">Razorpay HMAC-SHA256 Webhook Simulator</h3>
                <div className="text-xs text-[#94A3B8]">
                  Signs &amp; verifies raw JSON payload via Web Crypto HMAC-SHA256 (window.crypto.subtle)
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <select
              aria-label="Razorpay Webhook Event"
              value={webhookEvent}
              onChange={(e) =>
                setWebhookEvent(e.target.value as 'settlement.processed' | 'payment.dispute.created')
              }
              className="px-3 py-2 text-xs border border-[#1E293B] rounded-md bg-[#0F172A] text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
            >
              <option value="settlement.processed" className="bg-[#0F172A] text-[#F1F5F9]">
                settlement.processed
              </option>
              <option value="payment.dispute.created" className="bg-[#0F172A] text-[#F1F5F9]">
                payment.dispute.created
              </option>
            </select>

            <input
              aria-label="Webhook Gross Amount INR"
              type="number"
              value={webhookAmount}
              onChange={(e) => setWebhookAmount(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-[#0F172A] border border-[#1E293B] rounded-md text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
              placeholder="Amount in INR"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={sendingWebhook}
              onClick={() => triggerWebhook(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Send Signed Event</span>
            </button>
            <button
              type="button"
              disabled={sendingWebhook || !lastWebhookEvent}
              onClick={() => void replayLastWebhook()}
              title={
                lastWebhookEvent
                  ? `Replay ${lastWebhookEvent.eventId} to verify idempotency replay guard`
                  : 'Send a signed event first to test idempotent replay protection'
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#38BDF8] bg-[#0F172A] hover:bg-[#1E293B] border border-[#38BDF8]/40 disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Replay Last Event (Idempotency Test)</span>
            </button>
            <button
              type="button"
              disabled={sendingWebhook}
              onClick={() => triggerWebhook(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#F43F5E] bg-[#F43F5E]/15 hover:bg-[#F43F5E]/25 border border-[#F43F5E]/30 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Test Bad HMAC</span>
            </button>
          </div>

          {webhookStatus && (
            <div
              className={`flex items-start gap-2 p-3 text-xs font-mono rounded-md border ${
                webhookStatus.ok
                  ? 'bg-[#10B981]/15 border-[#10B981]/30 text-[#10B981]'
                  : 'bg-[#F43F5E]/15 border-[#F43F5E]/30 text-[#F43F5E]'
              }`}
            >
              {webhookStatus.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#10B981]" strokeWidth={1.75} />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#F43F5E]" strokeWidth={1.75} />
              )}
              <span className="break-words">{webhookStatus.msg}</span>
            </div>
          )}

          {/* Idempotency Event Cache Inspector */}
          <div className="p-3 bg-[#0F172A] border border-[#1E293B] rounded-md space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#F1F5F9]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" strokeWidth={1.75} />
                <span>Idempotency Replay Guard (event_id SHA-256 Store)</span>
              </span>
              <span className="font-mono tabular-nums text-[#94A3B8]">
                {processedEventLog.length} committed · {idempotencyBlockedCount} duplicate replays blocked
              </span>
            </div>

            {processedEventLog.length === 0 ? (
              <div className="text-[11px] text-[#64748B]">
                Send a signed event to record its SHA-256 event_id digest, then click Replay Last Event (Idempotency Test).
              </div>
            ) : (
              <div className="divide-y divide-[#1E293B] border-t border-[#1E293B] pt-1">
                {processedEventLog.slice(0, 3).map((evt) => (
                  <div
                    key={evt.eventIdHash}
                    className="py-1.5 flex items-center justify-between gap-3 text-[11px] font-mono tabular-nums"
                  >
                    <span className="text-[#38BDF8] truncate">
                      {evt.eventId} → {evt.orderId} ({evt.event})
                    </span>
                    <span className="text-[#10B981] shrink-0">sha256:{shortHash(evt.eventIdHash, 8, 6)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 4. Custom CSV/Excel Header Auto-Mapper & Statement Dropzone */}
        <section className="finops-card rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileSpreadsheet className="w-4 h-4 text-[#F59E0B] shrink-0" strokeWidth={1.75} />
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">Custom CSV / Excel Header Auto-Mapper</h3>
                <div className="text-xs text-[#94A3B8]">
                  Auto-maps arbitrary bank or ERP headers into the canonical Pydantic schema &amp; triggers 4-stage reconciliation
                </div>
              </div>
            </div>
            <a
              href="/api/sample-ledger.csv"
              download="external_bank_statement_sample.csv"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] rounded transition-colors whitespace-nowrap"
            >
              <Download className="w-3 h-3 text-[#38BDF8]" strokeWidth={1.75} />
              <span>Sample Arbitrary CSV</span>
            </a>
          </div>

          {schemaMapping ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#10B981]/15 border border-[#10B981]/30 rounded-md text-xs">
                <div className="flex items-center gap-2 text-[#10B981]">
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" strokeWidth={1.75} />
                  <span className="font-semibold text-[#F1F5F9]">{schemaMapping.filename}</span>
                  <span className="font-mono tabular-nums text-[#10B981]">
                    · {schemaMapping.mappings.length} fields mapped · {schemaMapping.row_count} rows reconciled
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onInspectEngine}
                  className="inline-flex items-center gap-1 font-medium text-[#38BDF8] hover:text-[#7DD3FC] whitespace-nowrap"
                >
                  <span>Inspect 4-Stage Run</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              </div>

              <div className="max-h-52 overflow-y-auto border border-[#1E293B] rounded-md divide-y divide-[#1E293B] bg-[#0F172A]">
                {schemaMapping.mappings.map((m) => (
                  <div
                    key={`${m.source_column}-${m.canonical_field}`}
                    className="px-3 py-2 grid grid-cols-12 items-center gap-2 text-[11px]"
                  >
                    <div className="col-span-5 min-w-0">
                      <div className="font-mono font-medium text-[#F1F5F9] truncate" title={m.source_column}>
                        {m.source_column}
                      </div>
                      {m.sample_value && (
                        <div className="font-mono text-[10px] text-[#64748B] truncate">e.g. {m.sample_value}</div>
                      )}
                    </div>

                    <div className="col-span-2 flex flex-col items-center">
                      <svg viewBox="0 0 64 12" className="w-14 h-3" aria-hidden="true">
                        <line x1="2" y1="6" x2="58" y2="6" stroke="#10B981" strokeWidth="1.5" />
                        <circle cx="4" cy="6" r="2.5" fill="#10B981" />
                        <polygon points="56,3 62,6 56,9" fill="#10B981" />
                      </svg>
                      <span className="font-mono tabular-nums text-[10px] text-[#10B981]">
                        {Math.round(m.confidence * 100)}%
                      </span>
                    </div>

                    <div className="col-span-5 min-w-0 text-right">
                      <div className="font-mono font-semibold text-[#38BDF8] truncate">{m.canonical_field}</div>
                      <div className="font-mono text-[10px] text-[#64748B] truncate">{m.schema_type}</div>
                    </div>
                  </div>
                ))}
              </div>

              {schemaMapping.unmapped_headers.length > 0 && (
                <div className="text-[11px] font-mono text-[#64748B]">
                  Ignored extra headers: {schemaMapping.unmapped_headers.join(', ')}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2 items-center text-[11px] font-mono bg-[#0F172A] border border-[#1E293B] rounded-md p-3">
              <div className="space-y-1.5 text-[#94A3B8]">
                <div className="px-2 py-1 bg-[#111827] border border-[#1E293B] rounded">Merchant Order / Inv #</div>
                <div className="px-2 py-1 bg-[#111827] border border-[#1E293B] rounded">Bank RRN / UTR</div>
                <div className="px-2 py-1 bg-[#111827] border border-[#1E293B] rounded">Gross / TDS Section</div>
              </div>
              <svg viewBox="0 0 80 72" className="w-full h-16" aria-hidden="true">
                <line x1="4" y1="12" x2="76" y2="12" stroke="#38BDF8" strokeWidth="1.5" />
                <line x1="4" y1="36" x2="76" y2="36" stroke="#10B981" strokeWidth="1.5" />
                <line x1="4" y1="60" x2="76" y2="60" stroke="#F59E0B" strokeWidth="1.5" />
              </svg>
              <div className="space-y-1.5 text-[#F1F5F9] font-medium">
                <div className="px-2 py-1 bg-[#111827] border border-[#38BDF8]/30 rounded">SettlementAudit.order_id</div>
                <div className="px-2 py-1 bg-[#111827] border border-[#10B981]/30 rounded">SettlementAudit.utr</div>
                <div className="px-2 py-1 bg-[#111827] border border-[#F59E0B]/30 rounded">TDS 194C / 194J</div>
              </div>
            </div>
          )}

          <label className="flex items-center justify-center gap-2 border border-dashed border-[#334155] hover:border-[#38BDF8] bg-[#0F172A] rounded-md p-4 cursor-pointer transition-colors">
            <Upload className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
            <span className="text-xs font-medium text-[#F1F5F9]">
              {uploadingCsv
                ? 'Auto-mapping headers & running 4-stage engine...'
                : 'Upload any .csv or .xlsx statement to auto-map headers & reconcile'}
            </span>
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handleFileUpload(file);
              }}
            />
          </label>
        </section>
      </div>
    </div>
  );
}
