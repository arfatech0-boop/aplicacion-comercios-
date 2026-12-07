import React, { useEffect, useState } from 'react';
import {
  Store,
  Lock,
  User,
  Building,
  ArrowRight,
  ShieldCheck,
  PlusCircle,
  Sparkles,
  KeyRound,
  Eye,
  EyeOff
} from 'lucide-react';
import { SystemUser, PublicStoreOption } from '../types';
import { DataService, ApiError } from '../services/dataService';

interface LoginViewProps {
  onLogin: (user: SystemUser) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLogin }) => {
  const [mode, setMode] = useState<'login' | 'register_store'>('login');
  const [demoStores, setDemoStores] = useState<PublicStoreOption[]>([]);
  const [demoModeEnabled, setDemoModeEnabled] = useState(false);
  const [registrationRequiresCode, setRegistrationRequiresCode] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Login form state (zero public tenant enumeration!)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [storeQuery, setStoreQuery] = useState('');
  const [showStoreField, setShowStoreField] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Register Store Form State
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreCuit, setNewStoreCuit] = useState('');
  const [newStoreRubro, setNewStoreRubro] = useState('Comercio General / Multirrubro');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminUsername, setNewAdminUsername] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');

  useEffect(() => {
    let active = true;
    DataService.fetchPublicConfig()
      .then(cfg => {
        if (!active) return;
        setDemoModeEnabled(cfg.demoModeEnabled);
        setRegistrationRequiresCode(cfg.registrationRequiresCode);
        setDemoStores(cfg.demoStores || []);
      })
      .catch(err => {
        if (!active) return;
        setErrorMessage(err?.message || 'No se pudo conectar con el servidor.');
      });
    return () => {
      active = false;
    };
  }, []);

  const handleQuickLogin = async (storeId: string, demoUser: string, demoPass: string) => {
    if (isSubmitting) return;
    setUsername(demoUser);
    setPassword(demoPass);
    setErrorMessage('');
    setIsSubmitting(true);
    try {
      const { user } = await DataService.login({ storeId, username: demoUser, password: demoPass });
      onLogin(user);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error al iniciar sesión demo.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');

    if (!username.trim() || !password) {
      setErrorMessage('Por favor ingrese su usuario y contraseña.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { user } = await DataService.login({
        username: username.trim(),
        password,
        storeQuery: storeQuery.trim() || undefined
      });
      onLogin(user);
    } catch (err: any) {
      if (err instanceof ApiError && err.code === 'STORE_DISAMBIGUATION_REQUIRED') {
        setShowStoreField(true);
      }
      setErrorMessage(err?.message || 'Credenciales incorrectas.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterStoreSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');

    if (!newStoreName.trim() || !newAdminUsername.trim() || newAdminPassword.length < 6) {
      setErrorMessage('Complete nombre del comercio, usuario y una contraseña de al menos 6 caracteres.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { user } = await DataService.registerStore({
        storeName: newStoreName.trim(),
        cuit: newStoreCuit.trim(),
        businessType: newStoreRubro,
        adminName: newAdminName.trim() || newAdminUsername.trim(),
        adminUsername: newAdminUsername.trim(),
        adminPassword: newAdminPassword,
        inviteCode: inviteCode.trim() || undefined
      });
      onLogin(user);
    } catch (err: any) {
      setErrorMessage(err?.message || 'No se pudo registrar el comercio.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between selection:bg-indigo-500 selection:text-white font-sans relative overflow-hidden">
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-indigo-600/20 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-emerald-600/20 rounded-full blur-[140px] pointer-events-none" />

      <header className="px-6 py-4 flex items-center justify-between z-10 border-b border-slate-800/60 backdrop-blur-md bg-slate-950/40">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-600 to-indigo-400 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25">
            <Store className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-black text-lg text-white tracking-tight flex items-center gap-2">
              GestiónComercio{' '}
              <span className="text-xs bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full font-bold border border-indigo-500/30">
                SaaS Multi-Comercio
              </span>
            </h1>
            <p className="text-[11px] text-slate-400">Plataforma Comercial Aislada con Sesiones HttpOnly</p>
          </div>
        </div>

        <div className="flex items-center space-x-2 text-xs">
          <span className="inline-flex items-center space-x-1 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Privacidad Multi-Tenant</span>
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6 z-10 my-6">
        <div className="max-w-md w-full bg-slate-900/80 backdrop-blur-xl border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/80 space-y-6">
          <div className="flex items-center p-1 bg-slate-950/60 rounded-2xl border border-slate-800/80 text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMessage('');
              }}
              className={`flex-1 py-2.5 rounded-xl transition-all flex items-center justify-center space-x-2 ${
                mode === 'login'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              <span>Iniciar Sesión</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register_store');
                setErrorMessage('');
              }}
              className={`flex-1 py-2.5 rounded-xl transition-all flex items-center justify-center space-x-2 ${
                mode === 'register_store'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <PlusCircle className="w-4 h-4" />
              <span>+ Nuevo Comercio</span>
            </button>
          </div>

          {errorMessage && (
            <div className="p-3 bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl text-xs font-semibold flex items-center space-x-2">
              <span className="w-2 h-2 rounded-full bg-red-400 flex-shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleSubmitLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                  <User className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Usuario *</span>
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="Ej. admin o tu usuario"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  className="w-full px-4 py-3 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-medium focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                  <Lock className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Contraseña *</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    placeholder="••••••••"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    className="w-full px-4 py-3 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-medium focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-3 text-slate-500 hover:text-slate-300"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {showStoreField ? (
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                    <Building className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Nombre o CUIT de tu Comercio</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Ej. Ferretería Central o 20-12345678-9"
                    value={storeQuery}
                    onChange={e => setStoreQuery(e.target.value)}
                    className="w-full px-4 py-3 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-medium focus:outline-none focus:border-indigo-500"
                  />
                </div>
              ) : (
                <div className="text-right">
                  <button
                    type="button"
                    onClick={() => setShowStoreField(true)}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 font-semibold"
                  >
                    ¿Usás el mismo usuario en más de un comercio? Especificar comercio
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3.5 bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 disabled:opacity-50 text-white font-extrabold rounded-xl shadow-lg shadow-indigo-600/30 transition-all flex items-center justify-center space-x-2 text-xs uppercase tracking-wider"
              >
                <span>{isSubmitting ? 'Autenticando...' : 'Entrar a Mi Comercio'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              {demoModeEnabled && demoStores.length > 0 && (
                <div className="pt-3 border-t border-slate-800/80 space-y-2">
                  <span className="text-[11px] font-bold text-slate-400 block text-center uppercase tracking-wider">
                    Entorno Sandbox / Demo
                  </span>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {demoStores.some(s => s.id === 'store-demo-a') && (
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => handleQuickLogin('store-demo-a', 'admin', '123456')}
                        className="p-2.5 bg-indigo-950/50 hover:bg-indigo-900/60 disabled:opacity-50 border border-indigo-800/50 rounded-xl text-left transition-colors group"
                      >
                        <span className="font-extrabold text-indigo-300 block text-[11px] group-hover:text-white">
                          Comercio A: Ferretería
                        </span>
                        <span className="text-[10px] text-slate-400 block font-mono">Usuario: admin (123456)</span>
                      </button>
                    )}

                    {demoStores.some(s => s.id === 'store-demo-b') && (
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => handleQuickLogin('store-demo-b', 'donpedro', '123456')}
                        className="p-2.5 bg-emerald-950/50 hover:bg-emerald-900/60 disabled:opacity-50 border border-emerald-800/50 rounded-xl text-left transition-colors group"
                      >
                        <span className="font-extrabold text-emerald-300 block text-[11px] group-hover:text-white">
                          Comercio B: Almacén
                        </span>
                        <span className="text-[10px] text-slate-400 block font-mono">Usuario: donpedro (123456)</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegisterStoreSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-slate-300 mb-1">Nombre del Comercio / Negocio *</label>
                <input
                  type="text"
                  required
                  placeholder="Ej. Tienda San Martín"
                  value={newStoreName}
                  onChange={e => setNewStoreName(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-medium focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">CUIT / DNI</label>
                  <input
                    type="text"
                    placeholder="20-12345678-9"
                    value={newStoreCuit}
                    onChange={e => setNewStoreCuit(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-medium focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Rubro Principal</label>
                  <select
                    value={newStoreRubro}
                    onChange={e => setNewStoreRubro(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs font-semibold focus:border-indigo-500"
                  >
                    <option value="Comercio General / Multirrubro">Comercio General</option>
                    <option value="Supermercado / Almacén">Supermercado / Almacén</option>
                    <option value="Ferretería / Corralón">Ferretería / Corralón</option>
                    <option value="Indumentaria / Calzado">Indumentaria & Calzado</option>
                    <option value="Electrónica / Computación">Electrónica & Tech</option>
                    <option value="Gastronomía / Panadería">Gastronomía & Panadería</option>
                    <option value="Autopartes / Repuestos">Autopartes / Repuestos</option>
                    <option value="Servicios / Profesional">Servicios / Profesional</option>
                  </select>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-800/80">
                <span className="font-bold text-indigo-400 block mb-2 text-xs">Datos del Administrador</span>

                <div className="space-y-3">
                  <div>
                    <label className="block font-semibold text-slate-300 mb-1">Nombre Completo</label>
                    <input
                      type="text"
                      placeholder="Ej. Juan Pérez"
                      value={newAdminName}
                      onChange={e => setNewAdminName(e.target.value)}
                      className="w-full px-3.5 py-2 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-300 mb-1">Usuario *</label>
                      <input
                        type="text"
                        required
                        placeholder="juanperez"
                        value={newAdminUsername}
                        onChange={e => setNewAdminUsername(e.target.value)}
                        className="w-full px-3.5 py-2 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-300 mb-1">Contraseña (mín. 6) *</label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        placeholder="••••••"
                        value={newAdminPassword}
                        onChange={e => setNewAdminPassword(e.target.value)}
                        className="w-full px-3.5 py-2 bg-slate-950/80 border border-slate-800 rounded-xl text-white text-xs"
                      />
                    </div>
                  </div>

                  {registrationRequiresCode && (
                    <div>
                      <label className="block font-semibold text-amber-300 mb-1">Código de Invitación *</label>
                      <input
                        type="text"
                        required
                        placeholder="Ingrese el código provisto"
                        value={inviteCode}
                        onChange={e => setInviteCode(e.target.value)}
                        className="w-full px-3.5 py-2 bg-slate-950/80 border border-amber-500/40 rounded-xl text-white text-xs"
                      />
                    </div>
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center space-x-2 text-xs mt-2"
              >
                <Sparkles className="w-4 h-4" />
                <span>{isSubmitting ? 'Creando Comercio...' : 'Crear Comercio e Ingresar'}</span>
              </button>
            </form>
          )}
        </div>
      </main>

      <footer className="py-3 text-center text-[11px] text-slate-500 z-10 border-t border-slate-900 bg-slate-950">
        GestiónComercio Pro SaaS &copy; 2026 — Aislamiento multi-comercio con cookies HttpOnly y RBAC en servidor.
      </footer>
    </div>
  );
};
