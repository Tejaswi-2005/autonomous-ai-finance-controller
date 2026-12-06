import { useState } from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, Database, Download, FileText, FileUp, Landmark, XCircle } from 'lucide-react';
import type { PdfVerifyResult } from '../types';
import { formatINR } from '../utils/formatters';
import { isPdfVerifyResult, safeFetch } from '../utils/safeApi';

interface InvoiceOcrTabProps {
  result: PdfVerifyResult | null;
  onResultChange: (result: PdfVerifyResult | null) => void;
  onVerifiedSync: (result: PdfVerifyResult) => Promise<void>;
}

export function InvoiceOcrTab({ result, onResultChange, onVerifiedSync }: InvoiceOcrTabProps) {
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setScanning(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await safeFetch<PdfVerifyResult>('/api/verify-pdf', {
        method: 'POST',
        timeoutMs: 8000,
        body: formData,
        validate: isPdfVerifyResult,
      });
      if (!res.ok || !res.data) {
        setError(res.error || 'Failed to parse PDF invoice');
        onResultChange(null);
        return;
      }
      onResultChange(res.data);
      await onVerifiedSync(res.data);
    } finally {
      setTimeout(() => setScanning(false), 550);
    }
  };

  const connectors = [
    {
      key: 'gstin_match',
      label: 'Supplier GSTIN',
      pdfVal: result?.extracted_pdf.gstin ?? 'Pending PDF',
      erpVal: result?.ledger_record?.gstin ?? 'ERP Master',
      ok: result?.checks.gstin_match,
    },
    {
      key: 'order_id_match',
      label: 'Order ID Reference',
      pdfVal: result?.extracted_pdf.order_id ?? 'Pending PDF',
      erpVal: result?.ledger_record?.order_id ?? 'ERP Order',
      ok: result?.checks.order_id_match,
    },
    {
      key: 'gross_match',
      label: 'Gross Taxable Value',
      pdfVal:
        result?.extracted_pdf.gross_inr != null ? `₹${formatINR(result.extracted_pdf.gross_inr)}` : 'Pending PDF',
      erpVal: result?.ledger_record ? `₹${formatINR(result.ledger_record.gross_inr)}` : 'ERP Gross',
      ok: result?.checks.gross_match ?? result?.matched,
    },
    {
      key: 'tds_match',
      label: 'Sec 194C / 194J TDS',
      pdfVal:
        result?.extracted_pdf.tds_receivable_inr != null
          ? `₹${formatINR(result.extracted_pdf.tds_receivable_inr)}`
          : 'Pending PDF',
      erpVal: result?.ledger_record ? `₹${formatINR(result.ledger_record.tds_receivable_inr)}` : 'ERP TDS',
      ok: result?.checks.tds_match ?? result?.matched,
    },
    {
      key: 'utr_match',
      label: 'Bank Nodal UTR & Net Payout',
      pdfVal: result?.extracted_pdf.utr ?? 'Pending PDF',
      erpVal: result?.ledger_record
        ? `${result.ledger_record.utr} · ₹${formatINR(result.ledger_record.settled_inr)}`
        : 'Bank Nodal Credit',
      ok: Boolean(result?.checks.utr_match && result?.checks.net_payout_match),
    },
  ];

  return (
    <div className="space-y-6">
      <section className="finops-card rounded-lg p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">06 · Document-to-Bank Truth</div>
            <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              3-Node Cross-Link Canvas (Tax Invoice PDF ↔ ERP Ledger ↔ Bank Nodal UTR)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href="/api/invoices/INV-ORD-1036.pdf"
              download="INV-ORD-1036.pdf"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.75} />
              <span>INV-ORD-1036.pdf (194J 10%)</span>
            </a>
            <a
              href="/api/invoices/INV-ORD-1051.pdf"
              download="INV-ORD-1051.pdf"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.75} />
              <span>INV-ORD-1051.pdf (194C 2%)</span>
            </a>
          </div>
        </div>

        <label className="relative overflow-hidden flex flex-col items-center justify-center gap-2 border border-dashed border-[#334155] hover:border-[#38BDF8] bg-[#0F172A] rounded-lg p-6 cursor-pointer transition-colors">
          {scanning && (
            <motion.div
              initial={{ top: 0 }}
              animate={{ top: ['0%', '92%', '0%'] }}
              transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
              className="absolute left-0 right-0 h-0.5 bg-[#38BDF8] pointer-events-none"
            />
          )}
          <FileUp className="w-5 h-5 text-[#38BDF8]" strokeWidth={1.75} />
          <span className="text-xs font-semibold text-[#F1F5F9]">
            {scanning
              ? 'Scanning GST Tax Invoice PDF & resolving 3-way connectors...'
              : 'Drop or select a GST Tax Invoice (.pdf) to run 3-way verification'}
          </span>
          <span className="text-[11px] text-[#64748B]">
            Extracts Invoice No, Supplier GSTIN, Order ID, Sec 194C/194J TDS, and Bank UTR
          </span>
          <input
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => handleUpload(e.target.files?.[0])}
          />
        </label>

        {error && (
          <div className="p-3 text-xs text-[#F43F5E] bg-[#F43F5E]/15 border border-[#F43F5E]/30 rounded-md">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center pt-2">
          <div className="lg:col-span-3 border border-[#1E293B] rounded-lg p-4 bg-[#0F172A] space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <FileText className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
              <span>Vendor Tax Invoice PDF</span>
            </div>
            <div className="space-y-1 text-xs font-mono tabular-nums text-[#94A3B8]">
              <div>Inv: {result?.extracted_pdf.invoice_no ?? '--'}</div>
              <div>Order: {result?.extracted_pdf.order_id ?? '--'}</div>
              <div>GSTIN: {result?.extracted_pdf.gstin ?? '--'}</div>
              <div>
                Net:{' '}
                {result?.extracted_pdf.expected_net_inr != null
                  ? `₹${formatINR(result.extracted_pdf.expected_net_inr)}`
                  : '--'}
              </div>
            </div>
          </div>

          <div className="lg:col-span-6 space-y-2.5">
            {connectors.map((c) => {
              const hasResult = result !== null;
              const strokeColor = !hasResult ? '#334155' : c.ok ? '#10B981' : '#F43F5E';
              const isDashed = !hasResult || !c.ok;

              return (
                <div
                  key={c.key}
                  className="border border-[#1E293B] rounded-md px-3 py-2 bg-[#0F172A] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[#F1F5F9]">
                      {hasResult ? (
                        c.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" strokeWidth={1.75} />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" strokeWidth={1.75} />
                        )
                      ) : null}
                      <span className="truncate">{c.label}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[#94A3B8] truncate">
                      {c.pdfVal} ↔ {c.erpVal}
                    </div>
                  </div>

                  <svg viewBox="0 0 96 14" className="w-24 h-3.5 shrink-0" aria-hidden="true">
                    <line
                      x1="4"
                      y1="7"
                      x2="92"
                      y2="7"
                      stroke={strokeColor}
                      strokeWidth="2"
                      strokeDasharray={isDashed ? '5 4' : undefined}
                    />
                    <circle cx="4" cy="7" r="3" fill={strokeColor} />
                    <circle cx="92" cy="7" r="3" fill={strokeColor} />
                  </svg>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-3 space-y-3">
            <div className="border border-[#1E293B] rounded-lg p-4 bg-[#0F172A] space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
                <Database className="w-4 h-4 text-[#818CF8]" strokeWidth={1.75} />
                <span>ERP Ledger Record</span>
              </div>
              <div className="text-xs font-mono tabular-nums text-[#94A3B8] space-y-1">
                <div>Order: {result?.ledger_record?.order_id ?? '--'}</div>
                <div>
                  Gross:{' '}
                  {result?.ledger_record ? `₹${formatINR(result.ledger_record.gross_inr)}` : '--'}
                </div>
                <div>
                  TDS:{' '}
                  {result?.ledger_record ? `₹${formatINR(result.ledger_record.tds_receivable_inr)}` : '--'}
                </div>
              </div>
            </div>

            <div className="border border-[#1E293B] rounded-lg p-4 bg-[#0F172A] space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
                <Landmark className="w-4 h-4 text-[#10B981]" strokeWidth={1.75} />
                <span>Bank Nodal UTR</span>
              </div>
              <div className="text-xs font-mono tabular-nums text-[#94A3B8] space-y-1">
                <div className="truncate">UTR: {result?.ledger_record?.utr ?? '--'}</div>
                <div>
                  Settled:{' '}
                  {result?.ledger_record ? `₹${formatINR(result.ledger_record.settled_inr)}` : '--'}
                </div>
                <div
                  className={
                    result
                      ? result.matched
                        ? 'text-[#10B981] font-semibold'
                        : 'text-[#F43F5E] font-semibold'
                      : 'text-[#64748B]'
                  }
                >
                  {result ? result.status : 'Awaiting PDF'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
