"""GST Tax Invoice PDF generator (reportlab) and 3-way PDF OCR verifier (pypdf)."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from pypdf import PdfReader
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

INVOICES_DIR = Path(os.getenv("FINOPS_INVOICES_DIR", "invoices"))


def ensure_sample_invoices() -> List[str]:
    """Generate INV-ORD-1036.pdf and INV-ORD-1051.pdf with authentic Indian GST & TDS breakdowns."""
    INVOICES_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        {
            "filename": "INV-ORD-1036.pdf",
            "invoice_no": "INV-2026-1036",
            "order_id": "ORD-1036",
            "date": "2026-12-04",
            "supplier": "Deccan Cloud Services Pvt Ltd",
            "supplier_gstin": "36AAACD8821K1Z4",
            "buyer": "FinOps Enterprise India Pvt Ltd",
            "buyer_gstin": "29AABCF1042M1Z9",
            "hsn_sac": "998314 - Cloud Infrastructure & API Hosting",
            "utr": "RZP_UTR_2612041036",
            "pan_category": "TECH_10PCT",
            "tds_section": "Sec 194J (10%)",
            "gross_inr": 250000.00,
            "gateway_fee_inr": 5000.00,
            "gst_on_fee_inr": 900.00,
            "tds_receivable_inr": 25000.00,
            "expected_net_inr": 219100.00,
        },
        {
            "filename": "INV-ORD-1051.pdf",
            "invoice_no": "INV-2026-1051",
            "order_id": "ORD-1051",
            "date": "2026-12-05",
            "supplier": "Godavari Agro Exports Pvt Ltd",
            "supplier_gstin": "37AABCG4410P1Z2",
            "buyer": "FinOps Enterprise India Pvt Ltd",
            "buyer_gstin": "29AABCF1042M1Z9",
            "hsn_sac": "100630 - Basmati & Specialty Grain Export Lot",
            "utr": "RZP_UTR_2612051051",
            "pan_category": "COMPANY_2PCT",
            "tds_section": "Sec 194C (2%)",
            "gross_inr": 180000.00,
            "gateway_fee_inr": 3600.00,
            "gst_on_fee_inr": 648.00,
            "tds_receivable_inr": 3600.00,
            "expected_net_inr": 172152.00,
        },
    ]

    generated: List[str] = []
    for spec in specs:
        target = INVOICES_DIR / spec["filename"]
        _render_gst_invoice_pdf(target, spec)
        generated.append(str(target))
    return generated


def _render_gst_invoice_pdf(filepath: Path, spec: Dict[str, Any]) -> None:
    c = canvas.Canvas(str(filepath), pagesize=A4)
    width, height = A4

    # Header bar
    c.setFillColor(colors.HexColor("#0F172A"))
    c.rect(0, height - 34 * mm, width, 34 * mm, fill=True, stroke=False)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 18)
    c.drawString(20 * mm, height - 16 * mm, "TAX INVOICE (GST COMPLIANT)")
    c.setFont("Helvetica", 10)
    c.drawString(20 * mm, height - 24 * mm, f"Invoice No: {spec['invoice_no']}   |   Order ID: {spec['order_id']}   |   Date: {spec['date']}")

    y = height - 48 * mm
    c.setFillColor(colors.HexColor("#0F172A"))
    c.setFont("Helvetica-Bold", 11)
    c.drawString(20 * mm, y, "Supplier Details")
    c.drawString(110 * mm, y, "Recipient / Buyer Details")

    y -= 6 * mm
    c.setFont("Helvetica", 10)
    c.drawString(20 * mm, y, spec["supplier"])
    c.drawString(110 * mm, y, spec["buyer"])
    y -= 5 * mm
    c.drawString(20 * mm, y, f"GSTIN: {spec['supplier_gstin']}")
    c.drawString(110 * mm, y, f"GSTIN: {spec['buyer_gstin']}")
    y -= 5 * mm
    c.drawString(20 * mm, y, f"UTR Ref: {spec['utr']}")
    c.drawString(110 * mm, y, f"TDS Profile: {spec['tds_section']}")

    # Line items box
    y -= 14 * mm
    c.setStrokeColor(colors.HexColor("#CBD5E1"))
    c.setFillColor(colors.HexColor("#F8FAFC"))
    c.rect(20 * mm, y - 54 * mm, 170 * mm, 54 * mm, fill=True, stroke=True)

    c.setFillColor(colors.HexColor("#0F172A"))
    c.setFont("Helvetica-Bold", 10)
    c.drawString(24 * mm, y - 8 * mm, f"Description / HSN-SAC: {spec['hsn_sac']}")

    rows = [
        ("Gross Invoice Value (INR)", f"INR {spec['gross_inr']:,.2f}"),
        ("Contracted Razorpay Gateway Fee (2.00%)", f"- INR {spec['gateway_fee_inr']:,.2f}"),
        ("GST on Gateway Fee (18.00% ITC Eligible)", f"- INR {spec['gst_on_fee_inr']:,.2f}"),
        (f"Income Tax TDS Deduction ({spec['tds_section']})", f"- INR {spec['tds_receivable_inr']:,.2f}"),
        ("Expected Net Nodal Bank Settlement (INR)", f"INR {spec['expected_net_inr']:,.2f}"),
    ]
    ry = y - 18 * mm
    for idx, (label, amount) in enumerate(rows):
        is_total = idx == len(rows) - 1
        c.setFont("Helvetica-Bold" if is_total else "Helvetica", 10)
        c.drawString(24 * mm, ry, label)
        c.drawRightString(185 * mm, ry, amount)
        ry -= 8 * mm

    c.setFont("Helvetica", 9)
    c.setFillColor(colors.HexColor("#475569"))
    c.drawString(20 * mm, 24 * mm, "Generated for Autonomous AI Finance Controller 3-Way Match (PDF Invoice <-> ERP Ledger <-> Bank UTR).")
    c.showPage()
    c.save()


def extract_invoice_fields_from_pdf(pdf_bytes: bytes) -> Dict[str, Any]:
    """Parse uploaded PDF invoice text with pypdf and extract structured GST/TDS fields."""
    import io

    reader = PdfReader(io.BytesIO(pdf_bytes))
    full_text = "\n".join((page.extract_text() or "") for page in reader.pages)

    def _find(pattern: str) -> Optional[str]:
        match = re.search(pattern, full_text, re.IGNORECASE)
        return match.group(1).strip() if match else None

    def _parse_amount(pattern: str) -> Optional[float]:
        raw = _find(pattern)
        if not raw:
            return None
        cleaned = raw.replace(",", "").strip()
        try:
            return round(float(cleaned), 2)
        except ValueError:
            return None

    order_id = _find(r"Order\s*ID:\s*([A-Z0-9\-]+)")
    invoice_no = _find(r"Invoice\s*No:\s*([A-Z0-9\-]+)")
    gstin = _find(r"GSTIN:\s*([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})")
    utr = _find(r"UTR\s*Ref:\s*([A-Z0-9_]+)")
    gross_inr = _parse_amount(r"Gross\s*Invoice\s*Value\s*\(INR\)\s*INR\s*([\d,]+\.\d{2})")
    gateway_fee_inr = _parse_amount(r"Gateway\s*Fee\s*\(2\.00%\)\s*-\s*INR\s*([\d,]+\.\d{2})")
    gst_on_fee_inr = _parse_amount(r"GST\s*on\s*Gateway\s*Fee\s*\(18\.00%[^\)]*\)\s*-\s*INR\s*([\d,]+\.\d{2})")
    tds_inr = _parse_amount(r"TDS\s*Deduction\s*\(.*?\)\s*-\s*INR\s*([\d,]+\.\d{2})")
    expected_net_inr = _parse_amount(r"Expected\s*Net\s*Nodal\s*Bank\s*Settlement\s*\(INR\)\s*INR\s*([\d,]+\.\d{2})")

    return {
        "invoice_no": invoice_no,
        "order_id": order_id,
        "gstin": gstin,
        "utr": utr,
        "gross_inr": gross_inr,
        "gateway_fee_inr": gateway_fee_inr,
        "gst_on_fee_inr": gst_on_fee_inr,
        "tds_receivable_inr": tds_inr,
        "expected_net_inr": expected_net_inr,
        "page_count": len(reader.pages),
        "raw_excerpt": full_text[:1000],
    }
