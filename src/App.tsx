import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Menu, X } from 'lucide-react';
import type {
  AuditTrailResponse,
  BatchListItem,
  BatchSummary,
  ConnectionStatus,
  FeedsStatusResponse,
  PdfVerifyResult,
  RecoveryTicket,
  SchemaMappingResult,
  SettlementRecord,
} from './types';
import { safeNumber } from './utils/formatters';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KpiStrip } from './components/KpiStrip';
import { ToastStack, type ToastItem } from './components/ToastStack';
import {
  DEFAULT_FALLBACK_FEEDS,
  isAuditTrailResponse,
  isFeedsStatusResponse,
  safeFetch,
} from './utils/safeApi';
import {
  buildFourTrapStressTestRecords,
  computeMerkleRootClient,
  sha256HexClient,
} from './utils/stressTest';
import { OverviewTab } from './tabs/OverviewTab';
import { LiveFeedsTab } from './tabs/LiveFeedsTab';
import { ReconciliationEngineTab } from './tabs/ReconciliationEngineTab';
import { RupeeWaterfallTab } from './tabs/RupeeWaterfallTab';
import { GeneralLedgerTab } from './tabs/GeneralLedgerTab';
import { InvoiceOcrTab } from './tabs/InvoiceOcrTab';
import { ExceptionQueueTab } from './tabs/ExceptionQueueTab';
import { AnalyticsCopilotTab } from './tabs/AnalyticsCopilotTab';

export type TabKey =
  | 'pulse'
  | 'streams'
  | 'engine'
  | 'waterfall'
  | 'ledger'
  | 'ocr'
  | 'quarantine'
  | 'copilot';

