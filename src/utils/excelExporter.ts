import { Product, Sale, Customer, CustomerWithdrawal, Cheque, Supplier, CustomerTransaction } from '../types';
import { formatPaymentMethod, getLocalDateKey, sanitizeSpreadsheetString } from './formatters';

interface ColumnDef {
  key: string;
  label: string;
  type: 'string' | 'number';
  width?: number;
}

function escapeXml(value: string): string {
  // Strip XML 1.0 illegal control characters before escaping entities
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

// IEEE 802.3 CRC-32 table for valid ZIP archives
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries: { name: string; content: string }[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const checksum = crc32(dataBytes);

    // Local file header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // compression: store
    lv.setUint16(10, 0, true); // mod time (00:00:00)
    lv.setUint16(12, 0x0021, true); // valid DOS mod date (1980-01-01)
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central directory header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true); // valid DOS mod date (1980-01-01)
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/**
 * Builds a valid OpenXML .xlsx workbook binary in pure TypeScript (0 external dependencies, 0 CVEs).
 */
export function buildXlsxBytes(rows: Record<string, any>[], columns: ColumnDef[], sheetName = 'Datos'): Uint8Array {
  const safeSheetName = escapeXml(sheetName.replace(/[\[\]*?/\\:]/g, '').slice(0, 31) || 'Datos');

  const colsXml = columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.width || 20}" customWidth="1"/>`)
    .join('');

  const headerCells = columns
    .map((c, idx) => {
      const ref = `${colIndexToLetter(idx)}1`;
      const val = escapeXml(sanitizeSpreadsheetString(c.label));
      return `<c r="${ref}" t="inlineStr" s="1"><is><t>${val}</t></is></c>`;
    })
    .join('');

  const bodyRowsXml = rows
    .map((row, rowIdx) => {
      const excelRowNum = rowIdx + 2;
      const cells = columns
        .map((col, colIdx) => {
          const ref = `${colIndexToLetter(colIdx)}${excelRowNum}`;
          const raw = row[col.key];
          if (col.type === 'number') {
            const num = Number(raw);
            return `<c r="${ref}" t="n"><v>${Number.isFinite(num) ? num : 0}</v></c>`;
          }
          const safeText = escapeXml(sanitizeSpreadsheetString(raw ?? ''));
          return `<c r="${ref}" t="inlineStr"><is><t>${safeText}</t></is></c>`;
        })
        .join('');
      return `<row r="${excelRowNum}">${cells}</row>`;
    })
    .join('');

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${colsXml}</cols>` +
    `<sheetData><row r="1">${headerCells}</row>${bodyRowsXml}</sheetData>` +
    `</worksheet>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
    `</cellXfs>` +
    `</styleSheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${safeSheetName}" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  return createStoredZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml }
  ]);
}

function downloadXlsx(rows: Record<string, any>[], columns: ColumnDef[], fileName: string, sheetName = 'Datos') {
  const bytes = buildXlsxBytes(rows, columns, sheetName);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${fileName}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const exportProductsExcel = (products: Product[], suppliers: Supplier[]) => {
  const supplierMap = new Map(suppliers.map(s => [s.id, s.name]));
  const rows = products.map(p => ({
    code: p.code,
    name: p.name,
    category: p.category,
    supplier: supplierMap.get(p.supplierId) || 'Sin Proveedor',
    costPrice: p.costPrice,
    salePrice: p.salePrice,
    margin: p.costPrice > 0 ? `${(((p.salePrice - p.costPrice) / p.costPrice) * 100).toFixed(1)}%` : '0%',
    stock: p.stock,
    minStock: p.minStock,
    stockState: p.stock <= p.minStock ? 'BAJO STOCK' : 'Normal',
    unit: p.unit,
    updatedAt: new Date(p.updatedAt).toLocaleDateString('es-AR')
  }));

  downloadXlsx(
    rows,
    [
      { key: 'code', label: 'Código/SKU', type: 'string', width: 18 },
      { key: 'name', label: 'Producto', type: 'string', width: 32 },
      { key: 'category', label: 'Categoría', type: 'string', width: 20 },
      { key: 'supplier', label: 'Proveedor', type: 'string', width: 24 },
      { key: 'costPrice', label: 'Precio Costo ($)', type: 'number', width: 16 },
      { key: 'salePrice', label: 'Precio Venta ($)', type: 'number', width: 16 },
      { key: 'margin', label: 'Margen (%)', type: 'string', width: 12 },
      { key: 'stock', label: 'Stock Actual', type: 'number', width: 14 },
      { key: 'minStock', label: 'Stock Mínimo', type: 'number', width: 14 },
      { key: 'stockState', label: 'Estado Stock', type: 'string', width: 14 },
      { key: 'unit', label: 'Unidad', type: 'string', width: 10 },
      { key: 'updatedAt', label: 'Última Actualización', type: 'string', width: 18 }
    ],
    `Inventario_Productos_${getLocalDateKey()}`,
    'Inventario'
  );
};

export const exportSalesExcel = (sales: Sale[]) => {
  const rows = sales.map(s => ({
    invoiceNumber: s.invoiceNumber,
    date: new Date(s.date).toLocaleString('es-AR'),
    customer: s.customerName || 'Consumidor Final',
    totalAmount: s.totalAmount,
    paymentMethod:
      s.paymentMethod === 'mixed' && s.paymentsBreakdown?.length
        ? `Mixto (${s.paymentsBreakdown.map(p => `${formatPaymentMethod(p.method)} $${p.amount}`).join(' + ')})`
        : formatPaymentMethod(s.paymentMethod),
    status: s.status === 'completed' ? 'Completada' : 'Anulada',
    itemCount: s.items.reduce((acc, i) => acc + i.quantity, 0),
    notes: s.notes || ''
  }));

  downloadXlsx(
    rows,
    [
      { key: 'invoiceNumber', label: 'Comprobante', type: 'string', width: 20 },
      { key: 'date', label: 'Fecha y Hora', type: 'string', width: 22 },
      { key: 'customer', label: 'Cliente', type: 'string', width: 26 },
      { key: 'totalAmount', label: 'Total ($)', type: 'number', width: 16 },
      { key: 'paymentMethod', label: 'Método de Pago', type: 'string', width: 28 },
      { key: 'status', label: 'Estado', type: 'string', width: 14 },
      { key: 'itemCount', label: 'Cant. Ítems', type: 'number', width: 12 },
      { key: 'notes', label: 'Notas', type: 'string', width: 32 }
    ],
    `Ventas_${getLocalDateKey()}`,
    'Ventas'
  );
};

export const exportCustomersExcel = (customers: Customer[]) => {
  const rows = customers.map(c => ({
    name: c.name,
    dniCuit: c.dniCuit,
    phone: c.phone,
    email: c.email,
    address: c.address,
    creditLimit: c.creditLimit,
    currentBalance: c.currentBalance,
    status: c.currentBalance > c.creditLimit ? 'EXCEDIDO' : c.currentBalance > 0 ? 'CON DEUDA' : 'AL DÍA'
  }));

  downloadXlsx(
    rows,
    [
      { key: 'name', label: 'Cliente', type: 'string', width: 28 },
      { key: 'dniCuit', label: 'DNI / CUIT', type: 'string', width: 18 },
      { key: 'phone', label: 'Teléfono', type: 'string', width: 18 },
      { key: 'email', label: 'Email', type: 'string', width: 26 },
      { key: 'address', label: 'Dirección', type: 'string', width: 28 },
      { key: 'creditLimit', label: 'Límite Crédito ($)', type: 'number', width: 18 },
      { key: 'currentBalance', label: 'Saldo Deuda ($)', type: 'number', width: 18 },
      { key: 'status', label: 'Estado Deuda', type: 'string', width: 14 }
    ],
    `Cuentas_Corrientes_${getLocalDateKey()}`,
    'Clientes'
  );
};

export const exportCustomerTransactionsExcel = (
  transactions: CustomerTransaction[],
  customers: Customer[]
) => {
  const customerMap = new Map(customers.map(c => [c.id, c.name]));
  const rows = transactions.map(t => ({
    date: new Date(t.date).toLocaleString('es-AR'),
    customer: customerMap.get(t.customerId) || t.customerId,
    type: t.type,
    description: t.description,
    amount: t.amount,
    balanceAfter: t.balanceAfter
  }));

  downloadXlsx(
    rows,
    [
      { key: 'date', label: 'Fecha', type: 'string', width: 22 },
      { key: 'customer', label: 'Cliente', type: 'string', width: 26 },
      { key: 'type', label: 'Tipo', type: 'string', width: 18 },
      { key: 'description', label: 'Descripción', type: 'string', width: 36 },
      { key: 'amount', label: 'Monto ($)', type: 'number', width: 16 },
      { key: 'balanceAfter', label: 'Saldo Posterior ($)', type: 'number', width: 18 }
    ],
    `Movimientos_CtaCte_${getLocalDateKey()}`,
    'Movimientos'
  );
};

export const exportWithdrawalsExcel = (withdrawals: CustomerWithdrawal[]) => {
  const rows: Record<string, any>[] = [];
  withdrawals.forEach(w => {
    w.items.forEach(item => {
      rows.push({
        withdrawalNumber: w.withdrawalNumber,
        date: new Date(w.date).toLocaleString('es-AR'),
        customerName: w.customerName,
        productName: item.productName,
        productCode: item.productCode,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        status: w.status === 'pending' ? 'Pendiente Facturar' : w.status === 'billed' ? 'Facturado' : 'Devuelto',
        notes: w.notes || ''
      });
    });
  });

  downloadXlsx(
    rows,
    [
      { key: 'withdrawalNumber', label: 'N° Retiro', type: 'string', width: 18 },
      { key: 'date', label: 'Fecha', type: 'string', width: 22 },
      { key: 'customerName', label: 'Cliente', type: 'string', width: 26 },
      { key: 'productName', label: 'Producto', type: 'string', width: 28 },
      { key: 'productCode', label: 'Código', type: 'string', width: 16 },
      { key: 'quantity', label: 'Cantidad', type: 'number', width: 12 },
      { key: 'unitPrice', label: 'Precio Unit. ($)', type: 'number', width: 16 },
      { key: 'totalPrice', label: 'Total ($)', type: 'number', width: 16 },
      { key: 'status', label: 'Estado', type: 'string', width: 18 },
      { key: 'notes', label: 'Notas', type: 'string', width: 28 }
    ],
    `Mercaderia_Retirada_${getLocalDateKey()}`,
    'Retiros'
  );
};

export const exportChequesExcel = (cheques: Cheque[]) => {
  const rows = cheques.map(c => ({
    number: c.number,
    bank: c.bank,
    issuerName: c.issuerName,
    issuerCuit: c.issuerCuit || '-',
    customerName: c.customerName || '-',
    amount: c.amount,
    issueDate: new Date(c.issueDate).toLocaleDateString('es-AR'),
    dueDate: new Date(c.dueDate).toLocaleDateString('es-AR'),
    status: formatChequeStatus(c.status),
    notes: c.notes || ''
  }));

  downloadXlsx(
    rows,
    [
      { key: 'number', label: 'N° Cheque', type: 'string', width: 16 },
      { key: 'bank', label: 'Banco', type: 'string', width: 22 },
      { key: 'issuerName', label: 'Emisor', type: 'string', width: 26 },
      { key: 'issuerCuit', label: 'CUIT Emisor', type: 'string', width: 18 },
      { key: 'customerName', label: 'Cliente', type: 'string', width: 24 },
      { key: 'amount', label: 'Monto ($)', type: 'number', width: 16 },
      { key: 'issueDate', label: 'Fecha Emisión', type: 'string', width: 16 },
      { key: 'dueDate', label: 'Fecha Cobro/Venc.', type: 'string', width: 18 },
      { key: 'status', label: 'Estado', type: 'string', width: 14 },
      { key: 'notes', label: 'Notas', type: 'string', width: 28 }
    ],
    `Cartera_Cheques_${getLocalDateKey()}`,
    'Cheques'
  );
};

const formatChequeStatus = (status: string) => {
  switch (status) {
    case 'pending':
      return 'Pendiente';
    case 'in_wallet':
      return 'En Cartera';
    case 'deposited':
      return 'Depositado';
    case 'cashed':
      return 'Cobrado';
    case 'endorsed':
      return 'Endosado';
    case 'rejected':
      return 'Rechazado';
    default:
      return status;
  }
};
