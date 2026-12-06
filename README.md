# Autonomous AI Finance Controller

**Razorpay AI Buildathon — Track 04 (Fintech / B2B Payment Reconciliation & Accounting)**

An audit-grade financial reconciliation and double-entry bookkeeping system for Indian B2B payment settlements. It pairs deterministic arithmetic gates, combinatorial subset-sum matching, cryptographic SHA-256 Merkle proofs, and bounded dual-agent LLM review with real external feeds (Frankfurter FX, SEC EDGAR XBRL, HMAC-SHA256 webhooks, and GST Tax Invoice PDF parsing).

---

## Problem Statement

Indian B2B finance teams reconciling Razorpay nodal settlements face four compounding failure modes:
1. **Multi-order bulk payouts** where 5+ customer invoices settle under a single bank UTR.
2. **Statutory Indian tax math** requiring exact tracking of 2% gateway MDR, 18% GST Input Tax Credit (on the fee), and Section 194C (1% / 2%) or 194J (10%) TDS receivables.
3. **Cross-border FX variance** when USD/EUR/GBP collections settle in INR at daily central bank rates.
4. **LLM hallucination risk**: un-gated LLMs routinely "auto-match" near-identical amounts and quietly waive ₹120–₹1,200 fee overcharges, duplicate UTRs, or chargeback clawbacks.

This controller enforces a **0.00% false-match rate** by restricting LLMs to structured investigation notes while locking every balance decision behind deterministic paise-exact arithmetic.

---

## 4-Stage Hybrid Verification Architecture

All reconciliation runs are governed by **Policy-as-Code** parameters (`max_tolerance_inr`, `strict_pan_tds`, `quarantine_duplicates`, `allow_llm`):

1. **Stage 1 — Deterministic Exact & T+1/T+2 Clearing Matcher**  
   Matches single-order settlements by `order_id` and expected net payout (`±max_tolerance_inr`) across T+0, T+1, and T+2 settlement windows.
2. **Stage 2 — Combinatorial Subset-Sum Bundle Decomposer**  
   Detects shared bulk UTR credits (e.g., 5 orders aggregated into one Razorpay nodal transfer) and decomposes the lump-sum credit back into exact integer-paise constituent orders.
3. **Stage 3 — Bounded Analyst vs. Auditor Dual-Agent Investigator**  
   When an anomaly, FX conversion, duplicate UTR, or TDS category mismatch occurs, an **Analyst** agent proposes a classification and an **Internal Control Auditor** agent challenges it (via `GEMINI_API_KEY` or `OPENAI_API_KEY` with a deterministic rule fallback when keys are absent).
4. **Stage 4 — Programmatic Math Gate & Cryptographic Merkle Commit**  
   Verifies `settled_inr` vs. `expected_net_inr` to the paisa, enforces duplicate quarantine and chargeback blocking regardless of LLM output, computes canonical per-record `leaf_sha256` digests, and commits a batch **Merkle Root** to SQLite (`finops_controller.db`).

---

## ICAI Double-Entry Accounting Rules

Every settlement generates balanced Debit/Credit General Ledger postings (`sum(Dr) == sum(Cr)`):

- **Customer / Gross Receivable Clearance (Cr):** `1100 · Accounts Receivable / Customer Orders`
- **Gateway Expense (Dr):** `5100 · Payment Gateway MDR Fee` (2.00% base)
- **GST Input Tax Credit (Dr):** `1210 · GST Input Tax Credit (18% on MDR)`
- **Income Tax Receivable (Dr):** `1220 · TDS Receivable (Sec 194C 1%/2% or Sec 194J 10%)`
- **Nodal Bank Settlement (Dr):** `1010 · Razorpay Nodal / Corporate Bank Account`
- **Variance / Dispute Hold (Dr/Cr):** `2150 · Settlement Variance & Dispute Suspense` (booked on anomalies or chargeback clawbacks)

---

## Real External Data & Verification Connectors