const TABS: Array<{ key: TabKey; num: string; shortcut: string; label: string }> = [
  { key: 'pulse', num: '01', shortcut: '1', label: 'Treasury Pulse' },
  { key: 'streams', num: '02', shortcut: '2', label: 'Settlement Streams' },
  { key: 'engine', num: '03', shortcut: '3', label: 'Verification Engine' },
  { key: 'waterfall', num: '04', shortcut: '4', label: 'Rupee Waterfall' },
  { key: 'ledger', num: '05', shortcut: '5', label: 'ICAI Ledger' },
  { key: 'ocr', num: '06', shortcut: '6', label: '3-Way OCR Match' },
  { key: 'quarantine', num: '07', shortcut: '7', label: 'Quarantine & Disputes' },
  { key: 'copilot', num: '08', shortcut: '8', label: 'Audit Copilot & Guardrails' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('pulse');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedExceptionId, setSelectedExceptionId] = useState<number | null>(null);
  const [records, setRecords] = useState<SettlementRecord[]>([]);
  const [batch, setBatch] = useState<BatchSummary | null>(null);
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const [feeds, setFeeds] = useState<FeedsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('live');
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Lifted tab state so switching modules never loses work and stays synced with SQLite
  const [pdfResult, setPdfResult] = useState<PdfVerifyResult | null>(null);
  const [schemaMapping, setSchemaMapping] = useState<SchemaMappingResult | null>(null);
  const [copilotAnswer, setCopilotAnswer] = useState<string | null>(null);
  const [copilotMeta, setCopilotMeta] = useState<string | null>(null);
  const [lastWebhookEvent, setLastWebhookEvent] = useState<{
    eventId: string;
    eventIdHash: string;
    rawBody: string;
    signatureHex: string;
    event: 'settlement.processed' | 'payment.dispute.created';
    amountInr: number;
    orderId: string;
    utr: string;
    processedAt: string;
  } | null>(null);
  const [processedEventLog, setProcessedEventLog] = useState<
    Array<{
      eventId: string;
      eventIdHash: string;
      orderId: string;
      event: string;
      processedAt: string;
    }>
  >([]);
  const [idempotencyBlockedCount, setIdempotencyBlockedCount] = useState(0);
  const [stressTestActive, setStressTestActive] = useState(false);
  const [stressTestRunning, setStressTestRunning] = useState(false);
  const [recoveryTickets, setRecoveryTickets] = useState<RecoveryTicket[]>([]);
  const [policyAuditLogs, setPolicyAuditLogs] = useState<
    Array<{
      id: string;
      decision: 'APPROVED' | 'REJECTED';
      summary: string;
      newTolerance: string;
      timestamp: string;
      sha256: string;
    }>
  >([]);

  // Policy-as-Code parameters shared across Verification Engine, Feeds upload, and Audit Copilot & Guardrails
  const [toleranceInr, setToleranceInr] = useState('0.01');
  const [strictPanTds, setStrictPanTds] = useState(true);
  const [quarantineDuplicates, setQuarantineDuplicates] = useState(true);
  const [allowLlm, setAllowLlm] = useState(false);
  const [policyRevision, setPolicyRevision] = useState(0);
  const policyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runReconcileRef = useRef<(uploadedFile?: File) => Promise<void>>(async () => {});
  const lastServerMerkleRef = useRef<string | null>(null);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    [],
  );

  const loadFeeds = useCallback(async () => {
    const res = await safeFetch<FeedsStatusResponse>('/api/feeds/status', {
      timeoutMs: 5000,
      cacheKey: 'feeds:status',
      validate: isFeedsStatusResponse,
      fallbackData: DEFAULT_FALLBACK_FEEDS,
    });
    if (res.ok && res.data) {
      setFeeds(res.data);
      const degraded = res.source === 'cache' || !res.data.fx_feed.live || !res.data.sec_edgar_feed.live;
      setConnectionStatus(degraded ? 'cache' : 'live');
    } else {
      setConnectionStatus('cache');
    }
  }, []);

  const loadAuditTrail = useCallback(async (targetBatchId?: string) => {
    const qs = targetBatchId ? `?batch_id=${encodeURIComponent(targetBatchId)}` : '';
    const res = await safeFetch<AuditTrailResponse>(`/api/audit-trail${qs}`, {
      timeoutMs: 5000,
      cacheKey: `audit:${targetBatchId || 'latest'}`,
      validate: isAuditTrailResponse,
    });
    if (!res.ok || !res.data) {
      setConnectionStatus('cache');
      throw new Error(res.error || 'Failed to load SQLite audit trail');
    }
    if (res.source === 'cache') {
      setConnectionStatus('cache');
    }
    lastServerMerkleRef.current = res.data.batch?.merkle_root ?? null;
    setBatch(res.data.batch);
    setBatches(res.data.batches || []);
    setRecords(res.data.records || []);
  }, []);

  const syncAll = useCallback(
    async (targetBatchId?: string) => {
      await Promise.all([loadFeeds(), loadAuditTrail(targetBatchId)]);
    },
    [loadFeeds, loadAuditTrail],
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await syncAll();
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Initialization error');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [syncAll]);

  // Lightweight visibility-aware HTTP fetch polling for external webhooks (no raw WebSockets)
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || reconciling || !batch) return;
      const res = await safeFetch<FeedsStatusResponse>('/api/feeds/status', {
        timeoutMs: 5000,
        cacheKey: 'feeds:status',
        validate: isFeedsStatusResponse,
      });
      if (!res.ok || !res.data) {
        setConnectionStatus('cache');
        return;
      }
      const data = res.data;
      setFeeds(data);
      const degraded = res.source === 'cache' || !data.fx_feed.live || !data.sec_edgar_feed.live;
      setConnectionStatus(degraded ? 'cache' : 'live');
      if (
        !stressTestActive &&
        res.source === 'live' &&
        data.latest_batch &&
        data.latest_batch.batch_id === batch.batch_id &&
        lastServerMerkleRef.current !== null &&
        data.latest_batch.merkle_root !== lastServerMerkleRef.current
      ) {
        await loadAuditTrail(batch.batch_id);
      }
    }, 12000);
    return () => clearInterval(timer);
  }, [batch, reconciling, stressTestActive, loadAuditTrail]);

  // Keyboard tab navigation (keys 1-8 and 0->pulse) & Escape for mobile drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (e.key === '0') {
        setActiveTab('pulse');
        setMobileNavOpen(false);
        return;
      }
      const matched = TABS.find((t) => t.shortcut === e.key);
      if (matched) {
        setActiveTab(matched.key);
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const runReconcile = async (uploadedFile?: File) => {
    if (policyTimerRef.current) {
      clearTimeout(policyTimerRef.current);
      policyTimerRef.current = null;
    }
    setReconciling(true);
    setError(null);
    try {
      const formData = new FormData();
      const parsedTolerance = Number(toleranceInr);
      const safeTolerance =
        toleranceInr.trim() !== '' && Number.isFinite(parsedTolerance) && parsedTolerance >= 0
          ? parsedTolerance
          : 0.01;
      formData.append('max_tolerance_inr', String(safeTolerance));
      formData.append('strict_pan_tds', String(strictPanTds));
      formData.append('quarantine_duplicates', String(quarantineDuplicates));
      formData.append('allow_llm', String(allowLlm));
      if (uploadedFile) {
        formData.append('file', uploadedFile);
      }

      const res = await safeFetch<{
        summary: { batch_id: string; verified_count: number; exception_count: number };
        merkle_root: string;
        schema_mapping?: SchemaMappingResult | null;
      }>('/api/reconcile', {
        method: 'POST',
        timeoutMs: 10000,
        body: formData,
      });
      if (!res.ok || !res.data?.summary) {
        throw new Error(res.error || 'Reconciliation failed');
      }
      const data = res.data;

      setCopilotAnswer(null);
      setCopilotMeta(null);
      if (uploadedFile && data.schema_mapping) {
        setSchemaMapping(data.schema_mapping);
      } else if (!uploadedFile) {
        setSchemaMapping(null);
      }
      setStressTestActive(false);
      await syncAll(data.summary.batch_id);
      pushToast({
        title: uploadedFile
          ? `Auto-Mapped & Reconciled (${data.schema_mapping?.mappings?.length ?? 0} fields)`
          : `Reconciled ${data.summary.batch_id}`,
        detail: `${data.summary.verified_count} verified · ${data.summary.exception_count} quarantined`,
        digest: data.merkle_root,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconciliation error';
      setError(msg);
      pushToast({ title: 'Reconciliation Failed', detail: msg, tone: 'error' });
    } finally {
      setReconciling(false);
    }
  };
  runReconcileRef.current = runReconcile;

  useEffect(() => {
    if (policyRevision === 0) return;
    const parsed = Number(toleranceInr);
    if (toleranceInr.trim() === '' || !Number.isFinite(parsed) || parsed < 0) return;

    if (policyTimerRef.current) {
      clearTimeout(policyTimerRef.current);
    }
    policyTimerRef.current = setTimeout(() => {
      policyTimerRef.current = null;
      void runReconcileRef.current();
    }, 350);

    return () => {
      if (policyTimerRef.current) {
        clearTimeout(policyTimerRef.current);
        policyTimerRef.current = null;
      }
    };
  }, [policyRevision, toleranceInr]);

  const handleWebhookIngested = async (newRecord: SettlementRecord) => {
    setCopilotAnswer(null);
    setCopilotMeta(null);

    const nextRecords = [...records, newRecord];
    setRecords(nextRecords);

    // Recompute batch SHA-256 Merkle root in browser SubtleCrypto
    let layer = nextRecords.map((r) => r.leaf_sha256);
    const enc = new TextEncoder();
    const sha256Hex = async (input: string) => {
      const buf = await window.crypto.subtle.digest('SHA-256', enc.encode(input));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };
    while (layer.length > 1) {
      if (layer.length % 2 === 1) layer = [...layer, layer[layer.length - 1]];
      const nextLayer: string[] = [];
      for (let i = 0; i < layer.length; i += 2) {
        nextLayer.push(await sha256Hex(`${layer[i]}|${layer[i + 1]}`));
      }
      layer = nextLayer;
    }
    const nextMerkle = layer[0] ?? (batch?.merkle_root ?? '');

    setBatch((prev) => {
      if (!prev) return prev;
      const isExc = newRecord.status === 'EXCEPTION' || newRecord.status === 'DISPUTED';
      const extraLeakage = isExc ? Math.abs(newRecord.variance_inr) : 0;
      return {
        ...prev,
        merkle_root: nextMerkle,
        manifest_merkle_root: nextMerkle,
        integrity_verified: true,
        record_count: nextRecords.length,
        verified_count: prev.verified_count + (isExc ? 0 : 1),
        exception_count: prev.exception_count + (isExc ? 1 : 0),
        leakage_blocked_inr: Number((prev.leakage_blocked_inr + extraLeakage).toFixed(2)),
      };
    });

    pushToast({
      title: `Webhook Verified & Ingested (${newRecord.order_id})`,
      detail: `Status ${newRecord.status} · Merkle root updated`,
      digest: newRecord.leaf_sha256,
      tone: newRecord.status === 'VERIFIED' ? 'success' : 'warning',
    });
  };

  const handlePdfVerifiedSync = async (result: PdfVerifyResult) => {
    setCopilotAnswer(null);
    setCopilotMeta(null);
    await syncAll(batch?.batch_id);
    pushToast({
      title: `3-Way PDF Check: ${result.status}`,
      detail: result.extracted_pdf.order_id
        ? `Order ${result.extracted_pdf.order_id} (${result.matched ? 'all connectors matched' : 'discrepancy flagged'})`
        : 'No matching ERP order found in SQLite',
      digest: result.ledger_record?.leaf_sha256,
      tone: result.matched ? 'success' : 'warning',
    });
  };

  const handleRunStressTest = async () => {
    if (stressTestRunning) return;
    setStressTestRunning(true);
    setError(null);
    try {
      const targetBatchId = batch?.batch_id ?? 'BATCH-20261205-INIT';
      const baseRecords = records.filter((r) => r.source_channel !== 'STRESS_TEST');
      const stressRecords = await buildFourTrapStressTestRecords(targetBatchId);
      const nextRecords = [...baseRecords, ...stressRecords];
      const nextMerkle = await computeMerkleRootClient(nextRecords.map((r) => r.leaf_sha256));

      const nextVerified = nextRecords.filter(
        (r) => r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED',
      ).length;
      const nextExceptions = nextRecords.filter(
        (r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED',
      ).length;
      const baseLeakage = baseRecords
        .filter((r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED')
        .reduce((s, r) => s + Math.abs(r.variance_inr), 0);
      const stressLeakage = 54270.0; // ORD-9001 (1,770) + ORD-9003 (7,500) + ORD-9004-DUP (45,000)

      setCopilotAnswer(null);
      setCopilotMeta(null);
      setRecords(nextRecords);
      setBatch((prev) =>
        prev
          ? {
              ...prev,
              merkle_root: nextMerkle,
              manifest_merkle_root: nextMerkle,
              integrity_verified: true,
              record_count: nextRecords.length,
              verified_count: nextVerified,
              exception_count: nextExceptions,
              leakage_blocked_inr: Number((baseLeakage + stressLeakage).toFixed(2)),
            }
          : prev,
      );
      setStressTestActive(true);
      pushToast({
        title: '4-Trap Live Stress Test Complete',
        detail: '5 subset-sum verified · 3 traps quarantined (₹54,270.00 leakage blocked)',
        digest: nextMerkle,
        tone: 'warning',
      });
    } finally {
      setStressTestRunning(false);
    }
  };

  const handleResetCleanBatch = async () => {
    setStressTestRunning(true);
    setError(null);
    try {
      setStressTestActive(false);
      setCopilotAnswer(null);
      setCopilotMeta(null);
      await syncAll(batch?.batch_id);
      pushToast({
        title: 'Clean Batch Restored',
        detail: `Restored persisted SQLite state for ${batch?.batch_id ?? 'active batch'}`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reset clean batch';
      setError(msg);
    } finally {
      setStressTestRunning(false);
    }
  };

  const handleResolve = async (
    auditId: number,
    action: 'CONTROLLER_APPROVED' | 'DISPUTED' | 'RECOVERY_SUBMITTED',
    controllerNote: string,
  ) => {
    setError(null);
    const targetRecord = records.find((r) => r.id === auditId);
    const claimAmount = targetRecord
      ? Math.abs(safeNumber(targetRecord.variance_inr, 0)) > 0
        ? Math.abs(safeNumber(targetRecord.variance_inr, 0))
        : Math.abs(safeNumber(targetRecord.settled_inr, 0))
      : 0;
    const nowIso = new Date().toISOString();
    const ticketId = `RCV-RZP-${Date.now().toString().slice(-6)}`;
    const resolvedNote =
      action === 'RECOVERY_SUBMITTED'
        ? `[${ticketId} @ ${nowIso}] ${controllerNote || 'Automated Razorpay fee-clawback / dispute recovery packet submitted.'}`
        : controllerNote;

    // Handle in-memory synthetic stress-test records cleanly without hitting SQLite
    if (auditId >= 900000) {
      if (!targetRecord) return;
      const updatedLeaf = await sha256HexClient(
        `${targetRecord.order_id}|${targetRecord.utr}|${action}|${resolvedNote || 'controller-signoff'}`,
      );
      const nextReason =
        action === 'DISPUTED'
          ? 'DISPUTE_NOTICE_ISSUED'
          : action === 'RECOVERY_SUBMITTED'
            ? 'RECOVERY_CLAIM_SUBMITTED'
            : 'CONTROLLER_APPROVED_VARIANCE';

      const nextRecords = records.map((r) =>
        r.id === auditId
          ? {
              ...r,
              status: action,
              reason_code: nextReason,
              auditor_notes:
                action === 'RECOVERY_SUBMITTED'
                  ? resolvedNote
                  : `[Controller Decision: ${action}] ${controllerNote || 'Reviewed and signed off in Quarantine Workbench.'}`,
              leaf_sha256: updatedLeaf,
            }
          : r,
      );
      const nextMerkle = await computeMerkleRootClient(nextRecords.map((r) => r.leaf_sha256));
      const nextVerified = nextRecords.filter(
        (r) => r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED',
      ).length;
      const nextExceptions = nextRecords.filter(
        (r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED',
      ).length;

      setRecords(nextRecords);
      setBatch((prev) =>
        prev
          ? {
              ...prev,
              merkle_root: nextMerkle,
              manifest_merkle_root: nextMerkle,
              record_count: nextRecords.length,
              verified_count: nextVerified,
              exception_count: nextExceptions,
            }
          : prev,
      );
      if (action === 'RECOVERY_SUBMITTED') {
        setRecoveryTickets((prev) => [
          {
            ticketId,
            auditId,
            orderId: targetRecord.order_id,
            utr: targetRecord.utr,
            gstin: targetRecord.gstin,
            counterpartyName: targetRecord.counterparty_name,
            category: targetRecord.reason_code,
            claimAmountInr: claimAmount,
            submittedAt: nowIso,
            leafSha256: updatedLeaf,
          },
          ...prev.filter((t) => t.auditId !== auditId),
        ]);
      }
      pushToast({
        title:
          action === 'RECOVERY_SUBMITTED'
            ? `Recovery Claim Submitted (${ticketId})`
            : `${targetRecord.order_id} · ${action === 'CONTROLLER_APPROVED' ? 'Approved' : 'Disputed'}`,
        detail:
          action === 'RECOVERY_SUBMITTED'
            ? `${targetRecord.order_id} · Claimed ₹${claimAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : 'Stress-test decision committed & Merkle tree recomputed',
        digest: updatedLeaf,
        tone: action === 'DISPUTED' ? 'warning' : 'success',
      });
      return;
    }

    const res = await safeFetch<{ record: SettlementRecord; merkle_root: string }>('/api/resolve', {
      method: 'POST',
      timeoutMs: 6000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audit_id: auditId,
        action,
        controller_note: resolvedNote,
      }),
    });
    if (!res.ok || !res.data?.record) {
      const msg = res.error || 'Failed to commit resolution';
      setError(msg);
      pushToast({ title: 'Sign-Off Failed', detail: msg, tone: 'error' });
      return;
    }
    const data = res.data;
    if (action === 'RECOVERY_SUBMITTED') {
      setRecoveryTickets((prev) => [
        {
          ticketId,
          auditId,
          orderId: data.record.order_id,
          utr: data.record.utr,
          gstin: data.record.gstin,
          counterpartyName: data.record.counterparty_name,
          category: data.record.reason_code,
          claimAmountInr: claimAmount,
          submittedAt: nowIso,
          leafSha256: data.record.leaf_sha256,
        },
        ...prev.filter((t) => t.auditId !== auditId),
      ]);
    }
    setCopilotAnswer(null);
    setCopilotMeta(null);
    await syncAll(batch?.batch_id);
    pushToast({
      title:
        action === 'RECOVERY_SUBMITTED'
          ? `Recovery Claim Submitted (${ticketId})`
          : `${data.record.order_id} · ${action === 'CONTROLLER_APPROVED' ? 'Approved' : 'Disputed'}`,
      detail:
        action === 'RECOVERY_SUBMITTED'
          ? `${data.record.order_id} · ₹${claimAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} logged to Acct 1430`
          : 'Committed to SQLite & Merkle tree recomputed',
      digest: data.record.leaf_sha256,
      tone: action === 'DISPUTED' ? 'warning' : 'success',
    });
  };

  const handlePolicyDecision = async (
    decision: 'APPROVED' | 'REJECTED',
    proposedTolerance: string,
    summary: string,
  ) => {
    const timestamp = new Date().toISOString();
    const sha256 = await sha256HexClient(
      `POLICY_${decision}|${proposedTolerance}|${timestamp}|${batch?.merkle_root ?? ''}`,
    );
    const entry = {
      id: `POL-${Date.now().toString().slice(-5)}`,
      decision,
      summary,
      newTolerance: proposedTolerance,
      timestamp,
      sha256,
    };
    setPolicyAuditLogs((prev) => [entry, ...prev.slice(0, 4)]);
    if (decision === 'APPROVED') {
      setToleranceInr(proposedTolerance);
      setPolicyRevision((n) => n + 1);
    }
    pushToast({
      title:
        decision === 'APPROVED'
          ? `Policy Patch Approved (₹${proposedTolerance})`
          : 'Policy Patch Rejected (Strict Guardrail Retained)',
      detail: `Audit entry ${entry.id} sealed with SHA-256 digest`,
      digest: sha256,
      tone: decision === 'APPROVED' ? 'success' : 'warning',
    });
  };

  const exportUrl = batch ? `/api/export-xlsx?batch_id=${encodeURIComponent(batch.batch_id)}` : '/api/export-xlsx';
  const activeTabInfo = TABS.find((t) => t.key === activeTab) ?? TABS[0];

  const unresolvedCount = records.filter(
    (r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED',
  ).length;

  const recoveredRecords = records.filter((r) => r.status === 'RECOVERY_SUBMITTED');
  const recoveryTotalInr = recoveredRecords.reduce(
    (sum, r) =>
      sum +
      (Math.abs(safeNumber(r.variance_inr, 0)) > 0
        ? Math.abs(safeNumber(r.variance_inr, 0))
        : Math.abs(safeNumber(r.settled_inr, 0))),
    0,
  );
  const recoveryClaimCount = Math.max(recoveredRecords.length, recoveryTickets.length);

  return (
    <div className="min-h-screen bg-[#0B1120] text-[#F1F5F9]">
      {/* Mobile Drawer Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-30 bg-[#070B14]/75 backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Fixed 250px Obsidian-Navy Left Vertical Sidebar */}
      <aside
        aria-label="Sovereign Treasury Sidebar"
        className={`fixed inset-y-0 left-0 z-40 w-[250px] bg-[#070B14] border-r border-[#1E293B] flex flex-col transition-transform duration-200 ease-out lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Sidebar Header Brand Block */}
        <div className="px-5 py-5 border-b border-[#1E293B] flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#0284C7]/20 border border-[#38BDF8]/40 text-[#F1F5F9] font-bold text-xs tracking-tight flex items-center justify-center shrink-0">
              AFC
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-bold tracking-tight text-[#F1F5F9] leading-tight truncate">
                FinanceOS
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" aria-hidden="true" />
                <span className="text-[12px] text-[#94A3B8] leading-tight truncate">Nodal Ledger Live</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
            className="lg:hidden p-1.5 rounded-md text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B] transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* 8-Module Numbered FinOps Navigation List */}
        <nav className="flex-1 overflow-y-auto px-3 py-5" aria-label="Sovereign Treasury Modules">
          <div className="px-3 mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            TREASURY MODULES
          </div>
          <div className="space-y-1" role="tablist" aria-orientation="vertical">
            {TABS.map((tab, idx) => {
              const isActive = activeTab === tab.key;
              const badgeCount =
                tab.key === 'quarantine' ? Math.max(unresolvedCount, batch?.exception_count ?? 0) : 0;

              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-keyshortcuts={tab.shortcut}
                  onClick={() => {
                    setActiveTab(tab.key);
                    setMobileNavOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setActiveTab(TABS[(idx + 1) % TABS.length].key);
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length].key);
                    }
                  }}
                  className={`w-full flex items-center justify-between py-2.5 px-3 rounded-lg text-[13px] text-left whitespace-nowrap transition-all border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] ${
                    isActive
                      ? 'bg-[#0284C7]/15 border-[#38BDF8]/40 font-semibold text-[#38BDF8] shadow-[0_0_16px_rgba(56,189,248,0.1)]'
                      : 'border-transparent font-medium text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#111827]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0 truncate">
                    <span
                      className={`font-mono text-[11px] tabular-nums shrink-0 ${
                        isActive ? 'text-[#38BDF8]' : 'text-[#64748B]'
                      }`}
                    >
                      {tab.num}
                    </span>
                    <span className="truncate">{tab.label}</span>
                  </span>
                  {badgeCount > 0 && (
                    <span className="ml-2 px-1.5 py-0.5 text-[10px] font-mono tabular-nums font-semibold rounded bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/30 shrink-0">
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Sidebar Footer: Active Batch, Feed Telemetry & Compliance Export */}
        <div className="px-4 py-4 border-t border-[#1E293B] space-y-3 bg-[#070B14]">
          {batches.length > 0 && (
            <div>
              <label
                htmlFor="sidebar-batch-select"
                className="block text-[11px] font-medium text-[#64748B] mb-1"
              >
                Active Audit Batch
              </label>
              <select
                id="sidebar-batch-select"
                aria-label="Active Audit Batch"
                value={batch?.batch_id ?? ''}
                onChange={(e) => {
                  setCopilotAnswer(null);
                  setCopilotMeta(null);
                  void syncAll(e.target.value);
                }}
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#111827] border border-[#1E293B] rounded-lg text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
              >
                {batches.map((b) => (
                  <option key={b.batch_id} value={b.batch_id} className="bg-[#111827] text-[#F1F5F9]">
                    {b.batch_id} ({b.record_count} txns)
                  </option>
                ))}
              </select>
            </div>
          )}

          <div
            className="flex items-center justify-between text-[11px] text-[#94A3B8]"
            title={
              connectionStatus === 'live'
                ? 'Live external connectors and backend API active'
                : 'External feed rate-limited or offline; serving deterministic local cache'
            }
          >
            <span className="flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  connectionStatus === 'live' ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                }`}
                aria-hidden="true"
              />
              <span>{connectionStatus === 'live' ? 'Live API Connected' : 'Local Cache Mode'}</span>
            </span>
          </div>

          <a
            href={exportUrl}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-lg transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Export Compliance (.xlsx)</span>
          </a>
        </div>
      </aside>

      {/* Main Content Area Right of Fixed 250px Sidebar */}
      <div className="lg:pl-[250px] min-h-screen flex flex-col">
        {/* Compact Mobile Drawer Trigger Header (hidden on desktop) */}
        <header className="sticky top-0 z-20 lg:hidden bg-[#070B14] border-b border-[#1E293B] px-4 py-3 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded-md"
          >
            <Menu className="w-5 h-5 text-[#94A3B8]" strokeWidth={1.75} />
            <span>FinanceOS</span>
          </button>
          <span className="text-xs font-mono text-[#38BDF8] truncate">
            {activeTabInfo.num} {activeTabInfo.label}
          </span>
        </header>

        <main className="flex-1 w-full max-w-[1440px] mx-auto p-6 lg:p-8 space-y-6">
          {error && (
            <div className="p-3.5 text-xs text-[#F43F5E] bg-[#F43F5E]/10 border border-[#F43F5E]/30 rounded-md">
              {error}
            </div>
          )}

          {activeTab !== 'pulse' && <KpiStrip batch={batch} records={records} />}

          {loading ? (
            <div className="finops-card rounded-lg p-8 space-y-3">
              <div className="h-6 bg-[#1E293B] rounded animate-pulse" />
              <div className="h-32 bg-[#1E293B] rounded animate-pulse" />
            </div>
          ) : (
            <>
              {activeTab === 'pulse' && (
                <ErrorBoundary moduleName="01 Treasury Pulse">
                  <OverviewTab
                    batch={batch}
                    batches={batches}
                    records={records}
                    fxFeed={feeds?.fx_feed ?? null}
                    secFeed={feeds?.sec_edgar_feed ?? null}
                    stressTestActive={stressTestActive}
                    stressTestRunning={stressTestRunning}
                    recoveryTotalInr={recoveryTotalInr}
                    recoveryClaimCount={recoveryClaimCount}
                    onRunStressTest={handleRunStressTest}
                    onResetCleanBatch={handleResetCleanBatch}
                    onNavigateTab={(tab) => setActiveTab(tab)}
                    onInspectException={(recordId) => {
                      setSelectedExceptionId(recordId);
                      setActiveTab('quarantine');
                    }}
                    onProofCopied={(merkleRoot) =>
                      pushToast({
                        title: 'Merkle Proof Copied',
                        detail: 'Full SHA-256 batch root copied to clipboard',
                        digest: merkleRoot,
                        tone: 'success',
                      })
                    }
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'streams' && (
                <ErrorBoundary moduleName="02 Settlement Streams">
                  <LiveFeedsTab
                    fxFeed={feeds?.fx_feed ?? null}
                    secFeed={feeds?.sec_edgar_feed ?? null}
                    batch={batch}
                    records={records}
                    schemaMapping={schemaMapping}
                    lastWebhookEvent={lastWebhookEvent}
                    processedEventLog={processedEventLog}
                    idempotencyBlockedCount={idempotencyBlockedCount}
                    onRecordProcessedWebhookEvent={(evt) => {
                      setLastWebhookEvent(evt);
                      setProcessedEventLog((prev) => [
                        {
                          eventId: evt.eventId,
                          eventIdHash: evt.eventIdHash,
                          orderId: evt.orderId,
                          event: evt.event,
                          processedAt: evt.processedAt,
                        },
                        ...prev,
                      ]);
                    }}
                    onIdempotentReplayBlocked={(evt) => {
                      setIdempotencyBlockedCount((n) => n + 1);
                      pushToast({
                        title: `Idempotent No-Op (${evt.eventId})`,
                        detail: `Duplicate event_id hash blocked · Ledger unchanged`,
                        digest: evt.eventIdHash,
                        tone: 'success',
                      });
                    }}
                    onInspectEngine={() => setActiveTab('engine')}
                    onRefreshFeeds={async () => {
                      await loadFeeds();
                      pushToast({
                        title: 'External Feeds Synced',
                        detail: 'Frankfurter FX & SEC EDGAR XBRL facts refreshed',
                        tone: 'success',
                      });
                    }}
                    onWebhookIngested={handleWebhookIngested}
                    onUploadLedgerReconcile={(file) => runReconcile(file)}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'engine' && (
                <ErrorBoundary moduleName="03 Verification Engine">
                  <ReconciliationEngineTab
                    batch={batch}
                    records={records}
                    reconciling={reconciling}
                    toleranceInr={toleranceInr}
                    setToleranceInr={(v) => {
                      setToleranceInr(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    strictPanTds={strictPanTds}
                    setStrictPanTds={(v) => {
                      setStrictPanTds(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    quarantineDuplicates={quarantineDuplicates}
                    setQuarantineDuplicates={(v) => {
                      setQuarantineDuplicates(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    allowLlm={allowLlm}
                    setAllowLlm={(v) => {
                      setAllowLlm(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    onRunReconcile={() => runReconcile()}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'waterfall' && (
                <ErrorBoundary moduleName="04 Rupee Waterfall">
                  <RupeeWaterfallTab batch={batch} records={records} />
                </ErrorBoundary>
              )}

              {activeTab === 'ledger' && (
                <ErrorBoundary moduleName="05 ICAI Ledger">
                  <GeneralLedgerTab batch={batch} records={records} />
                </ErrorBoundary>
              )}

              {activeTab === 'ocr' && (
                <ErrorBoundary moduleName="06 3-Way OCR Match">
                  <InvoiceOcrTab
                    result={pdfResult}
                    onResultChange={setPdfResult}
                    onVerifiedSync={handlePdfVerifiedSync}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'quarantine' && (
                <ErrorBoundary moduleName="07 Quarantine & Disputes">
                  <ExceptionQueueTab
                    records={records}
                    recoveryTickets={recoveryTickets}
                    selectedId={selectedExceptionId}
                    onSelectId={setSelectedExceptionId}
                    onResolve={handleResolve}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'copilot' && (
                <ErrorBoundary moduleName="08 Audit Copilot & Guardrails">
                  <AnalyticsCopilotTab
                    batch={batch}
                    records={records}
                    copilotAnswer={copilotAnswer}
                    copilotMeta={copilotMeta}
                    onCopilotResponse={(ans, m) => {
                      setCopilotAnswer(ans);
                      setCopilotMeta(m);
                    }}
                    reconciling={reconciling}
                    toleranceInr={toleranceInr}
                    setToleranceInr={(v) => {
                      setToleranceInr(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    strictPanTds={strictPanTds}
                    setStrictPanTds={(v) => {
                      setStrictPanTds(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    quarantineDuplicates={quarantineDuplicates}
                    setQuarantineDuplicates={(v) => {
                      setQuarantineDuplicates(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    allowLlm={allowLlm}
                    setAllowLlm={(v) => {
                      setAllowLlm(v);
                      setPolicyRevision((n) => n + 1);
                    }}
                    policyAuditLogs={policyAuditLogs}
                    onPolicyDecision={handlePolicyDecision}
                    onRunReconcile={() => runReconcile()}
                  />
                </ErrorBoundary>
              )}
            </>
          )}
        </main>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
