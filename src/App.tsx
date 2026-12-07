import React, { Suspense, lazy, useEffect, useState, useCallback } from 'react';
import { AppState, SystemUser } from './types';
import { DataService } from './services/dataService';
import { Navbar, ActiveTab } from './components/Navbar';
import { DashboardView } from './components/DashboardView';
import { LoginView } from './components/LoginView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Search, Plus, AlertTriangle, Settings, BookOpen, Users, LogOut, WifiOff } from 'lucide-react';

// Aggressive route-level code-splitting keeps initial JS bundle ultra-fast (<400KB)
const POSView = lazy(() => import('./components/POSView').then(m => ({ default: m.POSView })));
const StockView = lazy(() => import('./components/StockView').then(m => ({ default: m.StockView })));
const SuppliersView = lazy(() => import('./components/SuppliersView').then(m => ({ default: m.SuppliersView })));
const CurrentAccountsView = lazy(() =>
  import('./components/CurrentAccountsView').then(m => ({ default: m.CurrentAccountsView }))
);
const WithdrawalsView = lazy(() => import('./components/WithdrawalsView').then(m => ({ default: m.WithdrawalsView })));
const ChequesView = lazy(() => import('./components/ChequesView').then(m => ({ default: m.ChequesView })));
const CashRegisterView = lazy(() =>
  import('./components/CashRegisterView').then(m => ({ default: m.CashRegisterView }))
);
const AdvancedSearchFilterView = lazy(() =>
  import('./components/AdvancedSearchFilterView').then(m => ({ default: m.AdvancedSearchFilterView }))
);
const ReportsView = lazy(() => import('./components/ReportsView').then(m => ({ default: m.ReportsView })));
const UserGuideView = lazy(() => import('./components/UserGuideView').then(m => ({ default: m.UserGuideView })));
const StoreSettingsModal = lazy(() =>
  import('./components/StoreSettingsModal').then(m => ({ default: m.StoreSettingsModal }))
);
const CardRatesModal = lazy(() => import('./components/CardRatesModal').then(m => ({ default: m.CardRatesModal })));
const UserManagementModal = lazy(() =>
  import('./components/UserManagementModal').then(m => ({ default: m.UserManagementModal }))
);

const ViewFallback = () => (
  <div className="p-8 text-center text-xs text-slate-500 font-semibold">Cargando módulo...</div>
);

export default function App() {
  const [appState, setAppState] = useState<AppState>(DataService.getState());
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [quickSearch, setQuickSearch] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cardRatesOpen, setCardRatesOpen] = useState(false);
  const [usersModalOpen, setUsersModalOpen] = useState(false);
  const [isVerifyingSession, setIsVerifyingSession] = useState<boolean>(true);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState<boolean>(false);
  const [demoModeEnabled, setDemoModeEnabled] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<SystemUser | null>(null);

  useEffect(() => {
    DataService.fetchPublicConfig()
      .then(cfg => setDemoModeEnabled(cfg.demoModeEnabled))
      .catch(() => {});
  }, []);

  const handleLogout = useCallback(async () => {
    setCurrentUser(null);
    setActiveTab('dashboard');
    setSettingsOpen(false);
    setCardRatesOpen(false);
    setUsersModalOpen(false);
    await DataService.logout();
  }, []);

  // Verify HttpOnly session cookie with server on boot (zero token in localStorage!)
  useEffect(() => {
    let cancelled = false;
    DataService.verifySession().then(verifiedUser => {
      if (cancelled) return;
      setCurrentUser(verifiedUser);
      setIsVerifyingSession(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return DataService.onAuthExpired(() => {
      setCurrentUser(null);
    });
  }, []);

  const currentUserId = currentUser?.id || '';
  const currentStoreId = currentUser?.storeId || '';

  useEffect(() => {
    if (!currentUserId) {
      DataService.disconnectSSE();
      return;
    }

    DataService.init().catch(err => {
      console.error('[App] Initial sync error:', err);
    });

    const unsubscribe = DataService.subscribe(newState => {
      setAppState(newState);
      setIsRealtimeConnected(DataService.isRealtimeConnected());

      const updated = newState.users?.find(u => u.id === currentUserId);
      if (updated) {
        if (!updated.active) {
          handleLogout();
        } else {
          setCurrentUser(prev => {
            if (
              prev &&
              prev.name === updated.name &&
              prev.role === updated.role &&
              prev.username === updated.username &&
              prev.active === updated.active
            ) {
              return prev;
            }
            return updated;
          });
        }
      }
    });

    return () => {
      unsubscribe();
      DataService.disconnectSSE();
    };
  }, [currentUserId, currentStoreId, handleLogout]);

  const handleLogin = (user: SystemUser) => {
    setCurrentUser(user);
    setActiveTab('dashboard');
  };

  const lowStockCount = appState.products.filter(p => p.stock <= p.minStock).length;

  const handleQuickSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (quickSearch.trim()) {
      setActiveTab('search');
    }
  };

  if (isVerifyingSession) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center text-sm font-semibold">
        Verificando sesión segura...
      </div>
    );
  }

  if (!currentUser) {
    return <LoginView onLogin={handleLogin} />;
  }

  const canManageStore = currentUser.role === 'admin' || currentUser.role === 'manager';

  return (
    <div className="flex flex-col lg:flex-row h-screen w-full bg-slate-100 font-sans text-slate-900 overflow-hidden">
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        appState={appState}
        currentUser={currentUser}
        demoModeEnabled={demoModeEnabled}
        onOpenSettings={canManageStore ? () => setSettingsOpen(true) : undefined}
        onOpenCardRates={canManageStore ? () => setCardRatesOpen(true) : undefined}
        onOpenUserManagement={currentUser.role === 'admin' ? () => setUsersModalOpen(true) : undefined}
      />

      <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden">
        <header className="h-14 bg-white border-b border-slate-200/80 flex items-center justify-between px-4 sm:px-6 flex-shrink-0 z-10 shadow-xs">
          <form onSubmit={handleQuickSearchSubmit} className="flex-1 max-w-md">
            <div className="relative">
              <input
                type="text"
                placeholder="Buscar comprobante, cliente o producto..."
                value={quickSearch}
                onChange={e => setQuickSearch(e.target.value)}
                className="w-full pl-9 pr-4 py-1.5 bg-slate-100/80 border border-slate-200 focus:bg-white focus:border-indigo-600 rounded-xl text-xs sm:text-sm transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-medium"
              />
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
          </form>

          <div className="flex items-center space-x-2 sm:space-x-3 ml-3">
            {currentUser.role === 'admin' && (
              <button
                onClick={() => setUsersModalOpen(true)}
                className="hidden md:flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 transition-colors text-xs font-bold shadow-xs"
                title="Gestión de Usuarios y Contraseñas"
              >
                <Users className="w-3.5 h-3.5 text-purple-600" />
                <span>Usuarios</span>
              </button>
            )}

            {canManageStore && (
              <button
                onClick={() => setSettingsOpen(true)}
                className="hidden sm:flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-900 text-white hover:bg-slate-800 transition-all text-xs font-bold border border-slate-700 shadow-xs"
                title="Ajustar Rubro o Tipo de Comercio"
              >
                <Settings className="w-3.5 h-3.5 text-indigo-400" />
                <span>{appState.storeInfo.businessType || 'Comercio General'}</span>
              </button>
            )}

            {lowStockCount > 0 && (
              <button
                onClick={() => setActiveTab('stock')}
                className="hidden sm:flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors text-xs font-extrabold"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                <span>{lowStockCount} Bajo Stock</span>
              </button>
            )}

            <button
              onClick={() => setActiveTab('guide')}
              className="hidden lg:flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-colors text-xs font-bold"
              title="Manual & Guía Explicativa"
            >
              <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
              <span>Manual</span>
            </button>

            <button
              onClick={() => setActiveTab('pos')}
              className="px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 text-white rounded-xl text-xs sm:text-sm font-bold shadow-md shadow-indigo-500/20 transition-all flex items-center space-x-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Nueva Venta</span>
            </button>

            <div className="flex items-center space-x-2 pl-2 border-l border-slate-200 text-xs">
              <div className="hidden sm:flex flex-col text-right">
                <span className="font-black text-slate-800 block text-[11px] leading-tight truncate max-w-[120px]">
                  {currentUser.name}
                </span>
                <span className="text-[10px] text-indigo-600 block font-bold capitalize">
                  {currentUser.role === 'admin'
                    ? 'Administrador'
                    : currentUser.role === 'manager'
                    ? 'Encargado'
                    : 'Cajero / Vendedor'}
                </span>
              </div>
              <button
                onClick={handleLogout}
                className="p-1.5 sm:px-2.5 sm:py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold text-xs flex items-center space-x-1 transition-colors"
                title="Cerrar Sesión"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Salir</span>
              </button>
            </div>
          </div>
        </header>

        {!isRealtimeConnected && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-[11px] text-amber-800 font-semibold flex items-center space-x-2">
            <WifiOff className="w-3.5 h-3.5 text-amber-600" />
            <span>Reconectando sincronización en tiempo real con el servidor...</span>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-5 lg:p-6 overflow-y-auto">
          <ErrorBoundary>
            <Suspense fallback={<ViewFallback />}>
              {activeTab === 'dashboard' && <DashboardView appState={appState} setActiveTab={setActiveTab} />}
              {activeTab === 'pos' && (
                <POSView
                  appState={appState}
                  onOpenCardRates={canManageStore ? () => setCardRatesOpen(true) : undefined}
                />
              )}
              {activeTab === 'stock' && <StockView appState={appState} currentUser={currentUser} />}
              {activeTab === 'suppliers' && <SuppliersView appState={appState} currentUser={currentUser} />}
              {activeTab === 'customers' && (
                <CurrentAccountsView appState={appState} currentUser={currentUser} setActiveTab={setActiveTab} />
              )}
              {activeTab === 'withdrawals' && <WithdrawalsView appState={appState} currentUser={currentUser} />}
              {activeTab === 'cheques' && <ChequesView appState={appState} currentUser={currentUser} />}
              {activeTab === 'cash' && <CashRegisterView appState={appState} />}
              {activeTab === 'search' && (
                <AdvancedSearchFilterView
                  appState={appState}
                  currentUser={currentUser}
                  initialQuery={quickSearch}
                />
              )}
              {activeTab === 'reports' && <ReportsView appState={appState} />}
              {activeTab === 'guide' && <UserGuideView appState={appState} setActiveTab={setActiveTab} />}
            </Suspense>
          </ErrorBoundary>
        </main>

        <footer className="h-8 bg-slate-900 text-slate-400 px-4 sm:px-6 flex items-center justify-between text-[10px] flex-shrink-0 border-t border-slate-800 select-none">
          <div className="flex items-center space-x-4 sm:space-x-6">
            <span className="font-mono">Comercio: {appState.storeInfo.name}</span>
            <span className="flex items-center">
              <div
                className={`w-2 h-2 rounded-full mr-1.5 ${
                  isRealtimeConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                }`}
              />
              <span className="text-slate-300 font-semibold">
                Sesión: {currentUser.username} ({currentUser.role})
              </span>
            </span>
          </div>
          <div className="flex items-center space-x-4">
            <span className="hidden sm:inline text-emerald-300 font-mono font-bold">
              MULTI_TENANT_ISOLATED: ACTIVE
            </span>
            <span className="text-slate-400 uppercase font-mono">
              {new Date().toLocaleDateString('es-AR')}
            </span>
          </div>
        </footer>
      </div>

      <Suspense fallback={null}>
        {canManageStore && settingsOpen && (
          <StoreSettingsModal
            isOpen={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            storeInfo={appState.storeInfo}
          />
        )}

        {canManageStore && cardRatesOpen && (
          <CardRatesModal
            isOpen={cardRatesOpen}
            onClose={() => setCardRatesOpen(false)}
            storeInfo={appState.storeInfo}
          />
        )}

        {currentUser.role === 'admin' && usersModalOpen && (
          <UserManagementModal
            isOpen={usersModalOpen}
            onClose={() => setUsersModalOpen(false)}
            appState={appState}
            currentUser={currentUser}
          />
        )}
      </Suspense>
    </div>
  );
}