- **Frankfurter Central Bank FX API** (`https://api.frankfurter.app/latest`): Live `USD`, `EUR`, and `GBP` to `INR` settlement conversion rates with cached benchmark fallback if offline.
- **SEC EDGAR Company Facts API** (`https://data.sec.gov/api/xbrl/companyfacts/CIK0001067491.json`): Live Form `20-F` IFRS financial facts for Infosys Limited (queried with compliant `User-Agent` header) with cached filing fallback.
- **Razorpay HMAC-SHA256 Webhooks** (`POST /api/webhooks/razorpay` & `POST /api/webhooks/test`): Constant-time `crypto.timingSafeEqual` / `hmac.compare_digest` verification over raw request JSON bytes (`X-Razorpay-Signature`). Tampered signatures return `HTTP 401`.
- **3-Way GST Tax Invoice PDF OCR** (`POST /api/verify-pdf`): Parses uploaded `.pdf` GST invoices (`INV-ORD-1036.pdf`, `INV-ORD-1051.pdf`) and cross-checks Invoice Number, Supplier GSTIN, Order ID, Gross Value, Sec 194C/194J TDS, and Bank UTR against SQLite ledger records.
- **Multi-Tab Compliance Pack** (`GET /api/export-xlsx`): Streams an `.xlsx` workbook containing Executive Audit Summary, Settlement Audit Trail, Balanced GL Postings, Quarantined Exceptions, and Cryptographic Merkle Manifest.

---

## Repository Structure

```text
├── server.ts                  # Express + Vite runtime server (port 3000)
├── server/                    # TypeScript parity engine & SQLite persistence
│   ├── database.ts            # node:sqlite schema + canonical SHA-256 Merkle proofs
│   ├── connectors.ts          # Frankfurter FX, SEC EDGAR, HMAC webhook & Gemini Copilot
│   ├── reconciler.ts          # Policy-as-Code 4-stage engine & ICAI GL postings
│   ├── pdfOcr.ts              # GST invoice PDF generator & 3-way verifier
│   └── seedData.ts            # 65-order Indian B2B dataset (ORD-1001..ORD-1065)
├── backend/                   # Modular Python FastAPI + SQLAlchemy backend
│   ├── app.py                 # FastAPI REST endpoints & XLSX export
│   ├── database.py            # SQLAlchemy models & Merkle root computation
│   ├── connectors.py          # Live FX, SEC EDGAR & HMAC-SHA256 verifier
│   ├── pdf_ocr.py             # ReportLab & pypdf 3-way invoice verifier
│   ├── reconciler.py          # 4-stage hybrid verification engine
│   ├── seed_data.py           # Indian B2B seed ledger generator
│   └── requirements.txt       # Python dependencies
└── src/                       # React 19 + TypeScript + Tailwind v4 frontend
    ├── App.tsx                # Synchronized 6-tab shell, keyboard shortcuts (1-6), toasts
    ├── components/            # KpiStrip, TAccountDrawer, ToastStack
    └── tabs/                  # 6 objective-anchored interactive workspaces
```

---

## Honest Engineering Trade-Offs

- **Dual Runtime Parity (`server/` + `backend/`):** The container hosts Node.js 22 (`node:sqlite` + Express) alongside Python 3.11 stdlib. Both the TypeScript server (active in the live web preview on port 3000) and the Python FastAPI package (`backend/`) implement identical database schemas, reconciliation stages, HMAC verification, and API contracts.
- **SQLite Persistence:** Chosen for zero-configuration local reproducibility and atomic single-file audit trails; in high-throughput production deployments, `SettlementAudit` and `BatchManifest` map cleanly to PostgreSQL with row-level locking on `/api/resolve`.
- **Bounded LLM Usage:** External AI calls (`GEMINI_API_KEY` / `OPENAI_API_KEY`) are strictly optional and run only on flagged records in Stage 3 or Grounded Copilot queries in Tab 6; deterministic rule fallbacks guarantee full reconciliation and accounting correctness with zero API keys configured.
- **PDF Parsing Scope:** `pdfOcr` targets structured text-layer GST PDFs (`unpdf` / `pypdf`); scanned raster-only PDFs would require adding Tesseract or multimodal vision OCR upstream.

---

## Quickstart

### 1. Full-Stack Web App (Node.js 22 + Express + Vite)

```bash
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:3000`. Keyboard shortcuts `1`–`6` switch between all six controller modules.

### 2. Python FastAPI Backend (Standalone)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.app:app --reload --port 8000
```

### Environment Variables

- `GEMINI_API_KEY` *(optional)*: Enables Stage 3 AI analyst/auditor review and Gemini Grounded Copilot answers.
- `OPENAI_API_KEY` *(optional)*: Alternate Stage 3 / Copilot provider in the Python backend.
- `RAZORPAY_WEBHOOK_SECRET` *(optional)*: HMAC-SHA256 secret for verifying `X-Razorpay-Signature` headers (defaults to a test secret in local dev when unset).
