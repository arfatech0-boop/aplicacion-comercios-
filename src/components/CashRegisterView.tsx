import React, { useState } from 'react';
import { Lock, Unlock, Plus, History } from 'lucide-react';
import { AppState } from '../types';
import { DataService } from '../services/dataService';

interface CashRegisterViewProps {
  appState: AppState;
}

export const CashRegisterView: React.FC<CashRegisterViewProps> = ({ appState }) => {
  const openRegister = appState.cashRegisters.find(c => c.status === 'open');
  const currentRegister = openRegister || appState.cashRegisters[0];
  const closedRegisters = appState.cashRegisters.filter(c => c.status === 'closed');

  const [isMovementModalOpen, setIsMovementModalOpen] = useState(false);
  const [movType, setMovType] = useState<'in' | 'out'>('out');
  const [movAmount, setMovAmount] = useState<number | ''>('');
  const [movDescription, setMovDescription] = useState('');

  const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
  const [actualCashCounted, setActualCashCounted] = useState<number | ''>('');
  const [closeNotes, setCloseNotes] = useState('');

  const [isOpenModalOpen, setIsOpenModalOpen] = useState(false);
  const [initialCashAmount, setInitialCashAmount] = useState<number | ''>(0);
  const [openNotes, setOpenNotes] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const initAmt = Number(initialCashAmount);
    if (!Number.isFinite(initAmt) || initAmt < 0) {
      alert('Ingrese un fondo inicial válido mayor o igual a 0.');
      return;
    }

    setIsSubmitting(true);
    try {
      await DataService.openCashRegister(initAmt, openNotes);
      setIsOpenModalOpen(false);
      setInitialCashAmount(0);
      setOpenNotes('');
    } catch (err: any) {
      alert(err?.message || 'Error al abrir la caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || !openRegister || !movAmount || Number(movAmount) <= 0) return;

    setIsSubmitting(true);
    try {
      await DataService.addCashMovement({
        type: movType,
        amount: Number(movAmount),
        description: movDescription.trim() || (movType === 'in' ? 'Ingreso manual' : 'Egreso/Gasto manual'),
        category: movType === 'in' ? 'other' : 'expense'
      });
      setIsMovementModalOpen(false);
      setMovAmount('');
      setMovDescription('');
    } catch (err: any) {
      alert(err?.message || 'Error al registrar el movimiento de caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCloseRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || !openRegister || actualCashCounted === '' || Number(actualCashCounted) < 0) return;

    setIsSubmitting(true);
    try {
      await DataService.closeCashRegister(Number(actualCashCounted), closeNotes);
      setIsCloseModalOpen(false);
      setCloseNotes('');
      alert('¡Caja cerrada y persistida correctamente en el servidor!');
    } catch (err: any) {
      alert(err?.message || 'Error al cerrar la caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Control de Caja Diaria & Arqueo</h1>
          <p className="text-xs text-slate-500">Supervise apertura, ingresos de efectivo, gastos diarios y diferencias de cierre.</p>
        </div>

        {openRegister ? (
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setIsMovementModalOpen(true)}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs flex items-center space-x-1.5 shadow"
            >
              <Plus className="w-4 h-4" />
              <span>Movimiento de Caja</span>
            </button>
            <button
              onClick={() => {
                setActualCashCounted(openRegister.expectedTotal);
                setIsCloseModalOpen(true);
              }}
              className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs flex items-center space-x-1.5 shadow"
            >
              <Lock className="w-4 h-4" />
              <span>Cerrar Caja Hoy</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center space-x-2">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-200 text-slate-700">
              Caja Cerrada
            </span>
            <button
              onClick={() => setIsOpenModalOpen(true)}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center space-x-1.5 shadow"
            >
              <Unlock className="w-4 h-4" />
              <span>Abrir Nueva Caja</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Cash Drawer Metrics */}
      {currentRegister && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-xs font-semibold text-slate-500 uppercase">Fondo Inicial</span>
            <div className="text-2xl font-bold text-slate-900 mt-2">
              ${currentRegister.initialAmount.toLocaleString('es-AR')}
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-xs font-semibold text-emerald-600 uppercase">Ventas Efectivo</span>
            <div className="text-2xl font-bold text-emerald-600 mt-2">
              +${currentRegister.cashSales.toLocaleString('es-AR')}
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-xs font-semibold text-blue-600 uppercase">Cobros Cta. Cte.</span>
            <div className="text-2xl font-bold text-blue-600 mt-2">
              +${currentRegister.accountPayments.toLocaleString('es-AR')}
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-xs font-semibold text-red-600 uppercase">Gastos / Retiros</span>
            <div className="text-2xl font-bold text-red-600 mt-2">
              -${currentRegister.cashExpenses.toLocaleString('es-AR')}
            </div>
          </div>

          <div className="bg-slate-900 text-white p-5 rounded-xl shadow-md">
            <span className="text-xs font-semibold text-indigo-300 uppercase">Total Esperado</span>
            <div className="text-2xl font-extrabold text-white mt-2">
              ${currentRegister.expectedTotal.toLocaleString('es-AR')}
            </div>
          </div>
        </div>
      )}

      {/* Cash Movements Table */}
      {currentRegister && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 font-bold text-slate-900 text-sm flex items-center justify-between">
            <span>Movimientos del Turno ({currentRegister.status === 'open' ? 'Caja Abierta' : 'Última Caja Cerrada'})</span>
            <span className="text-xs text-slate-500 font-normal">
              Apertura: {new Date(currentRegister.openDate).toLocaleString('es-AR')}
            </span>
          </div>

          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase font-semibold">
              <tr>
                <th className="px-6 py-3">Hora</th>
                <th className="px-6 py-3">Descripción</th>
                <th className="px-6 py-3">Categoría</th>
                <th className="px-6 py-3 text-right">Monto</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {currentRegister.movements.length === 0 ? (
                <tr>
                  <td colSpan={4} className="text-center py-6 text-slate-400">
                    No hay movimientos registrados en este turno.
                  </td>
                </tr>
              ) : (
                currentRegister.movements.map(mov => (
                  <tr key={mov.id} className="hover:bg-slate-50">
                    <td className="px-6 py-3 text-slate-500">
                      {new Date(mov.date).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="px-6 py-3 font-medium text-slate-800">{mov.description}</td>
                    <td className="px-6 py-3 capitalize text-slate-600">{mov.category}</td>
                    <td className={`px-6 py-3 text-right font-bold ${mov.type === 'in' ? 'text-emerald-600' : 'text-red-600'}`}>
                      {mov.type === 'in'
                        ? `+$${mov.amount.toLocaleString('es-AR')}`
                        : `-$${mov.amount.toLocaleString('es-AR')}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Historical Closed Registers */}
      {closedRegisters.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 font-bold text-slate-900 text-sm flex items-center space-x-2">
            <History className="w-4 h-4 text-indigo-600" />
            <span>Historial de Cierres de Caja ({closedRegisters.length})</span>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase font-semibold">
              <tr>
                <th className="px-6 py-3">Cierre</th>
                <th className="px-6 py-3 text-right">Esperado</th>
                <th className="px-6 py-3 text-right">Contado</th>
                <th className="px-6 py-3 text-right">Diferencia</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {closedRegisters.slice(0, 10).map(cr => (
                <tr key={cr.id} className="hover:bg-slate-50">
                  <td className="px-6 py-3 text-slate-600">
                    {cr.closeDate ? new Date(cr.closeDate).toLocaleString('es-AR') : '-'}
                  </td>
                  <td className="px-6 py-3 text-right font-semibold">${cr.expectedTotal.toLocaleString('es-AR')}</td>
                  <td className="px-6 py-3 text-right font-semibold">
                    ${(cr.actualTotal ?? 0).toLocaleString('es-AR')}
                  </td>
                  <td
                    className={`px-6 py-3 text-right font-bold ${
                      (cr.difference ?? 0) === 0 ? 'text-emerald-600' : 'text-amber-600'
                    }`}
                  >
                    ${(cr.difference ?? 0).toLocaleString('es-AR')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Open Register Modal */}
      {isOpenModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4 text-xs">
            <h3 className="font-bold text-slate-900 text-base">Abrir Nueva Caja</h3>
            <form onSubmit={handleOpenRegister} className="space-y-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Fondo Inicial ($) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={initialCashAmount}
                  onChange={e => setInitialCashAmount(e.target.value !== '' ? Number(e.target.value) : '')}
                  className="w-full px-3 py-2 border rounded bg-slate-50 font-bold"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Observaciones</label>
                <input
                  type="text"
                  value={openNotes}
                  onChange={e => setOpenNotes(e.target.value)}
                  placeholder="Ej. Turno mañana"
                  className="w-full px-3 py-2 border rounded bg-slate-50"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsOpenModalOpen(false)}
                  className="px-4 py-2 rounded bg-slate-100 text-slate-700 font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold"
                >
                  {isSubmitting ? 'Abriendo...' : 'Abrir Caja'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Movement Modal */}
      {isMovementModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4 text-xs">
            <h3 className="font-bold text-slate-900 text-base">Registrar Movimiento de Caja</h3>
            <form onSubmit={handleAddMovement} className="space-y-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Tipo Movimiento</label>
                <select
                  value={movType}
                  onChange={e => setMovType(e.target.value as 'in' | 'out')}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50"
                >
                  <option value="out">Egreso / Gasto de caja (-)</option>
                  <option value="in">Ingreso de dinero (+)</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Monto ($) *</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={movAmount}
                  onChange={e => setMovAmount(e.target.value !== '' ? Number(e.target.value) : '')}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50 font-bold"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Motivo / Descripción *</label>
                <input
                  type="text"
                  required
                  value={movDescription}
                  onChange={e => setMovDescription(e.target.value)}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50"
                  placeholder="Ej. Flete o Pago insumos de limpieza"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsMovementModalOpen(false)}
                  className="px-4 py-2 rounded bg-slate-100 text-slate-700 font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold"
                >
                  {isSubmitting ? 'Guardando...' : 'Confirmar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Close Register Modal */}
      {isCloseModalOpen && openRegister && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4 text-xs">
            <h3 className="font-bold text-slate-900 text-base">Arqueo y Cierre de Caja</h3>
            <p className="text-slate-600">
              Total esperado según sistema:{' '}
              <span className="font-bold text-slate-900">${openRegister.expectedTotal.toLocaleString('es-AR')}</span>
            </p>

            <form onSubmit={handleCloseRegister} className="space-y-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Monto Real Contado en Billete ($) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={actualCashCounted}
                  onChange={e => setActualCashCounted(e.target.value !== '' ? Number(e.target.value) : '')}
                  className="w-full px-3 py-2 border rounded bg-slate-50 font-bold text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Notas de Cierre</label>
                <input
                  type="text"
                  value={closeNotes}
                  onChange={e => setCloseNotes(e.target.value)}
                  className="w-full px-3 py-1.5 border rounded bg-slate-50"
                  placeholder="Opcional"
                />
              </div>

              {typeof actualCashCounted === 'number' && (
                <div
                  className={`p-3 rounded-lg text-xs font-bold border ${
                    actualCashCounted - openRegister.expectedTotal === 0
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  Diferencia de Caja: ${(actualCashCounted - openRegister.expectedTotal).toLocaleString('es-AR')}
                </div>
              )}

              <div className="flex justify-end space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsCloseModalOpen(false)}
                  className="px-4 py-2 rounded bg-slate-100 text-slate-700 font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold"
                >
                  {isSubmitting ? 'Cerrando...' : 'Cerrar Caja'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
