"""FastAPI REST API for the Autonomous AI Finance Controller (Razorpay Track 04)."""

from __future__ import annotations

import csv
import io
import json
import os
import uuid
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

import openpyxl
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .connectors import (
    compute_razorpay_signature,
    fetch_live_fx_rates,
    fetch_sec_counterparty_facts,
    verify_razorpay_signature,
)
from .database import (
    BatchManifest,
    SettlementAudit,
    audit_row_to_dict,
    compute_leaf_sha256,
    compute_merkle_root,
    get_db,
    init_db,
    refresh_batch_manifest,
)
from .pdf_ocr import INVOICES_DIR, ensure_sample_invoices, extract_invoice_fields_from_pdf
from .reconciler import PolicyConfig, build_icai_gl_postings, reconcile_batch
from .seed_data import generate_indian_finops_dataset


class ReconcileRequest(BaseModel):
    max_tolerance_inr: float = Field(default=0.01, ge=0.0, le=500.0)
    strict_pan_tds: bool = True
    quarantine_duplicates: bool = True
    allow_llm: bool = False


class ResolveRequest(BaseModel):
    audit_id: int
    action: str  # "CONTROLLER_APPROVED" or "DISPUTED"
    controller_note: str = ""


class CopilotRequest(BaseModel):
    question: str
    batch_id: Optional[str] = None


class WebhookTestRequest(BaseModel):
    event: str = "settlement.processed"
    amount_inr: float = 112000.0
    counterparty_name: str = "Godavari Agro Exports Pvt Ltd"
    order_id: Optional[str] = None
    tamper_signature: bool = False


async def _seed_initial_batch_if_empty() -> None:
    init_db()
    ensure_sample_invoices()
    db_gen = get_db()
    db = next(db_gen)
    try:
        existing = db.query(SettlementAudit).count()
        if existing == 0:
            fx_data = await fetch_live_fx_rates()
            sec_data = await fetch_sec_counterparty_facts()
            raw_records = generate_indian_finops_dataset(sec_data.get("entity_name", "GENPACT LTD"))
            batch_id = "BATCH-20261205-INIT"
            policy = PolicyConfig()
            processed, summary = reconcile_batch(
                raw_records=raw_records,
                batch_id=batch_id,
                fx_rates_to_inr=fx_data["rates_to_inr"],
                policy=policy,
                allow_llm=False,
            )
            for item in processed:
                item["leaf_sha256"] = compute_leaf_sha256(item)
                db.add(SettlementAudit(**item))
            db.commit()
            refresh_batch_manifest(
                db,
                batch_id=batch_id,
                policy_dict=policy.model_dump(),
                leakage_blocked_inr=summary["leakage_blocked_inr"],
            )
    finally:
        db.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await _seed_initial_batch_if_empty()
    yield


