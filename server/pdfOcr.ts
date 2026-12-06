import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { extractText, getDocumentProxy } from 'unpdf';

export const INVOICES_DIR = process.env.VERCEL ? '/tmp/invoices' : path.resolve(process.cwd(), 'invoices');

interface InvoiceSpec {
  filename: string;
  invoice_no: string;
  order_id: string;
  date: string;
  supplier: string;
  supplier_gstin: string;
  buyer: string;
  buyer_gstin: string;
  hsn_sac: string;
  utr: string;
  tds_section: string;
  gross_inr: number;
  gateway_fee_inr: number;
  gst_on_fee_inr: number;
  tds_receivable_inr: number;
  expected_net_inr: number;
}

const SAMPLE_SPECS: InvoiceSpec[] = [
  {
    filename: 'INV-ORD-1036.pdf',
    invoice_no: 'INV-2026-1036',
    order_id: 'ORD-1036',
    date: '2026-12-04',
    supplier: 'Deccan Cloud Services Pvt Ltd',
    supplier_gstin: '36AAACD8821K1Z4',
    buyer: 'FinOps Enterprise India Pvt Ltd',
    buyer_gstin: '29AABCF1042M1Z9',
    hsn_sac: '998314 - Cloud Infrastructure & API Hosting',
    utr: 'RZP_UTR_2612041036',
    tds_section: 'Sec 194J (10%)',
    gross_inr: 250000.0,
    gateway_fee_inr: 5000.0,
    gst_on_fee_inr: 900.0,
    tds_receivable_inr: 25000.0,
    expected_net_inr: 219100.0,
  },
  {
    filename: 'INV-ORD-1051.pdf',
    invoice_no: 'INV-2026-1051',
    order_id: 'ORD-1051',
    date: '2026-12-05',
    supplier: 'Godavari Agro Exports Pvt Ltd',
    supplier_gstin: '37AABCG4410P1Z2',
    buyer: 'FinOps Enterprise India Pvt Ltd',
    buyer_gstin: '29AABCF1042M1Z9',
    hsn_sac: '100630 - Basmati & Specialty Grain Export Lot',
    utr: 'RZP_UTR_2612051051',
    tds_section: 'Sec 194C (2%)',
    gross_inr: 180000.0,
    gateway_fee_inr: 3600.0,
    gst_on_fee_inr: 648.0,
    tds_receivable_inr: 3600.0,
    expected_net_inr: 172152.0,
  },
];

function formatInr(n: number): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function renderInvoicePdf(filepath: string, spec: InvoiceSpec): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const stream = fs.createWriteStream(filepath);
    doc.pipe(stream);

    doc.rect(0, 0, doc.page.width, 96).fill('#0F172A');
    doc.fillColor('#FFFFFF').fontSize(18).font('Helvetica-Bold').text('TAX INVOICE (GST COMPLIANT)', 48, 28);
    doc
      .fontSize(10)
      .font('Helvetica')
      .text(`Invoice No: ${spec.invoice_no}   |   Order ID: ${spec.order_id}   |   Date: ${spec.date}`, 48, 56);

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11);
    doc.text('Supplier Details', 48, 122);
    doc.text('Recipient / Buyer Details', 310, 122);

    doc.font('Helvetica').fontSize(10);
    doc.text(spec.supplier, 48, 140);
    doc.text(spec.buyer, 310, 140);
    doc.text(`GSTIN: ${spec.supplier_gstin}`, 48, 156);
    doc.text(`GSTIN: ${spec.buyer_gstin}`, 310, 156);
    doc.text(`UTR Ref: ${spec.utr}`, 48, 172);
    doc.text(`TDS Profile: ${spec.tds_section}`, 310, 172);

    const boxTop = 210;
    doc.rect(48, boxTop, 500, 160).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10);
    doc.text(`Description / HSN-SAC: ${spec.hsn_sac}`, 60, boxTop + 14);

    const lineItems: Array<[string, string, boolean]> = [
      ['Gross Invoice Value (INR)', `INR ${formatInr(spec.gross_inr)}`, false],
      ['Contracted Razorpay Gateway Fee (2.00%)', `- INR ${formatInr(spec.gateway_fee_inr)}`, false],
      ['GST on Gateway Fee (18.00% ITC Eligible)', `- INR ${formatInr(spec.gst_on_fee_inr)}`, false],
      [`Income Tax TDS Deduction (${spec.tds_section})`, `- INR ${formatInr(spec.tds_receivable_inr)}`, false],
      ['Expected Net Nodal Bank Settlement (INR)', `INR ${formatInr(spec.expected_net_inr)}`, true],
    ];

    let y = boxTop + 42;
    for (const [label, amount, isBold] of lineItems) {
      doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      doc.text(label, 60, y);
      doc.text(amount, 360, y, { width: 174, align: 'right' });
      y += 22;
    }

    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#475569')
      .text(
        'Generated for Autonomous AI Finance Controller 3-Way Match (PDF Invoice <-> ERP Ledger <-> Bank UTR).',
        48,
        740,
      );

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}

export async function ensureSampleInvoices(): Promise<void> {
  fs.mkdirSync(INVOICES_DIR, { recursive: true });
  for (const spec of SAMPLE_SPECS) {
    const target = path.join(INVOICES_DIR, spec.filename);
    await renderInvoicePdf(target, spec);
  }
}

export async function extractInvoiceFieldsFromPdf(pdfBuffer: Buffer) {
  const uint8 = new Uint8Array(pdfBuffer);
  const proxy = await getDocumentProxy(uint8);
  const { totalPages, text } = await extractText(proxy, { mergePages: true });

  const find = (regex: RegExp): string | null => {
    const m = text.match(regex);
    return m ? m[1].trim() : null;
  };

  const parseAmount = (regex: RegExp): number | null => {
    const raw = find(regex);
    if (!raw) return null;
    const num = Number(raw.replace(/,/g, ''));
    return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
  };

  return {
    invoice_no: find(/Invoice\s*No:\s*([A-Z0-9\-]+)/i),
    order_id: find(/Order\s*ID:\s*([A-Z0-9\-]+)/i),
    gstin: find(/GSTIN:\s*([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})/i),
    utr: find(/UTR\s*Ref:\s*([A-Z0-9_]+)/i),
    gross_inr: parseAmount(/Gross\s*Invoice\s*Value\s*\(INR\)\s*INR\s*([\d,]+\.\d{2})/i),
    gateway_fee_inr: parseAmount(/Gateway\s*Fee\s*\(2\.00%\)\s*-\s*INR\s*([\d,]+\.\d{2})/i),
    gst_on_fee_inr: parseAmount(/GST\s*on\s*Gateway\s*Fee\s*\(18\.00%[^\)]*\)\s*-\s*INR\s*([\d,]+\.\d{2})/i),
    tds_receivable_inr: parseAmount(/TDS\s*Deduction\s*\(.*?\)\s*-\s*INR\s*([\d,]+\.\d{2})/i),
    expected_net_inr: parseAmount(/Expected\s*Net\s*Nodal\s*Bank\s*Settlement\s*\(INR\)\s*INR\s*([\d,]+\.\d{2})/i),
    page_count: totalPages,
    raw_excerpt: text.slice(0, 1000),
  };
}
