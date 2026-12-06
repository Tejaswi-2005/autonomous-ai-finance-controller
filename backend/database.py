"""Persistent double-entry SQLite database & Merkle audit proof engine."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import Column, DateTime, Float, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

DB_PATH = os.getenv("FINOPS_DB_PATH", "finops_controller.db")
DATABASE_URL = f"sqlite:///{DB_PATH}"

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False},
    echo=False,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


class SettlementAudit(Base):
    __tablename__ = "settlement_audits"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    batch_id = Column(String(64), index=True, nullable=False)
    source_channel = Column(String(32), nullable=False)
    order_id = Column(String(64), index=True, nullable=False)
    counterparty_name = Column(String(160), nullable=False)
    gstin = Column(String(32), nullable=False)
    pan_category = Column(String(32), nullable=False)
    utr = Column(String(64), index=True, nullable=False)
    currency = Column(String(8), nullable=False, default="INR")
    fx_rate = Column(Float, nullable=False, default=1.0)
    gross_inr = Column(Float, nullable=False)
    gateway_fee_inr = Column(Float, nullable=False)
    gst_on_fee_inr = Column(Float, nullable=False)
    tds_receivable_inr = Column(Float, nullable=False)
    expected_net_inr = Column(Float, nullable=False)
    settled_inr = Column(Float, nullable=False)
    variance_inr = Column(Float, nullable=False)
    status = Column(String(32), index=True, nullable=False)
    engine_stage = Column(String(48), nullable=False)
    reason_code = Column(String(64), nullable=False)
    analyst_notes = Column(Text, nullable=False, default="")
    auditor_notes = Column(Text, nullable=False, default="")
    gl_postings_json = Column(Text, nullable=False, default="[]")
    leaf_sha256 = Column(String(64), nullable=False)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )


class BatchManifest(Base):
    __tablename__ = "batch_manifests"

    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(String(64), unique=True, index=True, nullable=False)
    merkle_root = Column(String(64), nullable=False)
    record_count = Column(Integer, nullable=False, default=0)
    verified_count = Column(Integer, nullable=False, default=0)
    exception_count = Column(Integer, nullable=False, default=0)
    leakage_blocked_inr = Column(Float, nullable=False, default=0.0)
    policy_json = Column(Text, nullable=False, default="{}")
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )


def init_db() -> None:
    Base.metadata.create_all(bind=engine)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _canonical_round(val: float) -> str:
    return f"{float(val):.2f}"


def compute_leaf_sha256(payload: Dict[str, Any]) -> str:
    """Compute canonical SHA-256 digest over all financial & audit fields."""
    canonical_obj = {
        "batch_id": str(payload.get("batch_id", "")),
        "source_channel": str(payload.get("source_channel", "")),
        "order_id": str(payload.get("order_id", "")),
        "counterparty_name": str(payload.get("counterparty_name", "")),
        "gstin": str(payload.get("gstin", "")),
        "pan_category": str(payload.get("pan_category", "")),
        "utr": str(payload.get("utr", "")),
        "currency": str(payload.get("currency", "INR")),
        "fx_rate": f"{float(payload.get('fx_rate', 1.0)):.6f}",
        "gross_inr": _canonical_round(payload.get("gross_inr", 0.0)),
        "gateway_fee_inr": _canonical_round(payload.get("gateway_fee_inr", 0.0)),
        "gst_on_fee_inr": _canonical_round(payload.get("gst_on_fee_inr", 0.0)),
        "tds_receivable_inr": _canonical_round(payload.get("tds_receivable_inr", 0.0)),
        "expected_net_inr": _canonical_round(payload.get("expected_net_inr", 0.0)),
        "settled_inr": _canonical_round(payload.get("settled_inr", 0.0)),
        "variance_inr": _canonical_round(payload.get("variance_inr", 0.0)),
        "status": str(payload.get("status", "")),
        "engine_stage": str(payload.get("engine_stage", "")),
        "reason_code": str(payload.get("reason_code", "")),
        "analyst_notes": str(payload.get("analyst_notes", "")),
        "auditor_notes": str(payload.get("auditor_notes", "")),
        "gl_postings_json": str(payload.get("gl_postings_json", "[]")),
    }
    serialized = json.dumps(canonical_obj, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def compute_merkle_root(leaf_hashes: List[str]) -> str:
    """Compute deterministic SHA-256 Merkle root across all leaf hashes."""
    if not leaf_hashes:
        return hashlib.sha256(b"EMPTY_FINOPS_BATCH").hexdigest()

    level = list(leaf_hashes)
    while len(level) > 1:
        next_level: List[str] = []
        for i in range(0, len(level), 2):
            left = level[i]
            right = level[i + 1] if i + 1 < len(level) else left
            combined = f"{left}{right}".encode("utf-8")
            next_level.append(hashlib.sha256(combined).hexdigest())
        level = next_level
    return level[0]


def refresh_batch_manifest(
    db: Session,
    batch_id: str,
    policy_dict: Optional[Dict[str, Any]] = None,
    leakage_blocked_inr: Optional[float] = None,
) -> BatchManifest:
    rows = (
        db.query(SettlementAudit)
        .filter(SettlementAudit.batch_id == batch_id)
        .order_by(SettlementAudit.id.asc())
        .all()
    )
    leaves = [r.leaf_sha256 for r in rows]
    merkle_root = compute_merkle_root(leaves)
    verified_count = sum(1 for r in rows if r.status in ("VERIFIED", "CONTROLLER_APPROVED"))
    exception_count = sum(1 for r in rows if r.status in ("EXCEPTION", "DISPUTED"))

    manifest = db.query(BatchManifest).filter(BatchManifest.batch_id == batch_id).first()
    if manifest is None:
        manifest = BatchManifest(
            batch_id=batch_id,
            merkle_root=merkle_root,
            record_count=len(rows),
            verified_count=verified_count,
            exception_count=exception_count,
            leakage_blocked_inr=float(leakage_blocked_inr or 0.0),
            policy_json=json.dumps(policy_dict or {}),
        )
        db.add(manifest)
    else:
        manifest.merkle_root = merkle_root
        manifest.record_count = len(rows)
        manifest.verified_count = verified_count
        manifest.exception_count = exception_count
        if leakage_blocked_inr is not None:
            manifest.leakage_blocked_inr = float(leakage_blocked_inr)
        if policy_dict is not None:
            manifest.policy_json = json.dumps(policy_dict)

    db.commit()
    db.refresh(manifest)
    return manifest


def audit_row_to_dict(row: SettlementAudit) -> Dict[str, Any]:
    return {
        "id": row.id,
        "batch_id": row.batch_id,
        "source_channel": row.source_channel,
        "order_id": row.order_id,
        "counterparty_name": row.counterparty_name,
        "gstin": row.gstin,
        "pan_category": row.pan_category,
        "utr": row.utr,
        "currency": row.currency,
        "fx_rate": row.fx_rate,
        "gross_inr": row.gross_inr,
        "gateway_fee_inr": row.gateway_fee_inr,
        "gst_on_fee_inr": row.gst_on_fee_inr,
        "tds_receivable_inr": row.tds_receivable_inr,
        "expected_net_inr": row.expected_net_inr,
        "settled_inr": row.settled_inr,
        "variance_inr": row.variance_inr,
        "status": row.status,
        "engine_stage": row.engine_stage,
        "reason_code": row.reason_code,
        "analyst_notes": row.analyst_notes,
        "auditor_notes": row.auditor_notes,
        "gl_postings": json.loads(row.gl_postings_json or "[]"),
        "leaf_sha256": row.leaf_sha256,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }
