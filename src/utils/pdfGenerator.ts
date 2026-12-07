import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Sale, StoreInfo, Customer, CustomerTransaction, CustomerWithdrawal, Product } from '../types';
import { formatPaymentMethod, getLocalDateKey, roundCurrency } from './formatters';

export const generateSaleInvoicePDF = (sale: Sale, storeInfo: StoreInfo) => {
  const doc = new jsPDF();

  const invType = sale.invoiceType || 'TICKET_X';
  const hasRealFiscalAuth = Boolean(sale.isFiscalAuthorized && sale.cae);

  let letter = 'X';
  let codeNum = 'NO FISCAL';
  let title = 'COMPROBANTE INTERNO';

  if (invType === 'FACTURA_A') {
    letter = hasRealFiscalAuth ? 'A' : 'X';
    codeNum = hasRealFiscalAuth ? 'COD. 001' : 'PROFORMA A';
    title = hasRealFiscalAuth ? 'FACTURA' : 'COMPROBANTE PROFORMA A';
  } else if (invType === 'FACTURA_B') {
    letter = hasRealFiscalAuth ? 'B' : 'X';
    codeNum = hasRealFiscalAuth ? 'COD. 006' : 'PROFORMA B';
    title = hasRealFiscalAuth ? 'FACTURA' : 'COMPROBANTE PROFORMA B';
  } else if (invType === 'FACTURA_C') {
    letter = hasRealFiscalAuth ? 'C' : 'X';
    codeNum = hasRealFiscalAuth ? 'COD. 011' : 'PROFORMA C';
    title = hasRealFiscalAuth ? 'FACTURA' : 'COMPROBANTE PROFORMA C';
  } else if (invType === 'REMITO') {
    letter = 'R';
    codeNum = 'COD. 091';
    title = 'REMITO DE ENTREGA';
  } else {
    letter = 'X';
    codeNum = 'NO FISCAL';
    title = 'COMPROBANTE NO FISCAL';
  }

  // Top Letter Box
  doc.setLineWidth(0.5);
  doc.rect(98, 10, 14, 14);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text(letter, 105, 20, { align: 'center' });

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'normal');
  doc.text(codeNum, 105, 27, { align: 'center' });

  // Left Column - EMISOR
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text((storeInfo.name || 'COMERCIO').toUpperCase().slice(0, 32), 14, 18);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Razón Social: ${storeInfo.name || '-'}`, 14, 25);
  doc.text(`Domicilio Comercial: ${storeInfo.address || '-'}`, 14, 30);
  doc.text(`Condición IVA: ${storeInfo.taxCondition || 'Responsable Inscripto'}`, 14, 35);
  doc.text(`Teléfono: ${storeInfo.phone || '-'}`, 14, 40);

  // Vertical Divider
  doc.setDrawColor(203, 213, 225);
  doc.line(105, 29, 105, 45);

  // Right Column - COMPROBANTE
  const pointOfSale = storeInfo.afipPointOfSale || storeInfo.invoicePrefix || '0001';
  doc.setFontSize(11.5);
  doc.setFont('helvetica', 'bold');
  doc.text(title, 115, 18);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Punto de Venta: ${pointOfSale}   Comp. Nro: ${sale.invoiceNumber.replace(/^FC-/, '')}`, 115, 25);
  doc.text(`Fecha de Emisión: ${new Date(sale.date).toLocaleDateString('es-AR')}`, 115, 30);
  doc.text(`CUIT Emisor: ${storeInfo.cuit || '-'}`, 115, 35);
  doc.text(`Estado: ${sale.status === 'cancelled' ? 'ANULADO' : 'EMITIDO'}`, 115, 40);

  // Horizontal Line Divider
  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.8);
  doc.line(14, 46, 196, 46);

  // CLIENT BLOCK BOX
  doc.setFillColor(248, 250, 252);
  doc.rect(14, 49, 182, 24, 'F');
  doc.rect(14, 49, 182, 24, 'S');

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`CUIT / DNI Cliente: ${sale.customerCuitDni || 'Consumidor Final'}`, 18, 55);
  doc.text(`Nombre / Razón Social: ${sale.customerName || 'Consumidor Final'}`, 18, 61);
  doc.text(`Condición IVA Cliente: ${sale.customerTaxCondition || 'Consumidor Final'}`, 18, 67);

  const paymentSummary =
    sale.paymentMethod === 'mixed' && sale.paymentsBreakdown?.length
      ? `Cobro Mixto (${sale.paymentsBreakdown
          .map(p => `${formatPaymentMethod(p.method)} $${p.amount.toLocaleString('es-AR')}`)
          .join(' + ')})`
      : formatPaymentMethod(sale.paymentMethod);

  doc.text(`Condición de Venta: ${paymentSummary.slice(0, 48)}`, 110, 55);
  doc.text(`Fecha Vencimiento: ${new Date(sale.date).toLocaleDateString('es-AR')}`, 110, 61);
  if (sale.notes) {
    doc.setFont('helvetica', 'normal');
    doc.text(`Obs.: ${sale.notes.slice(0, 50)}`, 110, 67);
  }

  // Table Items using dynamic tax rate & item unit
  const isFacturaA = invType === 'FACTURA_A';
  const taxRate = Number.isFinite(storeInfo.defaultTaxRate) ? storeInfo.defaultTaxRate : 21;
  const taxDivisor = 1 + taxRate / 100;

  const tableData = sale.items.map(item => {
    const unitP = isFacturaA ? roundCurrency(item.unitPrice / taxDivisor) : item.unitPrice;
    const subt = isFacturaA ? roundCurrency(item.subtotal / taxDivisor) : item.subtotal;
    return [
      item.code || '-',
      item.productName,
      item.quantity,
      item.unit || 'un',
      `$${unitP.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      isFacturaA ? `${taxRate}%` : '-',
      `$${subt.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    ];
  });

  autoTable(doc, {
    startY: 77,
    head: isFacturaA
      ? [['Código', 'Producto / Descripción', 'Cant.', 'U.M.', 'Precio Neto', 'IVA', 'Subtotal Neto']]
      : [['Código', 'Producto / Descripción', 'Cant.', 'U.M.', 'Precio Unit.', 'Desc.', 'Subtotal']],
    body: tableData,
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    styles: { fontSize: 8.5, cellPadding: 3 }
  });

  let finalY = ((doc as any).lastAutoTable?.finalY || 120) + 8;

  // Prevent totals/footer overflow on multi-item invoices
  if (finalY > 215) {
    doc.addPage();
    finalY = 20;
  }

  // Totals Box
  const boxHeight = isFacturaA ? 44 : 38;
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(114, finalY, 82, boxHeight, 2, 2, 'F');

  let currentY = finalY + 8;
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);

  if (isFacturaA) {
    const netoGravado = roundCurrency(sale.totalAmount / taxDivisor);
    const totalIva = roundCurrency(sale.totalAmount - netoGravado);

    doc.text(`Subtotal Neto Gravado:`, 118, currentY);
    doc.text(`$${netoGravado.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
    currentY += 6;

    doc.text(`IVA (${taxRate.toFixed(2)}%):`, 118, currentY);
    doc.text(`$${totalIva.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
    currentY += 6;

    if (sale.discount > 0) {
      doc.text(`Descuento incluido:`, 118, currentY);
      doc.text(`-$${sale.discount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
      currentY += 6;
    }
    if (sale.surcharge && sale.surcharge > 0) {
      doc.text(`Recargo incluido:`, 118, currentY);
      doc.text(`+$${sale.surcharge.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
      currentY += 6;
    }

    currentY += 3;
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(`TOTAL:`, 118, currentY);
    doc.text(`$${sale.totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
  } else {
    doc.text(`Subtotal:`, 118, currentY);
    doc.text(`$${sale.subtotal.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });

    if (sale.discount > 0) {
      currentY += 6;
      doc.text(`Descuento:`, 118, currentY);
      doc.text(`-$${sale.discount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
    }

    if (sale.surcharge && sale.surcharge > 0) {
      currentY += 6;
      doc.text(`Recargo (${sale.cardBankName || 'Tarjeta'}):`, 118, currentY);
      doc.text(`+$${sale.surcharge.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
    }

    currentY += 8;
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(`TOTAL:`, 118, currentY);
    doc.text(`$${sale.totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`, 192, currentY, { align: 'right' });
  }

  // Footer (Never fabricate fake AFIP CAE/QR when not fiscally authorized)
  const footerY = Math.max(finalY + boxHeight + 12, 252);
  doc.setDrawColor(203, 213, 225);
  doc.line(14, footerY - 5, 196, footerY - 5);

  if (hasRealFiscalAuth) {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(`CAE N°: ${sale.cae}`, 14, footerY + 4);
    doc.text(`Fecha de Vencimiento de CAE: ${sale.caeDueDate || '-'}`, 14, footerY + 11);
  } else {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(180, 83, 9);
    doc.text('DOCUMENTO NO VÁLIDO COMO FACTURA — COMPROBANTE DE CONTROL INTERNO', 105, footerY + 5, {
      align: 'center'
    });
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text('Sin autorización fiscal electrónica ARCA/AFIP. Uso administrativo y control comercial.', 105, footerY + 11, {
      align: 'center'
    });
  }

  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(100, 116, 139);
  doc.text(
    storeInfo.receiptHeaderMessage || '¡Gracias por su compra! Conserve este comprobante.',
    105,
    Math.min(286, footerY + 20),
    { align: 'center' }
  );

  doc.save(`${title.replace(/\s+/g, '_')}_${sale.invoiceNumber}.pdf`);
};

export const generateThermalTicketPDF = (sale: Sale, storeInfo: StoreInfo) => {
  // Compute dynamic height so long receipts are never clipped
  const breakdownLines = sale.paymentsBreakdown?.length || 0;
  const estimatedHeight = Math.max(135, 92 + sale.items.length * 10 + breakdownLines * 5);

  const doc = new jsPDF({
    unit: 'mm',
    format: [80, estimatedHeight]
  });

  let y = 8;

  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text((storeInfo.name || 'COMERCIO').toUpperCase().slice(0, 26), 40, y, { align: 'center' });
  y += 5;

  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`CUIT: ${storeInfo.cuit || '-'}`, 40, y, { align: 'center' });
  y += 4;
  if (storeInfo.address) {
    doc.text(storeInfo.address.slice(0, 34), 40, y, { align: 'center' });
    y += 4;
  }
  if (storeInfo.phone) {
    doc.text(`Tel: ${storeInfo.phone}`, 40, y, { align: 'center' });
    y += 5;
  }

  doc.setDrawColor(0, 0, 0);
  doc.line(5, y, 75, y);
  y += 5;

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text(sale.isFiscalAuthorized ? 'COMPROBANTE FISCAL N°:' : 'TICKET NO FISCAL N°:', 40, y, { align: 'center' });
  y += 4;
  doc.text(sale.invoiceNumber, 40, y, { align: 'center' });
  y += 5;

  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Fecha: ${new Date(sale.date).toLocaleString('es-AR')}`, 5, y);
  y += 4;
  doc.text(`Cliente: ${(sale.customerName || 'Consumidor Final').slice(0, 28)}`, 5, y);
  y += 4;
  doc.text(`Pago: ${formatPaymentMethod(sale.paymentMethod)}`, 5, y);
  y += 4;

  if (sale.paymentsBreakdown && sale.paymentsBreakdown.length > 0) {
    sale.paymentsBreakdown.forEach(p => {
      doc.text(`  • ${formatPaymentMethod(p.method)}: $${p.amount.toLocaleString('es-AR')}`, 5, y);
      y += 3.8;
    });
  }

  y += 1;
  doc.line(5, y, 75, y);
  y += 5;

  sale.items.forEach(item => {
    doc.setFont('helvetica', 'bold');
    doc.text(item.productName.slice(0, 30), 5, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.text(`${item.quantity} ${item.unit || 'un'} x $${item.unitPrice.toLocaleString('es-AR')}`, 5, y);
    doc.text(`$${item.subtotal.toLocaleString('es-AR')}`, 75, y, { align: 'right' });
    y += 4.5;
  });

  doc.line(5, y, 75, y);
  y += 5;

  doc.setFontSize(8);
  if (sale.discount > 0) {
    doc.text(`Subtotal: $${sale.subtotal.toLocaleString('es-AR')}`, 75, y, { align: 'right' });
    y += 4;
    doc.text(`Descuento: -$${sale.discount.toLocaleString('es-AR')}`, 75, y, { align: 'right' });
    y += 4;
  }
  if (sale.surcharge && sale.surcharge > 0) {
    doc.text(`Recargo (${sale.cardBankName || 'Tarjeta'}): +$${sale.surcharge.toLocaleString('es-AR')}`, 75, y, { align: 'right' });
    y += 4;
  }

  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text(`TOTAL: $${sale.totalAmount.toLocaleString('es-AR')}`, 75, y, { align: 'right' });
  y += 7;

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'italic');
  doc.text('Documento no válido como factura', 40, y, { align: 'center' });
  y += 4;
  doc.text((storeInfo.receiptHeaderMessage || '¡Gracias por su compra!').slice(0, 42), 40, y, { align: 'center' });

  doc.save(`Ticket_Termico_${sale.invoiceNumber}.pdf`);
};

export const generateCustomerAccountStatementPDF = (
  customer: Customer,
  transactions: CustomerTransaction[],
  storeInfo: StoreInfo
) => {
  const doc = new jsPDF();

  doc.setFillColor(30, 58, 138);
  doc.rect(0, 0, 210, 35, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text((storeInfo.name || 'COMERCIO').toUpperCase(), 14, 18);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('ESTADO DE CUENTA CORRIENTE', 14, 26);

  doc.setFontSize(10);
  doc.text(`Fecha Emisión: ${new Date().toLocaleDateString('es-AR')}`, 140, 18);
  doc.text(`Tel: ${storeInfo.phone || '-'}`, 140, 26);

  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 42, 182, 32, 2, 2, 'F');

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.text(`Cliente: ${customer.name}`, 20, 52);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`DNI / CUIT: ${customer.dniCuit || 'Sin registrar'}`, 20, 59);
  doc.text(`Tel: ${customer.phone || '-'} | Email: ${customer.email || '-'}`, 20, 66);

  doc.setFont('helvetica', 'bold');
  doc.text(`Límite Crédito: $${customer.creditLimit.toLocaleString('es-AR')}`, 130, 52);
  doc.setTextColor(
    customer.currentBalance > 0 ? 185 : 22,
    customer.currentBalance > 0 ? 28 : 101,
    customer.currentBalance > 0 ? 28 : 52
  );
  doc.setFontSize(12);
  doc.text(`SALDO ACTUAL: $${customer.currentBalance.toLocaleString('es-AR')}`, 130, 62);

  const tableData = transactions.map(t => {
    const typeLabel =
      t.type === 'sale'
        ? 'Venta / Cargo'
        : t.type === 'payment'
        ? 'Pago / Entrega'
        : t.type === 'withdrawal_billing'
        ? 'Fact. Remito'
        : t.type === 'cancellation'
        ? 'Anulación'
        : 'Ajuste';

    let formattedAmount: string;
    if (t.type === 'payment' || t.type === 'cancellation') {
      formattedAmount = `-$${Math.abs(t.amount).toLocaleString('es-AR')}`;
    } else if (t.type === 'adjustment') {
      formattedAmount = `${t.amount >= 0 ? '+' : '-'}$${Math.abs(t.amount).toLocaleString('es-AR')}`;
    } else {
      formattedAmount = `+$${Math.abs(t.amount).toLocaleString('es-AR')}`;
    }

    return [
      new Date(t.date).toLocaleDateString('es-AR'),
      t.description,
      typeLabel,
      formattedAmount,
      `$${t.balanceAfter.toLocaleString('es-AR')}`
    ];
  });

  autoTable(doc, {
    startY: 80,
    head: [['Fecha', 'Concepto / Comprobante', 'Tipo', 'Monto', 'Saldo Restante']],
    body: tableData,
    headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [241, 245, 249] },
    styles: { fontSize: 9, cellPadding: 3 }
  });

  doc.save(`CuentaCorriente_${customer.name.replace(/\s+/g, '_')}_${getLocalDateKey()}.pdf`);
};

export const generateWithdrawalReceiptPDF = (withdrawal: CustomerWithdrawal, storeInfo: StoreInfo) => {
  const doc = new jsPDF();

  doc.setFillColor(16, 185, 129);
  doc.rect(0, 0, 210, 35, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text((storeInfo.name || 'COMERCIO').toUpperCase(), 14, 18);
  doc.setFontSize(11);
  doc.text('REMITO DE RETIRO DE MERCADERÍA', 14, 27);

  doc.setFontSize(12);
  doc.text(`N°: ${withdrawal.withdrawalNumber}`, 140, 18);
  doc.setFontSize(9);
  doc.text(`Fecha: ${new Date(withdrawal.date).toLocaleString('es-AR')}`, 140, 27);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text(`Cliente: ${withdrawal.customerName}`, 14, 46);

  const statusText =
    withdrawal.status === 'pending'
      ? 'PENDIENTE DE FACTURAR'
      : withdrawal.status === 'billed'
      ? 'FACTURADO'
      : 'DEVUELTO';

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`Estado: ${statusText}`, 14, 53);
  if (withdrawal.notes) {
    doc.text(`Notas: ${withdrawal.notes}`, 14, 59);
  }

  const tableData = withdrawal.items.map(item => [
    item.productCode || '-',
    item.productName,
    `${item.quantity} ${item.unit || 'un'}`,
    `$${item.unitPrice.toLocaleString('es-AR')}`,
    `$${item.totalPrice.toLocaleString('es-AR')}`
  ]);

  autoTable(doc, {
    startY: withdrawal.notes ? 65 : 60,
    head: [['Código', 'Producto Retirado', 'Cantidad', 'Valor Unit. (Estimado)', 'Total']],
    body: tableData,
    headStyles: { fillColor: [16, 185, 129], textColor: [255, 255, 255], fontStyle: 'bold' },
    styles: { fontSize: 9.5, cellPadding: 3.5 }
  });

  let finalY = ((doc as any).lastAutoTable?.finalY || 120) + 15;
  if (finalY > 230) {
    doc.addPage();
    finalY = 25;
  }

  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text(`Total Retirado: $${withdrawal.totalAmount.toLocaleString('es-AR')}`, 140, finalY);

  doc.setDrawColor(148, 163, 184);
  doc.line(20, finalY + 35, 80, finalY + 35);
  doc.line(130, finalY + 35, 190, finalY + 35);

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text('Firma y Aclaración Cliente', 50, finalY + 41, { align: 'center' });
  doc.text('Entregado por / Firma Comercio', 160, finalY + 41, { align: 'center' });

  doc.save(`RemitoRetiro_${withdrawal.withdrawalNumber}.pdf`);
};

export const generateMonthlyReportPDF = (
  monthLabel: string,
  year: number,
  sales: Sale[],
  _products: Product[],
  storeInfo: StoreInfo
) => {
  const doc = new jsPDF();

  doc.setFillColor(79, 70, 229);
  doc.rect(0, 0, 210, 35, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text((storeInfo.name || 'COMERCIO').toUpperCase(), 14, 18);
  doc.setFontSize(11);
  doc.text(`REPORTES MENSUALES Y RENDIMIENTO - ${monthLabel.toUpperCase()} ${year}`, 14, 27);

  const completedSales = sales.filter(s => s.status === 'completed' && !s.id.startsWith('sale-pay-'));
  const totalRevenue = roundCurrency(completedSales.reduce((sum, s) => sum + s.totalAmount, 0));

  let totalCost = 0;
  const productSalesMap = new Map<string, { name: string; qty: number; revenue: number }>();

  completedSales.forEach(s => {
    s.items.forEach(item => {
      totalCost += (item.costPrice || 0) * item.quantity;
      const current = productSalesMap.get(item.productId) || { name: item.productName, qty: 0, revenue: 0 };
      current.qty += item.quantity;
      current.revenue += item.subtotal;
      productSalesMap.set(item.productId, current);
    });
  });

  totalCost = roundCurrency(totalCost);
  const grossProfit = roundCurrency(totalRevenue - totalCost);

  doc.setFillColor(243, 244, 246);
  doc.roundedRect(14, 45, 55, 25, 2, 2, 'F');
  doc.roundedRect(77, 45, 55, 25, 2, 2, 'F');
  doc.roundedRect(140, 45, 56, 25, 2, 2, 'F');

  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text('Ventas Totales', 18, 52);
  doc.text('Costo Mercadería', 81, 52);
  doc.text('Ganancia Bruta Est.', 144, 52);

  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`$${totalRevenue.toLocaleString('es-AR')}`, 18, 62);
  doc.text(`$${totalCost.toLocaleString('es-AR')}`, 81, 62);
  doc.setTextColor(16, 185, 129);
  doc.text(`$${grossProfit.toLocaleString('es-AR')}`, 144, 62);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text('RENDIMIENTO POR PRODUCTO (TOP VENTAS)', 14, 80);

  const sortedProducts = Array.from(productSalesMap.values()).sort((a, b) => b.revenue - a.revenue);
  const tableData = sortedProducts.map(p => [
    p.name,
    p.qty,
    `$${roundCurrency(p.revenue).toLocaleString('es-AR')}`,
    totalRevenue > 0 ? `${((p.revenue / totalRevenue) * 100).toFixed(1)}%` : '0%'
  ]);

  autoTable(doc, {
    startY: 85,
    head: [['Producto', 'Cant. Vendida', 'Ingresos Generados', '% del Total']],
    body: tableData,
    headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontStyle: 'bold' }
  });

  doc.save(`Reporte_Mensual_${monthLabel}_${year}.pdf`);
};