app = FastAPI(
    title="Autonomous AI Finance Controller API",
    version="1.0.0",
    description="Razorpay AI Buildathon Track 04 - Indian B2B Reconciliation, ICAI Double-Entry GL, & Merkle Audit",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/feeds/status")
async def get_feeds_status(db: Session = Depends(get_db)) -> Dict[str, Any]:
    fx_data = await fetch_live_fx_rates()
    sec_data = await fetch_sec_counterparty_facts()
    latest_manifest = db.query(BatchManifest).order_by(BatchManifest.id.desc()).first()
    return {
        "fx_feed": fx_data,
        "sec_edgar_feed": sec_data,
        "latest_batch": {
            "batch_id": latest_manifest.batch_id,
            "merkle_root": latest_manifest.merkle_root,
            "record_count": latest_manifest.record_count,
            "verified_count": latest_manifest.verified_count,
            "exception_count": latest_manifest.exception_count,
            "leakage_blocked_inr": latest_manifest.leakage_blocked_inr,
        }
        if latest_manifest
        else None,
    }


@app.get("/api/audit-trail")
def get_audit_trail(batch_id: Optional[str] = None, db: Session = Depends(get_db)) -> Dict[str, Any]:
    if not batch_id:
        latest = db.query(BatchManifest).order_by(BatchManifest.id.desc()).first()
        batch_id = latest.batch_id if latest else None

    if not batch_id:
        return {"batch": None, "records": []}

    rows = (
        db.query(SettlementAudit)
        .filter(SettlementAudit.batch_id == batch_id)
        .order_by(SettlementAudit.id.asc())
        .all()
    )
    manifest = db.query(BatchManifest).filter(BatchManifest.batch_id == batch_id).first()
    live_merkle = compute_merkle_root([r.leaf_sha256 for r in rows])

    return {
        "batch": {
            "batch_id": batch_id,
            "merkle_root": live_merkle,
            "manifest_merkle_root": manifest.merkle_root if manifest else live_merkle,
            "integrity_verified": bool(manifest and manifest.merkle_root == live_merkle),
            "record_count": len(rows),
            "verified_count": sum(1 for r in rows if r.status in ("VERIFIED", "CONTROLLER_APPROVED")),
            "exception_count": sum(1 for r in rows if r.status in ("EXCEPTION", "DISPUTED")),
            "leakage_blocked_inr": manifest.leakage_blocked_inr if manifest else 0.0,
            "policy": json.loads(manifest.policy_json) if manifest else {},
        },
        "records": [audit_row_to_dict(r) for r in rows],
    }


_CANONICAL_HEADER_RULES: List[Dict[str, Any]] = [
    {"field": "order_id", "type": "str", "exact": ["order_id", "orderid", "order_no", "order_ref"], "synonyms": ["order", "merchant order", "invoice no", "invoice id", "txn ref", "payment id"]},
    {"field": "counterparty_name", "type": "str", "exact": ["counterparty_name", "counterparty", "merchant_name", "vendor_name"], "synonyms": ["party name", "customer name", "beneficiary", "vendor", "merchant", "company", "entity"]},
    {"field": "gstin", "type": "str", "exact": ["gstin", "gst_no", "gst_number", "supplier_gstin"], "synonyms": ["gst", "gstin/uin", "supplier gst", "tax id"]},
    {"field": "pan_category", "type": "str", "exact": ["pan_category", "tds_section", "tds_category"], "synonyms": ["pan type", "tds type", "deductee", "vendor category"]},
    {"field": "utr", "type": "str", "exact": ["utr", "utr_no", "utr_number", "bank_utr"], "synonyms": ["rrn", "bank rrn", "settlement ref", "neft", "rtgs", "bank reference"]},
    {"field": "currency", "type": "str", "exact": ["currency", "ccy", "curr"], "synonyms": ["currency code", "tx currency"]},
    {"field": "fx_rate", "type": "float", "exact": ["fx_rate", "exchange_rate"], "synonyms": ["fx", "conversion rate", "spot rate"]},
    {"field": "gross_inr", "type": "float", "exact": ["gross_inr", "gross_amount", "gross"], "synonyms": ["invoice gross", "bill value", "order amount", "taxable value", "invoice amount"]},
    {"field": "gateway_fee_inr", "type": "float", "exact": ["gateway_fee_inr", "gateway_fee", "mdr_inr", "mdr"], "synonyms": ["pg fee", "pg charges", "pg mdr", "razorpay fee", "commission"]},
    {"field": "gst_on_fee_inr", "type": "float", "exact": ["gst_on_fee_inr", "gst_on_fee", "fee_gst"], "synonyms": ["gst on mdr", "gst fee", "igst", "cgst", "mdr gst"]},
    {"field": "tds_receivable_inr", "type": "float", "exact": ["tds_receivable_inr", "tds_inr", "tds"], "synonyms": ["tds deducted", "tds amount", "withholding tax", "sec 194"]},
    {"field": "settled_inr", "type": "float", "exact": ["settled_inr", "net_settled", "settled_amount", "net_credit"], "synonyms": ["credit received", "bank settled", "net payout", "payout inr", "credit amount"]},
    {"field": "settlement_lag_days", "type": "int", "exact": ["settlement_lag_days", "lag_days"], "synonyms": ["lag", "t+days", "settlement window"]},
]


def _parse_indian_float(val: Any, fallback: float = 0.0) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    cleaned = str(val or "").replace("₹", "").replace(",", "").replace("INR", "").replace("Rs.", "").strip()
    if not cleaned:
        return fallback
    try:
        return float(cleaned)
    except ValueError:
        return fallback


def _normalize_pan_category(val: Any) -> str:
    s = str(val or "").strip().upper()
    if "194J" in s or "10" in s or "TECH" in s or "PROF" in s:
        return "TECH_10PCT"
    if "1%" in s or "1PCT" in s or "IND" in s or "HUF" in s:
        return "INDIVIDUAL_1PCT"
    return "COMPANY_2PCT"


def _auto_map_headers(headers: List[str], raw_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    candidates: List[Dict[str, Any]] = []
    for h in headers:
        compact = "".join(ch if ch.isalnum() else "_" for ch in h.lower()).strip("_")
        spaced = " ".join("".join(ch if ch.isalnum() else " " for ch in h.lower()).split())
        sample = next((str(r.get(h, "")).strip() for r in raw_rows[:5] if str(r.get(h, "")).strip()), "")
        for rule in _CANONICAL_HEADER_RULES:
            score = 0.0
            method = "synonym"
            if compact in rule["exact"]:
                score, method = 1.0, "exact"
            else:
                for syn in rule["synonyms"]:
                    if spaced == syn:
                        score, method = max(score, 0.94), "synonym"
                    elif len(spaced) >= 3 and (syn in spaced or spaced in syn):
                        score, method = max(score, 0.86), "synonym"
            if score >= 0.65:
                candidates.append({
                    "source_column": h,
                    "canonical_field": rule["field"],
                    "schema_type": rule["type"],
                    "confidence": score,
                    "match_method": method,
                    "sample_value": sample,
                })

    candidates.sort(key=lambda c: c["confidence"], reverse=True)
    used_src, used_dst = set(), set()
    mappings, field_to_src = [], {}
    for c in candidates:
        if c["source_column"] in used_src or c["canonical_field"] in used_dst:
            continue
        used_src.add(c["source_column"])
        used_dst.add(c["canonical_field"])
        field_to_src[c["canonical_field"]] = c["source_column"]
        mappings.append(c)
    return {
        "source_headers": headers,
        "mappings": mappings,
        "unmapped_headers": [h for h in headers if h not in used_src],
        "field_to_src": field_to_src,
    }


def _parse_uploaded_ledger(file_bytes: bytes, filename: str) -> Dict[str, Any]:
    lower = filename.lower()
    raw_rows: List[Dict[str, Any]] = []
    headers: List[str] = []
    if lower.endswith(".csv"):
        text = file_bytes.decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(text))
        headers = [h.strip() for h in (reader.fieldnames or []) if h and h.strip()]
        raw_rows = list(reader)
    elif lower.endswith(".xlsx") or lower.endswith(".xls"):
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
        ws = wb.active
        headers = [str(cell.value).strip() if cell.value is not None else "" for cell in ws[1]]
        for row_vals in ws.iter_rows(min_row=2, values_only=True):
            if not any(row_vals):
                continue
            raw_rows.append(dict(zip(headers, row_vals)))
        headers = [h for h in headers if h]
    else:
        raise HTTPException(status_code=400, detail="Unsupported file format. Upload .csv or .xlsx")

    mapping_info = _auto_map_headers(headers, raw_rows)
    f2s = mapping_info["field_to_src"]
    normalized = [_normalize_uploaded_row(r, f2s, idx) for idx, r in enumerate(raw_rows)]
    return {
        "filename": filename,
        "row_count": len(normalized),
        "source_headers": mapping_info["source_headers"],
        "mappings": mapping_info["mappings"],
        "unmapped_headers": mapping_info["unmapped_headers"],
        "records": normalized,
    }


def _normalize_uploaded_row(raw: Dict[str, Any], f2s: Dict[str, str], idx: int) -> Dict[str, Any]:
    def getf(field: str, default: Any = None) -> Any:
        src = f2s.get(field)
        return raw.get(src, default) if src else default

    gross = _parse_indian_float(getf("gross_inr"), 0.0)
    fee = _parse_indian_float(getf("gateway_fee_inr"), round(gross * 0.02, 2))
    gst = _parse_indian_float(getf("gst_on_fee_inr"), round(fee * 0.18, 2))
    pan_cat = _normalize_pan_category(getf("pan_category"))
    default_tds = round(gross * {"COMPANY_2PCT": 0.02, "INDIVIDUAL_1PCT": 0.01, "TECH_10PCT": 0.10}.get(pan_cat, 0.02), 2)
    tds = _parse_indian_float(getf("tds_receivable_inr"), default_tds)
    settled = _parse_indian_float(getf("settled_inr"), round(gross - fee - gst - tds, 2))

    return {
        "source_channel": "ERP_CSV_BATCH",
        "order_id": str(getf("order_id") or f"ORD-MAP-{idx + 1:03d}").strip(),
        "counterparty_name": str(getf("counterparty_name") or "Uploaded Counterparty").strip(),
        "gstin": str(getf("gstin") or "29AABCF1042M1Z9").strip(),
        "pan_category": pan_cat,
        "utr": str(getf("utr") or f"RZP_UPL_{uuid.uuid4().hex[:6].upper()}").strip(),
        "currency": str(getf("currency") or "INR").strip().upper(),
        "fx_rate": _parse_indian_float(getf("fx_rate"), 1.0) or 1.0,
        "gross_inr": gross,
        "gateway_fee_inr": fee,
        "gst_on_fee_inr": gst,
        "tds_receivable_inr": tds,
        "settled_inr": settled,
        "settlement_lag_days": max(0, int(_parse_indian_float(getf("settlement_lag_days"), 1.0))),
    }


@app.post("/api/reconcile")
async def run_reconcile(
    request: Request,
    max_tolerance_inr: float = Form(0.01),
    strict_pan_tds: bool = Form(True),
    quarantine_duplicates: bool = Form(True),
    allow_llm: bool = Form(False),
    file: Optional[UploadFile] = File(None),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    content_type = request.headers.get("content-type", "")
    if "application/json" in content_type:
        body = await request.json()
        req = ReconcileRequest(**body)
        policy = PolicyConfig(
            max_tolerance_inr=req.max_tolerance_inr,
            strict_pan_tds=req.strict_pan_tds,
            quarantine_duplicates=req.quarantine_duplicates,
        )
        use_llm = req.allow_llm
    else:
        policy = PolicyConfig(
            max_tolerance_inr=max_tolerance_inr,
            strict_pan_tds=strict_pan_tds,
            quarantine_duplicates=quarantine_duplicates,
        )
        use_llm = allow_llm

    fx_data = await fetch_live_fx_rates()
    sec_data = await fetch_sec_counterparty_facts()

    schema_mapping = None
    if file is not None:
        raw_bytes = await file.read()
        mapped = _parse_uploaded_ledger(raw_bytes, file.filename or "upload.csv")
        raw_records = mapped["records"]
        if not raw_records:
            raise HTTPException(status_code=400, detail="Uploaded file contains zero rows.")
        schema_mapping = {
            "filename": mapped["filename"],
            "row_count": mapped["row_count"],
            "source_headers": mapped["source_headers"],
            "mappings": mapped["mappings"],
            "unmapped_headers": mapped["unmapped_headers"],
        }
    else:
        raw_records = generate_indian_finops_dataset(sec_data.get("entity_name", "GENPACT LTD"))

    batch_id = f"BATCH-{uuid.uuid4().hex[:8].upper()}"
    processed, summary = reconcile_batch(
        raw_records=raw_records,
        batch_id=batch_id,
        fx_rates_to_inr=fx_data["rates_to_inr"],
        policy=policy,
        allow_llm=use_llm,
    )

    for item in processed:
        item["leaf_sha256"] = compute_leaf_sha256(item)
        db.add(SettlementAudit(**item))
    db.commit()

    manifest = refresh_batch_manifest(
        db,
        batch_id=batch_id,
        policy_dict=policy.model_dump(),
        leakage_blocked_inr=summary["leakage_blocked_inr"],
    )

    return {
        "summary": summary,
        "merkle_root": manifest.merkle_root,
        "fx_feed": fx_data,
        "sec_edgar_feed": sec_data,
        "schema_mapping": schema_mapping,
    }


def _ingest_razorpay_webhook_bytes(
    raw_body: bytes,
    x_razorpay_signature: Optional[str],
    db: Session,
) -> Dict[str, Any]:
    if not x_razorpay_signature or not verify_razorpay_signature(raw_body, x_razorpay_signature):
        raise HTTPException(status_code=401, detail="Invalid Razorpay HMAC-SHA256 webhook signature")

    payload = json.loads(raw_body.decode("utf-8"))
    event = payload.get("event", "")
    if event not in ("settlement.processed", "payment.dispute.created", "refund.processed"):
        raise HTTPException(status_code=400, detail=f"Unsupported Razorpay event: {event}")

    entity = payload.get("payload", {}).get("entity", {})
    order_id = str(entity.get("order_id") or f"ORD-WH-{uuid.uuid4().hex[:4].upper()}")
    utr = str(entity.get("utr") or f"RZP_WH_{uuid.uuid4().hex[:6].upper()}")
    gross_inr = round(float(entity.get("amount_paise", 1000000)) / 100.0, 2)
    pan_cat = str(entity.get("pan_category", "COMPANY_2PCT"))
    fee_inr = round(gross_inr * 0.02, 2)
    gst_inr = round(fee_inr * 0.18, 2)
    tds_rate = {"COMPANY_2PCT": 0.02, "INDIVIDUAL_1PCT": 0.01, "TECH_10PCT": 0.10}.get(pan_cat, 0.02)
    tds_inr = round(gross_inr * tds_rate, 2)
    expected_net = round(gross_inr - fee_inr - gst_inr - tds_inr, 2)

    settled_inr = -gross_inr if event in ("payment.dispute.created", "refund.processed") else expected_net
    status = "DISPUTED" if event == "payment.dispute.created" else ("EXCEPTION" if event == "refund.processed" else "VERIFIED")
    reason_code = {
        "settlement.processed": "WEBHOOK_SETTLEMENT_VERIFIED",
        "payment.dispute.created": "CHARGEBACK_CLAWBACK",
        "refund.processed": "REFUND_CLAWBACK_POSTED",
    }[event]

    latest = db.query(BatchManifest).order_by(BatchManifest.id.desc()).first()
    batch_id = latest.batch_id if latest else "BATCH-WEBHOOK-LIVE"
    variance = round(expected_net - settled_inr, 2)
    gl_postings = build_icai_gl_postings(
        order_id=order_id,
        gross_inr=gross_inr,
        gateway_fee_inr=fee_inr,
        gst_on_fee_inr=gst_inr,
        tds_receivable_inr=tds_inr,
        settled_inr=settled_inr,
        variance_inr=variance,
        is_exception=(status != "VERIFIED"),
    )

    record_dict = {
        "batch_id": batch_id,
        "source_channel": "WEBHOOK_STREAM",
        "order_id": order_id,
        "counterparty_name": str(entity.get("counterparty_name", "Razorpay Live Webhook Merchant")),
        "gstin": str(entity.get("gstin", "29AABCF1042M1Z9")),
        "pan_category": pan_cat,
        "utr": utr,
        "currency": "INR",
        "fx_rate": 1.0,
        "gross_inr": gross_inr,
        "gateway_fee_inr": fee_inr,
        "gst_on_fee_inr": gst_inr,
        "tds_receivable_inr": tds_inr,
        "expected_net_inr": expected_net,
        "settled_inr": settled_inr,
        "variance_inr": variance,
        "status": status,
        "engine_stage": "WEBHOOK_HMAC_VERIFIED",
        "reason_code": reason_code,
        "analyst_notes": f"Ingested verified Razorpay webhook event '{event}'.",
        "auditor_notes": "HMAC-SHA256 signature verified via constant-time compare_digest.",
        "gl_postings_json": json.dumps(gl_postings),
    }
    record_dict["leaf_sha256"] = compute_leaf_sha256(record_dict)
    row = SettlementAudit(**record_dict)
    db.add(row)
    db.commit()
    db.refresh(row)

    manifest = refresh_batch_manifest(db, batch_id=batch_id)
    return {
        "verified_hmac": True,
        "event": event,
        "record": audit_row_to_dict(row),
        "merkle_root": manifest.merkle_root,
    }


@app.post("/api/webhooks/razorpay")
async def razorpay_webhook(
    request: Request,
    x_razorpay_signature: Optional[str] = Header(default=None, alias="X-Razorpay-Signature"),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    raw_body = await request.body()
    return _ingest_razorpay_webhook_bytes(raw_body, x_razorpay_signature, db)


@app.post("/api/webhooks/simulate")
@app.post("/api/webhooks/test")
def razorpay_webhook_test(req: WebhookTestRequest, db: Session = Depends(get_db)) -> Dict[str, Any]:
    order_id = req.order_id or f"ORD-WH-{uuid.uuid4().hex[:4].upper()}"
    payload_obj = {
        "event": req.event,
        "payload": {
            "entity": {
                "order_id": order_id,
                "utr": f"RZP_WH_{uuid.uuid4().hex[:6].upper()}",
                "amount_paise": round(req.amount_inr * 100),
                "counterparty_name": req.counterparty_name,
                "gstin": "37AABCG4410P1Z2",
                "pan_category": "COMPANY_2PCT",
            }
        },
    }
    raw_body = json.dumps(payload_obj, separators=(",", ":")).encode("utf-8")
    valid_sig = compute_razorpay_signature(raw_body)
    sig_to_send = (
        f"{'1' if valid_sig[0] == '0' else '0'}{valid_sig[1:]}"
        if req.tamper_signature
        else valid_sig
    )
    result = _ingest_razorpay_webhook_bytes(raw_body, sig_to_send, db)
    result["signature_prefix"] = sig_to_send[:16]
    return result


@app.post("/api/verify-pdf")
async def verify_pdf_three_way(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    if not (file.filename or "").lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported for 3-way verification.")

    pdf_bytes = await file.read()
    extracted = extract_invoice_fields_from_pdf(pdf_bytes)
    order_id = extracted.get("order_id")

    ledger_row = None
    if order_id:
        ledger_row = (
            db.query(SettlementAudit)
            .filter(SettlementAudit.order_id == order_id)
            .order_by(SettlementAudit.id.desc())
            .first()
        )

    if not ledger_row:
        return {
            "matched": False,
            "status": "NO_LEDGER_MATCH",
            "extracted_pdf": extracted,
            "ledger_record": None,
            "checks": {
                "order_id_match": False,
                "gstin_match": False,
                "utr_match": False,
                "net_payout_match": False,
            },
        }

    checks = {
        "order_id_match": extracted.get("order_id") == ledger_row.order_id,
        "gstin_match": extracted.get("gstin") == ledger_row.gstin,
        "utr_match": extracted.get("utr") == ledger_row.utr,
        "net_payout_match": (
            extracted.get("expected_net_inr") is not None
            and abs(float(extracted["expected_net_inr"]) - ledger_row.settled_inr) <= 0.01
        ),
    }
    all_ok = all(checks.values())

    return {
        "matched": all_ok,
        "status": "3WAY_VERIFIED" if all_ok else "3WAY_DISCREPANCY",
        "extracted_pdf": extracted,
        "ledger_record": audit_row_to_dict(ledger_row),
        "checks": checks,
    }


@app.get("/api/invoices/{filename}")
def download_sample_invoice(filename: str):
    if filename not in ("INV-ORD-1036.pdf", "INV-ORD-1051.pdf"):
        raise HTTPException(status_code=404, detail="Sample GST invoice not found")
    ensure_sample_invoices()
    path = (INVOICES_DIR / filename).resolve()
    if not path.exists():
        raise HTTPException(status_code=404, detail="Invoice file missing")
    return FileResponse(path, media_type="application/pdf", filename=filename)


@app.post("/api/resolve")
def resolve_exception(req: ResolveRequest, db: Session = Depends(get_db)) -> Dict[str, Any]:
    if req.action not in ("CONTROLLER_APPROVED", "DISPUTED"):
        raise HTTPException(status_code=400, detail="Action must be CONTROLLER_APPROVED or DISPUTED")

    row = db.query(SettlementAudit).filter(SettlementAudit.id == req.audit_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Audit record not found")

    row.status = req.action
    row.reason_code = "CONTROLLER_SIGNED_OVERRIDE" if req.action == "CONTROLLER_APPROVED" else "DISPUTE_NOTICE_ISSUED"
    note_prefix = f"[Controller Decision: {req.action}] "
    row.auditor_notes = f"{note_prefix}{req.controller_note or 'Reviewed and committed by Finance Controller.'}"

    row_dict = audit_row_to_dict(row)
    row_dict["gl_postings_json"] = row.gl_postings_json
    row.leaf_sha256 = compute_leaf_sha256(row_dict)
    db.commit()
    db.refresh(row)

    manifest = refresh_batch_manifest(db, batch_id=row.batch_id)
    return {
        "record": audit_row_to_dict(row),
        "merkle_root": manifest.merkle_root,
    }


@app.get("/api/export-xlsx")
def export_compliance_workbook(batch_id: Optional[str] = None, db: Session = Depends(get_db)):
    if not batch_id:
        latest = db.query(BatchManifest).order_by(BatchManifest.id.desc()).first()
        batch_id = latest.batch_id if latest else None

    if not batch_id:
        raise HTTPException(status_code=404, detail="No batch available to export")

    rows = (
        db.query(SettlementAudit)
        .filter(SettlementAudit.batch_id == batch_id)
        .order_by(SettlementAudit.id.asc())
        .all()
    )
    manifest = db.query(BatchManifest).filter(BatchManifest.batch_id == batch_id).first()

    wb = openpyxl.Workbook()
    ws_audit = wb.active
    ws_audit.title = "Audit_Trail"
    ws_audit.append([
        "ID", "Batch ID", "Channel", "Order ID", "Counterparty", "GSTIN", "PAN Category",
        "UTR", "Currency", "FX Rate", "Gross INR", "Gateway Fee INR", "GST 18% INR",
        "TDS INR", "Expected Net INR", "Settled INR", "Variance INR", "Status",
        "Engine Stage", "Reason Code", "Leaf SHA-256",
    ])
    for r in rows:
        ws_audit.append([
            r.id, r.batch_id, r.source_channel, r.order_id, r.counterparty_name, r.gstin,
            r.pan_category, r.utr, r.currency, r.fx_rate, r.gross_inr, r.gateway_fee_inr,
            r.gst_on_fee_inr, r.tds_receivable_inr, r.expected_net_inr, r.settled_inr,
            r.variance_inr, r.status, r.engine_stage, r.reason_code, r.leaf_sha256,
        ])

    ws_gl = wb.create_sheet("Double_Entry_GL")
    ws_gl.append(["Order ID", "Account Code", "Account Name", "Side", "Amount INR"])
    for r in rows:
        for posting in json.loads(r.gl_postings_json or "[]"):
            ws_gl.append([
                posting["order_id"],
                posting["account_code"],
                posting["account_name"],
                posting["side"],
                posting["amount_inr"],
            ])

    ws_merkle = wb.create_sheet("Merkle_Certificate")
    ws_merkle.append(["Field", "Value"])
    ws_merkle.append(["Batch ID", batch_id])
    ws_merkle.append(["Batch Merkle Root (SHA-256)", manifest.merkle_root if manifest else compute_merkle_root([r.leaf_sha256 for r in rows])])
    ws_merkle.append(["Total Audited Records", len(rows)])
    ws_merkle.append(["Verified / Approved Count", sum(1 for r in rows if r.status in ("VERIFIED", "CONTROLLER_APPROVED"))])
    ws_merkle.append(["Exceptions / Disputed Count", sum(1 for r in rows if r.status in ("EXCEPTION", "DISPUTED"))])
    ws_merkle.append(["Leakage Blocked vs Un-gated LLM (INR)", manifest.leakage_blocked_inr if manifest else 0.0])

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="finops_compliance_{batch_id}.xlsx"'},
    )


@app.post("/api/copilot")
def finops_copilot(req: CopilotRequest, db: Session = Depends(get_db)) -> Dict[str, Any]:
    batch_id = req.batch_id
    if not batch_id:
        latest = db.query(BatchManifest).order_by(BatchManifest.id.desc()).first()
        batch_id = latest.batch_id if latest else None

    rows = (
        db.query(SettlementAudit)
        .filter(SettlementAudit.batch_id == batch_id)
        .order_by(SettlementAudit.id.asc())
        .all()
        if batch_id
        else []
    )
    manifest = db.query(BatchManifest).filter(BatchManifest.batch_id == batch_id).first() if batch_id else None

    exceptions = [r for r in rows if r.status in ("EXCEPTION", "DISPUTED")]
    context_summary = {
        "batch_id": batch_id,
        "merkle_root": manifest.merkle_root if manifest else None,
        "total_records": len(rows),
        "verified_count": sum(1 for r in rows if r.status in ("VERIFIED", "CONTROLLER_APPROVED")),
        "exception_count": len(exceptions),
        "leakage_blocked_inr": manifest.leakage_blocked_inr if manifest else 0.0,
        "exceptions": [
            {
                "order_id": r.order_id,
                "counterparty": r.counterparty_name,
                "utr": r.utr,
                "gross_inr": r.gross_inr,
                "settled_inr": r.settled_inr,
                "variance_inr": r.variance_inr,
                "reason_code": r.reason_code,
                "auditor_notes": r.auditor_notes,
            }
            for r in exceptions
        ],
    }

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if gemini_key and gemini_key != "MY_GEMINI_API_KEY":
        try:
            from google import genai  # type: ignore

            client = genai.Client(api_key=gemini_key)
            prompt = (
                "You are an Indian B2B FinOps Controller Copilot. Answer concisely using ONLY the grounded "
                "ledger data below. Always cite exact Order IDs, UTRs, and INR figures.\n\n"
                f"Ledger Context:\n{json.dumps(context_summary)}\n\nQuestion: {req.question}"
            )
            resp = client.models.generate_content(
                model="gemini-3.5-flash-lite",
                contents=prompt,
            )
            return {
                "answer": resp.text or "",
                "grounded_records": len(rows),
                "batch_id": batch_id,
            }
        except Exception:
            pass

    # Deterministic grounded fallback citing exact Order IDs, UTRs, and INR figures
    exc_lines = [
        f"- {e['order_id']} ({e['counterparty']}, UTR {e['utr']}): {e['reason_code']} | Gross INR {e['gross_inr']:,.2f} | Settled INR {e['settled_inr']:,.2f} | Variance INR {e['variance_inr']:,.2f}"
        for e in context_summary["exceptions"][:6]
    ]
    answer = (
        f"Batch {batch_id} has {context_summary['total_records']} audited settlements "
        f"({context_summary['verified_count']} verified, {context_summary['exception_count']} blocked exceptions) "
        f"with INR {context_summary['leakage_blocked_inr']:,.2f} in leakage prevented.\n\n"
        "Key flagged items:\n" + ("\n".join(exc_lines) if exc_lines else "No open exceptions in this batch.")
    )
    return {
        "answer": answer,
        "grounded_records": len(rows),
        "batch_id": batch_id,
    }
