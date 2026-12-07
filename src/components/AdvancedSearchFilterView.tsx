import React, { useEffect, useState } from 'react';
import {
  Search,
  Filter,
  FileSpreadsheet,
  FileText,
  ShoppingCart,
  Users,
  PackageMinus,
  Ban
} from 'lucide-react';
import { AppState, SystemUser } from '../types';
import { DataService } from '../services/dataService';
import {
  exportSalesExcel,
  exportCustomerTransactionsExcel,
  exportWithdrawalsExcel
} from '../utils/excelExporter';
import { generateSaleInvoicePDF, generateThermalTicketPDF, generateWithdrawalReceiptPDF } from '../utils/pdfGenerator';
import { formatPaymentMethod, getLocalDateKey } from '../utils/formatters';

interface AdvancedSearchFilterViewProps {
  appState: AppState;
  currentUser?: SystemUser | null;
  initialQuery?: string;
}

export const AdvancedSearchFilterView: React.FC<AdvancedSearchFilterViewProps> = ({
  appState,
  currentUser,
  initialQuery = ''
}) => {
  const [moduleFilter, setModuleFilter] = useState<'sales' | 'customer_tx' | 'withdrawals'>('sales');
  const [textSearch, setTextSearch] = useState(initialQuery);
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [dateRange, setDateRange] = useState<'ALL' | 'today' | 'week' | 'month' | 'custom'>('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('ALL');
  const [cancellingSaleId, setCancellingSaleId] = useState<string | null>(null);

  useEffect(() => {
    if (initialQuery) {
      setTextSearch(initialQuery);
    }
  }, [initialQuery]);

  const categories = Array.from(new Set(appState.products.map(p => p.category)));
  const customerNameMap = new Map<string, string>(appState.customers.map(c => [c.id, c.name]));

  const matchesDateRange = (isoDate: string): boolean => {
    if (dateRange === 'ALL') return true;
    const itemDate = new Date(isoDate);
    const now = new Date();
    if (dateRange === 'today') {
      return getLocalDateKey(isoDate) === getLocalDateKey(now);
    }
    if (dateRange === 'week') {
      const weekAgo = new Date(now.getTime() - 7 * 86400000);
      return itemDate >= weekAgo;
    }
    if (dateRange === 'month') {
      return itemDate.getMonth() === now.getMonth() && itemDate.getFullYear() === now.getFullYear();
    }
    if (dateRange === 'custom') {
      if (startDate && getLocalDateKey(isoDate) < startDate) return false;
      if (endDate && getLocalDateKey(isoDate) > endDate) return false;
    }
    return true;
  };

  const q = textSearch.trim().toLowerCase();

  const filteredSales = appState.sales.filter(sale => {
    const matchesText =
      !q ||
      sale.invoiceNumber.toLowerCase().includes(q) ||
      (sale.customerName && sale.customerName.toLowerCase().includes(q)) ||
      sale.items.some(i => i.productName.toLowerCase().includes(q) || i.code.toLowerCase().includes(q));
    if (!matchesText) return false;

    if (selectedCategory !== 'ALL') {
      const containsCat = sale.items.some(item => {
        const prod = appState.products.find(p => p.id === item.productId);
        return prod && prod.category === selectedCategory;
      });
      if (!containsCat) return false;
    }

    if (paymentMethodFilter !== 'ALL' && sale.paymentMethod !== paymentMethodFilter) return false;

    return matchesDateRange(sale.date);
  });

  const filteredTransactions = appState.customerTransactions.filter(tx => {
    const custName = (customerNameMap.get(tx.customerId) || '').toLowerCase();
    const matchesText =
      !q ||
      custName.includes(q) ||
      tx.description.toLowerCase().includes(q) ||
      (tx.receiptNumber && tx.receiptNumber.toLowerCase().includes(q));
    if (!matchesText) return false;
    return matchesDateRange(tx.date);
  });

  const filteredWithdrawals = appState.withdrawals.filter(w => {
    const matchesText =
      !q ||
      w.withdrawalNumber.toLowerCase().includes(q) ||
      w.customerName.toLowerCase().includes(q) ||
      w.items.some(i => i.productName.toLowerCase().includes(q));
    if (!matchesText) return false;
    return matchesDateRange(w.date);
  });

  const handleExportCurrentModule = async () => {
    try {
      if (moduleFilter === 'sales') {
        await exportSalesExcel(filteredSales);
      } else if (moduleFilter === 'customer_tx') {
        await exportCustomerTransactionsExcel(filteredTransactions, appState.customers);
      } else {
        await exportWithdrawalsExcel(filteredWithdrawals);
      }
    } catch (err: any) {
      alert(err?.message || 'Error al exportar Excel.');
    }
  };

  const handleCancelSale = async (saleId: string, invoiceNumber: string) => {
    if (cancellingSaleId) return;
    const reason = window.prompt(
      `¿Confirma ANULAR el comprobante ${invoiceNumber}?\nSe repondrá el stock y se revertirá el saldo en caja/cuenta corriente.\n\nIngrese el motivo de la anulación:`
    );
    if (reason === null) return;

    setCancellingSaleId(saleId);
    try {
      await DataService.cancelSale(saleId, reason.trim() || 'Anulación administrativa');
      alert(`Comprobante ${invoiceNumber} anulado correctamente.`);
    } catch (err: any) {
      alert(err?.message || 'No se pudo anular el comprobante.');
    } finally {
      setCancellingSaleId(null);
    }
  };

  const canCancelSales = currentUser?.role === 'admin' || currentUser?.role === 'manager';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Buscador Avanzado & Consulta con Filtros</h1>
          <p className="text-xs text-slate-500">
            Consulte comprobantes de venta, movimientos de cuenta corriente y retiros por rango de fecha o categoría.
          </p>
        </div>

        <button
          onClick={handleExportCurrentModule}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow transition-colors"
        >
          <FileSpreadsheet className="w-4 h-4" />
          <span>Exportar Resultados Excel</span>
        </button>
      </div>

      {/* Module Selector Tabs */}
      <div className="flex flex-wrap gap-2 text-xs font-bold">
        <button
          type="button"
          onClick={() => setModuleFilter('sales')}
          className={`px-4 py-2 rounded-xl flex items-center space-x-2 border transition-colors ${
            moduleFilter === 'sales'
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ShoppingCart className="w-4 h-4" />
          <span>Ventas ({filteredSales.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setModuleFilter('customer_tx')}
          className={`px-4 py-2 rounded-xl flex items-center space-x-2 border transition-colors ${
            moduleFilter === 'customer_tx'
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Movimientos Cta. Cte. ({filteredTransactions.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setModuleFilter('withdrawals')}
          className={`px-4 py-2 rounded-xl flex items-center space-x-2 border transition-colors ${
            moduleFilter === 'withdrawals'
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <PackageMinus className="w-4 h-4" />
          <span>Remitos / Retiros ({filteredWithdrawals.length})</span>
        </button>
      </div>

      {/* Multi-Filter Card */}
      <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200 space-y-4">
        <div className="flex items-center space-x-2 text-indigo-700 font-bold text-xs uppercase tracking-wider">
          <Filter className="w-4 h-4" />
          <span>Filtros de Búsqueda Combinables</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Texto libre</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="N°, cliente, producto..."
                value={textSearch}
                onChange={e => setTextSearch(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 border rounded bg-slate-50"
              />
            </div>
          </div>

          {moduleFilter === 'sales' && (
            <>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Categoría</label>
                <select
                  value={selectedCategory}
                  onChange={e => setSelectedCategory(e.target.value)}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50 font-medium"
                >
                  <option value="ALL">Todas las Categorías</option>
                  {categories.map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Forma de Pago</label>
                <select
                  value={paymentMethodFilter}
                  onChange={e => setPaymentMethodFilter(e.target.value)}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50 font-medium"
                >
                  <option value="ALL">Todos los Medios</option>
                  <option value="cash">Efectivo</option>
                  <option value="card">Tarjeta</option>
                  <option value="transfer">Transferencia</option>
                  <option value="current_account">Cuenta Corriente</option>
                  <option value="mixed">Cobro Mixto</option>
                  <option value="cheque">Cheque</option>
                </select>
              </div>
            </>
          )}

          <div>
            <label className="font-semibold text-slate-700 block mb-1">Rango de Fecha</label>
            <select
              value={dateRange}
              onChange={e => setDateRange(e.target.value as any)}
              className="w-full px-3 py-1.5 border rounded bg-slate-50 font-medium"
            >
              <option value="ALL">Histórico Completo</option>
              <option value="today">Hoy (Hora Local)</option>
              <option value="week">Últimos 7 Días</option>
              <option value="month">Este Mes</option>
              <option value="custom">Rango Personalizado</option>
            </select>
          </div>
        </div>

        {dateRange === 'custom' && (
          <div className="grid grid-cols-2 gap-3 pt-2 border-t text-xs max-w-md">
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Desde Fecha</label>
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="w-full px-3 py-1.5 border rounded bg-slate-50"
              />
            </div>
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Hasta Fecha</label>
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="w-full px-3 py-1.5 border rounded bg-slate-50"
              />
            </div>
          </div>
        )}
      </div>

      {/* Results Table */}
      {moduleFilter === 'sales' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 font-bold text-slate-800 text-xs flex justify-between items-center">
            <span>Resultados de Ventas ({filteredSales.length} comprobantes)</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-500 uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Comprobante</th>
                  <th className="px-4 py-3">Fecha y Hora</th>
                  <th className="px-4 py-3">Cliente</th>
                  <th className="px-4 py-3">Forma de Pago</th>
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3 text-right">Monto Total</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSales.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-8 text-slate-400">
                      No se encontraron ventas que coincidan con los filtros aplicados.
                    </td>
                  </tr>
                ) : (
                  filteredSales.map(sale => (
                    <tr key={sale.id} className={`hover:bg-slate-50 ${sale.status === 'cancelled' ? 'opacity-60 bg-red-50/30' : ''}`}>
                      <td className="px-4 py-3 font-bold font-mono text-slate-900">{sale.invoiceNumber}</td>
                      <td className="px-4 py-3 text-slate-500">{new Date(sale.date).toLocaleString('es-AR')}</td>
                      <td className="px-4 py-3 font-medium text-slate-800">{sale.customerName || 'Consumidor Final'}</td>
                      <td className="px-4 py-3 text-slate-600">{formatPaymentMethod(sale.paymentMethod)}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            sale.status === 'cancelled'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {sale.status === 'cancelled' ? 'Anulada' : 'Completada'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-extrabold text-slate-900">
                        ${sale.totalAmount.toLocaleString('es-AR')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end space-x-1">
                          <button
                            onClick={() => generateSaleInvoicePDF(sale, appState.storeInfo)}
                            className="p-1.5 rounded text-indigo-600 hover:bg-indigo-50 transition-colors"
                            title="Descargar Comprobante PDF A4"
                          >
                            <FileText className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => generateThermalTicketPDF(sale, appState.storeInfo)}
                            className="p-1.5 rounded text-slate-700 hover:bg-slate-100 transition-colors"
                            title="Imprimir Ticket Térmico (80mm)"
                          >
                            <ShoppingCart className="w-4 h-4 text-emerald-600" />
                          </button>
                          {canCancelSales && sale.status === 'completed' && (
                            <button
                              disabled={cancellingSaleId === sale.id}
                              onClick={() => handleCancelSale(sale.id, sale.invoiceNumber)}
                              className="p-1.5 rounded text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors"
                              title="Anular Comprobante / Nota de Crédito"
                            >
                              <Ban className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {moduleFilter === 'customer_tx' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 font-bold text-slate-800 text-xs">
            Movimientos de Cuenta Corriente ({filteredTransactions.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-500 uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Fecha</th>
                  <th className="px-4 py-3">Cliente</th>
                  <th className="px-4 py-3">Concepto</th>
                  <th className="px-4 py-3 text-right">Monto</th>
                  <th className="px-4 py-3 text-right">Saldo Posterior</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-slate-400">
                      No se encontraron movimientos de cuenta corriente.
                    </td>
                  </tr>
                ) : (
                  filteredTransactions.map(tx => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-500">{new Date(tx.date).toLocaleString('es-AR')}</td>
                      <td className="px-4 py-3 font-semibold text-slate-800">
                        {customerNameMap.get(tx.customerId) || tx.customerId}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{tx.description}</td>
                      <td
                        className={`px-4 py-3 text-right font-bold ${
                          tx.type === 'payment' || tx.type === 'cancellation' || tx.amount < 0
                            ? 'text-emerald-600'
                            : 'text-red-600'
                        }`}
                      >
                        {tx.type === 'payment' || tx.type === 'cancellation' || tx.amount < 0 ? '-' : '+'}$
                        {Math.abs(tx.amount).toLocaleString('es-AR')}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">
                        ${tx.balanceAfter.toLocaleString('es-AR')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {moduleFilter === 'withdrawals' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 font-bold text-slate-800 text-xs">
            Remitos / Mercadería Retirada ({filteredWithdrawals.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-500 uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">N° Remito</th>
                  <th className="px-4 py-3">Fecha</th>
                  <th className="px-4 py-3">Cliente</th>
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredWithdrawals.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-8 text-slate-400">
                      No se encontraron remitos.
                    </td>
                  </tr>
                ) : (
                  filteredWithdrawals.map(w => (
                    <tr key={w.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-bold font-mono text-slate-900">{w.withdrawalNumber}</td>
                      <td className="px-4 py-3 text-slate-500">{new Date(w.date).toLocaleString('es-AR')}</td>
                      <td className="px-4 py-3 font-medium text-slate-800">{w.customerName}</td>
                      <td className="px-4 py-3 uppercase text-[10px] font-bold">
                        {w.status === 'pending' ? 'Pendiente' : w.status === 'billed' ? 'Facturado' : 'Devuelto'}
                      </td>
                      <td className="px-4 py-3 text-right font-extrabold text-slate-900">
                        ${w.totalAmount.toLocaleString('es-AR')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => generateWithdrawalReceiptPDF(w, appState.storeInfo)}
                          className="p-1.5 rounded text-indigo-600 hover:bg-indigo-50"
                          title="Descargar Remito PDF"
                        >
                          <FileText className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
