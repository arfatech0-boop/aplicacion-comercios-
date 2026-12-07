import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { initialAppData, createDefaultStoreInfo } from './src/data/mockData';
import {
  AppState,
  Product,
  Supplier,
  Customer,
  Sale,
  CustomerWithdrawal,
  Cheque,
  CashRegister,
  SystemUser,
  StoreAccount,
  StoreInfo,
  UserRole,
  InvoiceType,
  PaymentMethod
} from './src/types';
import { SupabaseService, DeletedIdsBatch } from './src/services/supabaseService';
import { roundCurrency, generateId } from './src/utils/formatters';

dotenv.config();

// --- AUTH & CRYPTO HELPERS ---

const IS_PROD = process.env.NODE_ENV === 'production';

function resolveAuthSecret(): string {
  const configured = (process.env.AUTH_SECRET || '').trim();
  if (IS_PROD) {
    if (!configured || configured.length < 16 || configured.includes('change-me')) {
      throw new Error(
        '[FATAL] AUTH_SECRET environment variable (minimum 16 chars) is REQUIRED in NODE_ENV=production.'
      );
    }
    return configured;
  }
  return configured || 'dev-local-auth-secret-change-in-production';
}

const AUTH_SECRET = resolveAuthSecret();
const SESSION_COOKIE_NAME = 'gc_session';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface AuthContext {
  jti: string;
  userId: string;
  storeId: string;
  role: UserRole;
  username: string;
  name: string;
  exp: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      requestId?: string;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function hashPasswordAsync(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derived.toString('hex')}`);
    });
  });
}

export function isHashedPassword(stored: string | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith('scrypt$') && stored.split('$').length === 3;
}

export function verifyPassword(password: string, stored: string | undefined): boolean {
  if (!stored || !password) return false;
  if (isHashedPassword(stored)) {
    const [, salt, hexHash] = stored.split('$');
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hexHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  const a = Buffer.from(password);
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPasswordAsync(password: string, stored: string | undefined): Promise<boolean> {
  if (!stored || !password) return Promise.resolve(false);
  if (isHashedPassword(stored)) {
    const [, salt, hexHash] = stored.split('$');
    const expected = Buffer.from(hexHash, 'hex');
    return new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, derived) => {
        if (err) return reject(err);
        if (derived.length !== expected.length) return resolve(false);
        resolve(crypto.timingSafeEqual(derived, expected));
      });
    });
  }
  const a = Buffer.from(password);
  const b = Buffer.from(stored);
  if (a.length !== b.length) return Promise.resolve(false);
  return Promise.resolve(crypto.timingSafeEqual(a, b));
}

function signToken(payload: Omit<AuthContext, 'exp' | 'jti'>): { token: string; jti: string } {
  const jti = crypto.randomUUID();
  const fullPayload: AuthContext = { ...payload, jti, exp: Date.now() + TOKEN_TTL_MS };
  const data = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(data).digest('base64url');
  return { token: `${data}.${sig}`, jti };
}

function verifyToken(token: string | undefined): AuthContext | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf-8')) as AuthContext;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    if (!parsed.userId || !parsed.storeId || !parsed.role || !parsed.jti) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx <= 0) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function setSessionCookie(res: Response, token: string) {
  const maxAgeSec = Math.floor(TOKEN_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (IS_PROD) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (IS_PROD) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function sanitizeUser(user: SystemUser): SystemUser {
  const { password: _removed, ...safe } = user;
  return safe;
}

function isPositiveNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function isNonNegativeNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

function logStructured(level: 'info' | 'warn' | 'error', event: string, data: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === 'test' && level === 'info') return;
  const entry = JSON.stringify({ ts: new Date().toISOString(), level, event, ...data });
  if (level === 'error') console.error(entry);
  else if (level === 'warn') console.warn(entry);
  else console.log(entry);
}

function createEmptyAppState(): AppState {
  return {
    currentStoreId: '',
    stores: [],
    storeInfos: {},
    counters: {},
    storeInfo: createDefaultStoreInfo(),
    products: [],
    suppliers: [],
    priceIncreaseLogs: [],
    customers: [],
    customerTransactions: [],
    withdrawals: [],
    sales: [],
    cheques: [],
    cashRegisters: [],
    stockMovements: [],
    users: []
  };
}

function normalizeState(raw: Partial<AppState>, seedDemoWhenEmpty: boolean = true): AppState {
  const base: AppState = seedDemoWhenEmpty
    ? JSON.parse(JSON.stringify(initialAppData))
    : createEmptyAppState();
  const src: Partial<AppState> = JSON.parse(JSON.stringify(raw || {}));
  const merged: AppState = {
    ...base,
    ...src,
    stores: Array.isArray(src.stores) && (src.stores.length > 0 || !seedDemoWhenEmpty) ? src.stores : base.stores,
    storeInfos:
      src.storeInfos && (Object.keys(src.storeInfos).length > 0 || !seedDemoWhenEmpty)
        ? src.storeInfos
        : { ...(base.storeInfos || {}) },
    counters:
      src.counters && (Object.keys(src.counters).length > 0 || !seedDemoWhenEmpty)
        ? src.counters
        : { ...(base.counters || {}) },
    storeInfo: src.storeInfo ? { ...base.storeInfo, ...src.storeInfo } : base.storeInfo,
    products: Array.isArray(src.products) ? src.products : base.products,
    suppliers: Array.isArray(src.suppliers) ? src.suppliers : base.suppliers,
    priceIncreaseLogs: Array.isArray(src.priceIncreaseLogs) ? src.priceIncreaseLogs : base.priceIncreaseLogs,
    customers: Array.isArray(src.customers) ? src.customers : base.customers,
    customerTransactions: Array.isArray(src.customerTransactions)
      ? src.customerTransactions
      : base.customerTransactions,
    withdrawals: Array.isArray(src.withdrawals) ? src.withdrawals : base.withdrawals,
    sales: Array.isArray(src.sales) ? src.sales : base.sales,
    cheques: Array.isArray(src.cheques) ? src.cheques : base.cheques,
    cashRegisters: Array.isArray(src.cashRegisters) ? src.cashRegisters : base.cashRegisters,
    stockMovements: Array.isArray(src.stockMovements) ? src.stockMovements : base.stockMovements,
    users: Array.isArray(src.users) && (src.users.length > 0 || !seedDemoWhenEmpty) ? src.users : base.users
  };

  const defaultStoreId = merged.stores![0]?.id || (seedDemoWhenEmpty ? 'store-demo-a' : '');

  merged.stores!.forEach(st => {
    if (!merged.storeInfos![st.id]) {
      merged.storeInfos![st.id] = createDefaultStoreInfo({
        storeId: st.id,
        name: st.name,
        cuit: st.cuit,
        businessType: st.businessType,
        address: st.address,
        phone: st.phone,
        email: st.email
      });
    }
    if (!merged.counters![st.id]) {
      merged.counters![st.id] = { invoiceSeq: 1051, withdrawalSeq: 45 };
    }
  });

  const ensureStoreId = <T extends { storeId?: string }>(list: T[]) =>
    list.map(item => (item.storeId ? item : { ...item, storeId: defaultStoreId }));

  merged.products = ensureStoreId(merged.products);
  merged.suppliers = ensureStoreId(merged.suppliers);
  merged.priceIncreaseLogs = ensureStoreId(merged.priceIncreaseLogs);
  merged.customers = ensureStoreId(merged.customers);
  merged.customerTransactions = ensureStoreId(merged.customerTransactions);
  merged.withdrawals = ensureStoreId(merged.withdrawals);
  merged.sales = ensureStoreId(merged.sales);
  merged.cheques = ensureStoreId(merged.cheques);
  merged.cashRegisters = ensureStoreId(merged.cashRegisters);
  merged.stockMovements = ensureStoreId(merged.stockMovements);

  if (
    seedDemoWhenEmpty &&
    merged.stores!.some(s => s.id === 'store-demo-b') &&
    !merged.users.some(u => u.storeId === 'store-demo-b')
  ) {
    merged.users.push({
      id: 'usr-demo-b',
      storeId: 'store-demo-b',
      username: 'donpedro',
      password: hashPassword('123456'),
      name: 'Don Pedro',
      role: 'admin',
      active: true,
      createdAt: new Date().toISOString()
    });
  }

  merged.users = merged.users.map(u => {
    const storeId = u.storeId || defaultStoreId;
    const rawPass = u.password || '123456';
    const password = isHashedPassword(rawPass) ? rawPass : hashPassword(rawPass);
    return { ...u, storeId, password };
  });

  merged.stores!.forEach(st => {
    if (!merged.cashRegisters.some(cr => cr.storeId === st.id)) {
      merged.cashRegisters.push({
        id: generateId('cash'),
        storeId: st.id,
        openDate: new Date().toISOString(),
        initialAmount: 0,
        cashSales: 0,
        accountPayments: 0,
        cashExpenses: 0,
        expectedTotal: 0,
        status: 'open',
        movements: [],
        notes: 'Caja inicial automática'
      });
    }
  });

  return merged;
}

export interface ServerOptions {
  dataFile?: string;
  enableSupabase?: boolean;
  enableRateLimit?: boolean;
  demoModeEnabled?: boolean;
  registrationInviteCode?: string;
}

export function createApp(options: ServerOptions = {}) {
  const app = express();
  const DATA_FILE =
    options.dataFile ||
    (process.env.DATA_FILE ? path.resolve(process.env.DATA_FILE) : path.join(process.cwd(), 'app-data.json'));
  const ENABLE_SUPABASE = options.enableSupabase ?? SupabaseService.isConfigured();
  const ENABLE_RATE_LIMIT = options.enableRateLimit ?? process.env.NODE_ENV !== 'test';
  // Demo mode is OPT-IN in production (defaults to false in NODE_ENV=production)
  const DEMO_MODE_ENABLED =
    options.demoModeEnabled ?? (IS_PROD ? process.env.ENABLE_DEMO_MODE === 'true' : process.env.ENABLE_DEMO_MODE !== 'false');
  const REGISTRATION_INVITE_CODE = (
    options.registrationInviteCode ?? process.env.REGISTRATION_INVITE_CODE ?? ''
  ).trim();

  // --- SECURITY & PROXY HARDENING ---
  app.disable('x-powered-by');
  app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));

  app.use(
    helmet({
      contentSecurityPolicy: IS_PROD
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              connectSrc: ["'self'"],
              fontSrc: ["'self'", 'data:'],
              objectSrc: ["'none'"],
              frameAncestors: ["'none'"]
            }
          }
        : false,
      crossOriginEmbedderPolicy: false
    })
  );

  // Structured Request Logger with X-Request-Id
  app.use((req, res, next) => {
    const reqId = (req.headers['x-request-id'] as string) || crypto.randomUUID();
    req.requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    const start = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        logStructured('info', 'http_request', {
          requestId: reqId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Date.now() - start,
          storeId: req.auth?.storeId || null,
          userId: req.auth?.userId || null
        });
      }
    });
    next();
  });

  // Explicit CORS allowlist if configured
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if (allowedOrigins.length > 0) {
    app.use((req, res, next) => {
      const origin = req.headers.origin;
      if (origin && allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  app.use(express.json({ limit: '1mb' }));

  const authRateLimiter = ENABLE_RATE_LIMIT
    ? rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 40,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, error: 'Demasiados intentos. Intente nuevamente en unos minutos.' }
      })
    : (_req: Request, _res: Response, next: NextFunction) => next();

  const generalApiLimiter = ENABLE_RATE_LIMIT
    ? rateLimit({
        windowMs: 60 * 1000,
        max: 300,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, error: 'Límite de solicitudes por minuto excedido. Intente en unos segundos.' }
      })
    : (_req: Request, _res: Response, next: NextFunction) => next();

  // CSRF Defense-in-Depth: validate Origin header on cookie-authenticated mutating API requests (supports X-Forwarded-Host behind reverse proxies — RT-08)
  app.use('/api/', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next();
    const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
    const hasCookie = Boolean(parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]);
    if (!hasCookie || hasBearer) return next();

    const rawHost = req.headers.host || '';
    const forwardedHost = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim();
    const candidateHosts = new Set<string>([rawHost, forwardedHost].filter(Boolean));

    const isSameHost = Array.from(candidateHosts).some(
      h => origin === `http://${h}` || origin === `https://${h}`
    );
    const isAllowed = isSameHost || allowedOrigins.includes(origin);

    if (!isAllowed) {
      logStructured('warn', 'csrf_origin_rejected', { origin, host: rawHost, forwardedHost, path: req.path });
      return res.status(403).json({ success: false, error: 'Origen cross-site no autorizado.' });
    }
    next();
  });

  app.use('/api/', generalApiLimiter);

  // Serialized mutation queue prevents concurrent requests from interleaving appState mutations & Supabase rollbacks (RT-02)
  let mutationQueue: Promise<void> = Promise.resolve();

  function runLocked<T>(fn: () => Promise<T>): Promise<T> {
    const result = mutationQueue.then(fn, fn);
    mutationQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  app.use('/api/', (req, res, next) => {
    // Reads, logout, and login password-hashing phase do not hold the mutation lock
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path === '/logout' || req.path === '/login') {
      return next();
    }
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const prev = mutationQueue;
    mutationQueue = prev.then(
      () => gate,
      () => gate
    );

    let released = false;
    const done = () => {
      if (!released) {
        released = true;
        release();
      }
    };
    res.on('finish', done);
    res.on('close', done);

    prev.then(
      () => next(),
      () => next()
    );
  });

  // --- STATE & ATOMIC / CLOUD PERSISTENCE WITH ROLLBACK ---
  let appState: AppState = DEMO_MODE_ENABLED ? normalizeState(initialAppData, true) : createEmptyAppState();
  let lastCommittedStateJson: string = JSON.stringify(appState);

  function writeLocalFileAtomically(): void {
    const tmpFile = `${DATA_FILE}.tmp`;
    const bakFile = `${DATA_FILE}.bak`;
    const serialized = JSON.stringify(appState, null, 2);

    fs.writeFileSync(tmpFile, serialized, 'utf-8');
    if (fs.existsSync(DATA_FILE)) {
      try {
        fs.copyFileSync(DATA_FILE, bakFile);
      } catch {
        // Non-fatal backup error
      }
    }
    fs.renameSync(tmpFile, DATA_FILE);
  }

  async function persistChange(storeId?: string, deleted?: DeletedIdsBatch): Promise<void> {
    if (ENABLE_SUPABASE && storeId) {
      const syncRes = await SupabaseService.syncStoreSlice(storeId, appState, deleted);
      if (!syncRes.ok) {
        // Rollback in-memory state immediately so RAM & local JSON never diverge from Supabase
        appState = JSON.parse(lastCommittedStateJson);
        logStructured('error', 'supabase_sync_failed_rolled_back', { storeId, error: syncRes.error });
        throw new Error(`Error al sincronizar en la base de datos cloud: ${syncRes.error}`);
      }
    }
    writeLocalFileAtomically();
    lastCommittedStateJson = JSON.stringify(appState);
  }

  function loadLocalState() {
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        appState = normalizeState(JSON.parse(raw), DEMO_MODE_ENABLED);
        writeLocalFileAtomically();
        lastCommittedStateJson = JSON.stringify(appState);
        logStructured('info', 'state_loaded_local', { stores: appState.stores?.length || 0 });
      } catch (err) {
        logStructured('error', 'local_state_corrupt_recovering', { error: String(err) });
        const bakFile = `${DATA_FILE}.bak`;
        if (fs.existsSync(bakFile)) {
          try {
            appState = normalizeState(JSON.parse(fs.readFileSync(bakFile, 'utf-8')), DEMO_MODE_ENABLED);
            writeLocalFileAtomically();
            lastCommittedStateJson = JSON.stringify(appState);
            logStructured('info', 'state_recovered_backup');
            return;
          } catch (bakErr) {
            logStructured('error', 'backup_recovery_failed', { error: String(bakErr) });
          }
        }
        appState = DEMO_MODE_ENABLED ? normalizeState(initialAppData, true) : createEmptyAppState();
        writeLocalFileAtomically();
        lastCommittedStateJson = JSON.stringify(appState);
      }
    } else {
      appState = DEMO_MODE_ENABLED ? normalizeState(initialAppData, true) : createEmptyAppState();
      writeLocalFileAtomically();
      lastCommittedStateJson = JSON.stringify(appState);
    }
  }

  loadLocalState();

  async function initRemoteStore(): Promise<void> {
    if (!ENABLE_SUPABASE) return;
    const remoteState = await SupabaseService.fetchAppState();
    if (remoteState && remoteState.stores && remoteState.stores.length > 0) {
      appState = normalizeState(remoteState, false);
      writeLocalFileAtomically();
      lastCommittedStateJson = JSON.stringify(appState);
      logStructured('info', 'state_loaded_supabase', { stores: appState.stores?.length || 0 });
    }
  }

  // --- TENANT-SCOPED STATE HELPER ---
  function getStoreScopedState(storeId: string): AppState {
    const store = (appState.stores || []).find(s => s.id === storeId);
    const storeInfo =
      appState.storeInfos?.[storeId] ||
      createDefaultStoreInfo({
        storeId,
        name: store?.name || 'Comercio',
        cuit: store?.cuit || '',
        businessType: store?.businessType || 'Comercio General / Multirrubro'
      });

    return {
      currentStoreId: storeId,
      stores: store ? [store] : [],
      storeInfo,
      products: appState.products.filter(p => p.storeId === storeId && !p.archived),
      suppliers: appState.suppliers.filter(s => s.storeId === storeId && !s.archived),
      priceIncreaseLogs: appState.priceIncreaseLogs.filter(l => l.storeId === storeId).slice(0, 200),
      customers: appState.customers.filter(c => c.storeId === storeId && !c.archived),
      customerTransactions: appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500),
      withdrawals: appState.withdrawals.filter(w => w.storeId === storeId).slice(0, 300),
      sales: appState.sales.filter(s => s.storeId === storeId).slice(0, 500),
      cheques: appState.cheques.filter(c => c.storeId === storeId),
      cashRegisters: appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60),
      stockMovements: appState.stockMovements.filter(sm => sm.storeId === storeId).slice(0, 500),
      users: appState.users.filter(u => u.storeId === storeId).map(sanitizeUser)
    };
  }

  function nextInvoiceNumber(storeId: string): string {
    if (!appState.counters) appState.counters = {};
    if (!appState.counters[storeId]) appState.counters[storeId] = { invoiceSeq: 1051, withdrawalSeq: 45 };
    appState.counters[storeId].invoiceSeq += 1;
    const prefix =
      appState.storeInfos?.[storeId]?.afipPointOfSale || appState.storeInfos?.[storeId]?.invoicePrefix || '0001';
    return `FC-${prefix}-${appState.counters[storeId].invoiceSeq.toString().padStart(8, '0')}`;
  }

  function nextWithdrawalNumber(storeId: string): string {
    if (!appState.counters) appState.counters = {};
    if (!appState.counters[storeId]) appState.counters[storeId] = { invoiceSeq: 1051, withdrawalSeq: 45 };
    appState.counters[storeId].withdrawalSeq += 1;
    const prefix = appState.storeInfos?.[storeId]?.invoicePrefix || '0001';
    return `RET-${prefix}-${appState.counters[storeId].withdrawalSeq.toString().padStart(5, '0')}`;
  }

  // --- TENANT-SCOPED SSE HUB (with per-store & per-user connection caps) ---
  interface SseClient {
    res: Response;
    userId: string;
  }
  const MAX_SSE_PER_STORE = 25;
  const MAX_SSE_PER_USER = 10;
  const sseClientsByStore = new Map<string, Set<SseClient>>();

  function broadcastToStore(storeId: string, type: string, payload: unknown) {
    const clients = sseClientsByStore.get(storeId);
    if (!clients || clients.size === 0) return;

    const message = `data: ${JSON.stringify({ type, payload, timestamp: new Date().toISOString() })}\n\n`;
    for (const client of Array.from(clients)) {
      try {
        client.res.write(message);
      } catch {
        clients.delete(client);
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
  }

  function disconnectUserSse(storeId: string, userId: string) {
    const clients = sseClientsByStore.get(storeId);
    if (!clients) return;
    for (const client of Array.from(clients)) {
      if (client.userId === userId) {
        clients.delete(client);
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    if (clients.size === 0) sseClientsByStore.delete(storeId);
  }

  const sseHeartbeat = setInterval(() => {
    for (const [, clients] of sseClientsByStore.entries()) {
      for (const client of Array.from(clients)) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          clients.delete(client);
        }
      }
    }
  }, 25000);
  if (typeof sseHeartbeat.unref === 'function') sseHeartbeat.unref();

  function closeAllSseClients() {
    clearInterval(sseHeartbeat);
    for (const [, clients] of sseClientsByStore.entries()) {
      for (const client of clients) {
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    sseClientsByStore.clear();
  }

  // --- TOKEN REVOCATION STORE (invalidates logged-out sessions immediately) ---
  const revokedTokens = new Map<string, number>(); // jti -> exp timestamp

  function revokeJti(jti: string, exp: number) {
    const now = Date.now();
    if (revokedTokens.size > 1000) {
      for (const [k, v] of revokedTokens.entries()) {
        if (v < now) revokedTokens.delete(k);
      }
    }
    revokedTokens.set(jti, exp);
  }

  // --- IDEMPOTENCY GUARD ---
  const idempotencyCache = new Map<string, { status: number; body: any; expiresAt: number }>();

  function checkIdempotency(req: Request, res: Response): string | null {
    const rawKey = req.headers['idempotency-key'];
    if (!rawKey || typeof rawKey !== 'string') return null;
    const storeId = req.auth?.storeId || 'public';
    const cacheKey = `${storeId}:${req.path}:${rawKey}`;
    const now = Date.now();
    if (idempotencyCache.size > 500) {
      for (const [k, v] of idempotencyCache.entries()) {
        if (v.expiresAt < now) idempotencyCache.delete(k);
      }
    }
    const existing = idempotencyCache.get(cacheKey);
    if (existing && existing.expiresAt > now) {
      res.status(existing.status).json(existing.body);
      return '__REPLIED__';
    }
    return cacheKey;
  }

  function storeIdempotency(cacheKey: string | null, status: number, body: any) {
    if (!cacheKey || cacheKey === '__REPLIED__') return;
    idempotencyCache.set(cacheKey, {
      status,
      body,
      expiresAt: Date.now() + 10 * 60 * 1000
    });
  }

  // --- AUTH MIDDLEWARES (HttpOnly Cookie + Bearer Header; NO URL query string token!) ---
  function extractToken(req: Request): string | undefined {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      return cookies[SESSION_COOKIE_NAME];
    }
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  }

  function requireAuth(req: Request, res: Response, next: NextFunction) {
    const token = extractToken(req);
    const decoded = verifyToken(token);
    if (!decoded) {
      return res.status(401).json({ success: false, error: 'Sesión inválida o expirada. Inicie sesión nuevamente.' });
    }

    if (revokedTokens.has(decoded.jti)) {
      return res.status(401).json({ success: false, error: 'Sesión cerrada. Inicie sesión nuevamente.' });
    }

    const liveUser = appState.users.find(u => u.id === decoded.userId && u.storeId === decoded.storeId);
    if (!liveUser || !liveUser.active) {
      return res.status(403).json({ success: false, error: 'Usuario inactivo o sin permisos en este comercio.' });
    }

    const liveStore = (appState.stores || []).find(s => s.id === decoded.storeId);
    if (!liveStore || !liveStore.active) {
      return res.status(403).json({ success: false, error: 'Comercio inactivo o inexistente.' });
    }

    req.auth = {
      ...decoded,
      role: liveUser.role,
      name: liveUser.name,
      username: liveUser.username
    };
    next();
  }

  function requireRole(...allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.auth || !allowedRoles.includes(req.auth.role)) {
        return res.status(403).json({
          success: false,
          error: 'No tiene permisos suficientes para realizar esta operación.'
        });
      }
      next();
    };
  }

  // =========================================================================
  // PUBLIC ENDPOINTS (ZERO CUSTOMER TENANT ENUMERATION)
  // =========================================================================

  app.get('/api/health', (_req, res) => {
    res.json({
      success: true,
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      storageMode: ENABLE_SUPABASE ? 'supabase+atomic-local' : 'atomic-local-json',
      timestamp: new Date().toISOString()
    });
  });

  // Never lists paying customer tenants! Only exposes demo sandboxes when DEMO_MODE_ENABLED is true.
  app.get('/api/public/config', (_req, res) => {
    const demoStoreIds = new Set(['store-demo-a', 'store-demo-b']);
    const demoStores = DEMO_MODE_ENABLED
      ? (appState.stores || [])
          .filter(s => s.active && demoStoreIds.has(s.id))
          .map(s => ({ id: s.id, name: s.name, businessType: s.businessType, active: s.active }))
      : [];

    res.json({
      success: true,
      demoModeEnabled: DEMO_MODE_ENABLED,
      registrationRequiresCode: Boolean(REGISTRATION_INVITE_CODE),
      demoStores
    });
  });

  app.post('/api/login', authRateLimiter, async (req, res, next) => {
    try {
      const { storeId, storeQuery, username, password } = req.body || {};
      if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ success: false, error: 'Ingrese usuario y contraseña.' });
      }

      const normalizedUser = username.trim().toLowerCase();
      let candidates = appState.users.filter(u => u.username.toLowerCase() === normalizedUser);

      if (storeId && typeof storeId === 'string') {
        candidates = candidates.filter(u => u.storeId === storeId.trim());
      } else if (storeQuery && typeof storeQuery === 'string' && storeQuery.trim()) {
        const sq = storeQuery.trim().toLowerCase();
        const matchingStoreIds = new Set(
          (appState.stores || [])
            .filter(
              s =>
                s.id.toLowerCase() === sq ||
                s.name.toLowerCase().includes(sq) ||
                (s.cuit || '').toLowerCase() === sq
            )
            .map(s => s.id)
        );
        candidates = candidates.filter(u => matchingStoreIds.has(u.storeId));
      }

      // Protect event loop & prevent multi-tenant scrypt fan-out DoS (RT-05)
      if (!storeId && !(typeof storeQuery === 'string' && storeQuery.trim()) && candidates.length > 5) {
        return res.status(409).json({
          success: false,
          code: 'STORE_DISAMBIGUATION_REQUIRED',
          error: 'El usuario existe en varios comercios. Ingrese el nombre o CUIT de su comercio para continuar.'
        });
      }

      // Async scrypt verification on libuv threadpool (never blocks main event loop)
      const validMatches: SystemUser[] = [];
      for (const candidate of candidates) {
        if (await verifyPasswordAsync(password, candidate.password)) {
          validMatches.push(candidate);
        }
      }

      if (validMatches.length === 0) {
        return res.status(401).json({ success: false, error: 'Usuario o contraseña incorrectos.' });
      }

      // Prioritize active accounts when multiple matches exist so an inactive legacy user never blocks login (RT-10)
      const activeMatches = validMatches.filter(u => u.active);
      const effectiveMatches = activeMatches.length > 0 ? activeMatches : validMatches;

      if (effectiveMatches.length > 1) {
        return res.status(409).json({
          success: false,
          code: 'STORE_DISAMBIGUATION_REQUIRED',
          error: 'El usuario existe en más de un comercio. Ingrese el nombre o CUIT de su comercio para continuar.'
        });
      }

      const user = effectiveMatches[0];

      if (!user.active) {
        return res.status(403).json({ success: false, error: 'Usuario inactivo. Contacte al administrador.' });
      }

      const store = (appState.stores || []).find(s => s.id === user.storeId);
      if (!store || !store.active) {
        return res.status(403).json({ success: false, error: 'El comercio se encuentra inactivo.' });
      }

      const hashedIfNeeded = !isHashedPassword(user.password) ? await hashPasswordAsync(password) : null;

      await runLocked(async () => {
        const liveUser = appState.users.find(u => u.id === user.id && u.storeId === user.storeId);
        if (liveUser) {
          if (hashedIfNeeded) liveUser.password = hashedIfNeeded;
          liveUser.lastLogin = new Date().toISOString();
          await persistChange(liveUser.storeId);
        }
      });

      const safeUser = sanitizeUser(user);
      const { token } = signToken({
        userId: user.id,
        storeId: user.storeId,
        role: user.role,
        username: user.username,
        name: user.name
      });

      setSessionCookie(res, token);

      broadcastToStore(
        user.storeId,
        'USERS_UPDATED',
        appState.users.filter(u => u.storeId === user.storeId).map(sanitizeUser)
      );

      return res.json({
        success: true,
        token,
        user: safeUser,
        storeId: user.storeId
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/logout', (req, res) => {
    const token = extractToken(req);
    const decoded = verifyToken(token);
    if (decoded) {
      revokeJti(decoded.jti, decoded.exp);
      disconnectUserSse(decoded.storeId, decoded.userId);
    }
    clearSessionCookie(res);
    return res.json({ success: true });
  });

  app.post('/api/stores/register', authRateLimiter, async (req, res, next) => {
    try {
      const {
        storeName,
        cuit,
        businessType,
        address,
        phone,
        email,
        adminName,
        adminUsername,
        adminPassword,
        inviteCode
      } = req.body || {};

      if (REGISTRATION_INVITE_CODE && String(inviteCode || '').trim() !== REGISTRATION_INVITE_CODE) {
        return res.status(403).json({ success: false, error: 'Código de invitación inválido o faltante.' });
      }

      if (!storeName || typeof storeName !== 'string' || !storeName.trim()) {
        return res.status(400).json({ success: false, error: 'El nombre del comercio es obligatorio.' });
      }
      if (!adminUsername || typeof adminUsername !== 'string' || !adminUsername.trim()) {
        return res.status(400).json({ success: false, error: 'El nombre de usuario del administrador es obligatorio.' });
      }
      if (!adminPassword || typeof adminPassword !== 'string' || adminPassword.length < 6) {
        return res.status(400).json({ success: false, error: 'La contraseña debe tener al menos 6 caracteres.' });
      }

      const now = new Date().toISOString();
      const newStoreId = generateId('store');
      const cleanName = storeName.trim();
      const cleanUsername = adminUsername.trim();
      const cleanBusinessType = (businessType || 'Comercio General / Multirrubro') as StoreAccount['businessType'];

      const newStore: StoreAccount = {
        id: newStoreId,
        name: cleanName,
        cuit: (cuit || '').trim() || '20-00000000-0',
        businessType: cleanBusinessType,
        address: (address || '').trim() || 'Dirección Comercial',
        phone: (phone || '').trim() || '',
        email: (email || '').trim() || `${cleanUsername}@comercio.com`,
        active: true,
        createdAt: now
      };

      const newStoreInfo = createDefaultStoreInfo({
        storeId: newStoreId,
        name: newStore.name,
        cuit: newStore.cuit,
        businessType: newStore.businessType,
        address: newStore.address,
        phone: newStore.phone,
        email: newStore.email,
        invoicePrefix: '0001',
        afipPointOfSale: '0001'
      });

      const newAdmin: SystemUser = {
        id: generateId('usr'),
        storeId: newStoreId,
        username: cleanUsername,
        password: await hashPasswordAsync(adminPassword),
        name: (adminName || '').trim() || cleanUsername,
        role: 'admin',
        active: true,
        createdAt: now,
        lastLogin: now
      };

      const initialCash: CashRegister = {
        id: generateId('cash'),
        storeId: newStoreId,
        openDate: now,
        initialAmount: 0,
        cashSales: 0,
        accountPayments: 0,
        cashExpenses: 0,
        expectedTotal: 0,
        status: 'open',
        movements: [],
        notes: 'Caja inicial del comercio',
        openedByUserId: newAdmin.id
      };

      if (!appState.stores) appState.stores = [];
      if (!appState.storeInfos) appState.storeInfos = {};
      if (!appState.counters) appState.counters = {};

      appState.stores.push(newStore);
      appState.storeInfos[newStoreId] = newStoreInfo;
      appState.counters[newStoreId] = { invoiceSeq: 0, withdrawalSeq: 0 };
      appState.users.push(newAdmin);
      appState.cashRegisters.unshift(initialCash);

      await persistChange(newStoreId);

      const safeAdmin = sanitizeUser(newAdmin);
      const { token } = signToken({
        userId: newAdmin.id,
        storeId: newStoreId,
        role: newAdmin.role,
        username: newAdmin.username,
        name: newAdmin.name
      });

      setSessionCookie(res, token);

      return res.status(201).json({
        success: true,
        token,
        user: safeAdmin,
        store: newStore,
        storeId: newStoreId
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // AUTHENTICATED TENANT-SCOPED ENDPOINTS
  // =========================================================================

  app.get('/api/me', requireAuth, (req, res) => {
    const user = appState.users.find(u => u.id === req.auth!.userId && u.storeId === req.auth!.storeId);
    if (!user) return res.status(401).json({ success: false, error: 'Sesión no encontrada.' });
    res.json({ success: true, user: sanitizeUser(user), storeId: req.auth!.storeId });
  });

  app.get('/api/events', requireAuth, (req, res) => {
    const storeId = req.auth!.storeId;
    const userId = req.auth!.userId;

    const existingSet = sseClientsByStore.get(storeId);
    if (existingSet) {
      if (existingSet.size >= MAX_SSE_PER_STORE) {
        return res.status(429).json({ success: false, error: 'Demasiadas conexiones en tiempo real activas en este comercio.' });
      }
      let userCount = 0;
      for (const c of existingSet) {
        if (c.userId === userId) userCount++;
      }
      if (userCount >= MAX_SSE_PER_USER) {
        return res.status(429).json({ success: false, error: 'Demasiadas pestañas abiertas simultáneamente para este usuario.' });
      }
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: 'CONNECTED', storeId, timestamp: new Date().toISOString() })}\n\n`);

    if (!sseClientsByStore.has(storeId)) {
      sseClientsByStore.set(storeId, new Set());
    }
    const clientEntry: SseClient = { res, userId };
    sseClientsByStore.get(storeId)!.add(clientEntry);

    req.on('close', () => {
      const set = sseClientsByStore.get(storeId);
      if (set) {
        set.delete(clientEntry);
        if (set.size === 0) sseClientsByStore.delete(storeId);
      }
    });
  });

  app.get('/api/data', requireAuth, (req, res) => {
    res.json({ success: true, data: getStoreScopedState(req.auth!.storeId) });
  });

  // --- PAGINATED HISTORY ENDPOINTS (AUD-07) ---
  app.get('/api/sales', requireAuth, (req, res) => {
    const storeId = req.auth!.storeId;
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10) || 50));
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || 'ALL');
    const paymentMethod = String(req.query.paymentMethod || 'ALL');

    let items = appState.sales.filter(s => s.storeId === storeId);
    if (status !== 'ALL') items = items.filter(s => s.status === status);
    if (paymentMethod !== 'ALL') items = items.filter(s => s.paymentMethod === paymentMethod);
    if (q) {
      items = items.filter(
        s =>
          s.invoiceNumber.toLowerCase().includes(q) ||
          (s.customerName || '').toLowerCase().includes(q) ||
          s.items.some(i => i.productName.toLowerCase().includes(q))
      );
    }

    const total = items.length;
    const offset = (page - 1) * limit;
    const data = items.slice(offset, offset + limit);
    res.json({ success: true, data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
  });

  app.get('/api/stock-movements', requireAuth, (req, res) => {
    const storeId = req.auth!.storeId;
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10) || 50));
    const all = appState.stockMovements.filter(m => m.storeId === storeId);
    const offset = (page - 1) * limit;
    res.json({
      success: true,
      data: all.slice(offset, offset + limit),
      pagination: { page, limit, total: all.length, totalPages: Math.ceil(all.length / limit) }
    });
  });

  app.get('/api/customer-transactions', requireAuth, (req, res) => {
    const storeId = req.auth!.storeId;
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10) || 50));
    const customerId = String(req.query.customerId || '').trim();
    let all = appState.customerTransactions.filter(t => t.storeId === storeId);
    if (customerId) all = all.filter(t => t.customerId === customerId);
    const offset = (page - 1) * limit;
    res.json({
      success: true,
      data: all.slice(offset, offset + limit),
      pagination: { page, limit, total: all.length, totalPages: Math.ceil(all.length / limit) }
    });
  });

  // --- STORE INFO (ADMIN / MANAGER — Strict Field Whitelist & Type Validation) ---
  app.post('/api/store-info', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ success: false, error: 'Datos de configuración inválidos.' });
      }

      const currentInfo = appState.storeInfos?.[storeId] || createDefaultStoreInfo({ storeId });

      const cleanStr = (val: unknown, fallback: string, maxLen = 200): string =>
        typeof val === 'string' ? val.trim().slice(0, maxLen) : fallback;

      const parseBoundedNum = (val: unknown, fallback: number, min: number, max: number, label: string): number | null => {
        if (val === undefined) return fallback;
        const n = Number(val);
        if (!Number.isFinite(n) || n < min || n > max) {
          res.status(400).json({ success: false, error: `${label} debe estar entre ${min} y ${max}.` });
          return null;
        }
        return roundCurrency(n);
      };

      const defaultTaxRate = parseBoundedNum(body.defaultTaxRate, currentInfo.defaultTaxRate ?? 21, 0, 50, 'Alícuota IVA');
      if (defaultTaxRate === null) return;
      const cashDiscountPercent = parseBoundedNum(
        body.cashDiscountPercent,
        currentInfo.cashDiscountPercent ?? 5,
        0,
        50,
        'Descuento efectivo (%)'
      );
      if (cashDiscountPercent === null) return;
      const cardSurchargePercent = parseBoundedNum(
        body.cardSurchargePercent,
        currentInfo.cardSurchargePercent ?? 10,
        0,
        200,
        'Recargo tarjeta (%)'
      );
      if (cardSurchargePercent === null) return;

      let customCategories = currentInfo.customCategories || [];
      if (body.customCategories !== undefined) {
        if (!Array.isArray(body.customCategories)) {
          return res.status(400).json({ success: false, error: 'customCategories debe ser una lista de texto.' });
        }
        customCategories = body.customCategories
          .filter((c: unknown): c is string => typeof c === 'string' && c.trim().length > 0)
          .map((c: string) => c.trim().slice(0, 80))
          .slice(0, 100);
      }

      let cardInterestPlans = currentInfo.cardInterestPlans || [];
      if (body.cardInterestPlans !== undefined) {
        if (!Array.isArray(body.cardInterestPlans)) {
          return res.status(400).json({ success: false, error: 'cardInterestPlans debe ser una lista válida.' });
        }
        cardInterestPlans = body.cardInterestPlans
          .filter((p: any) => p && typeof p === 'object' && typeof p.name === 'string' && p.name.trim())
          .slice(0, 50)
          .map((p: any) => ({
            id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 60) : generateId('plan'),
            name: String(p.name).trim().slice(0, 100),
            surchargePercent: Math.min(200, Math.max(0, Number(p.surchargePercent) || 0)),
            description: typeof p.description === 'string' ? p.description.trim().slice(0, 150) : undefined
          }));
      }

      const validInvoiceTypes: InvoiceType[] = ['FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'TICKET_X', 'REMITO'];
      const pickInvoiceType = (val: unknown, fallback?: InvoiceType): InvoiceType | undefined =>
        typeof val === 'string' && validInvoiceTypes.includes(val as InvoiceType) ? (val as InvoiceType) : fallback;

      const updatedInfo: StoreInfo = {
        storeId,
        name: cleanStr(body.name, currentInfo.name, 120) || currentInfo.name,
        cuit: cleanStr(body.cuit, currentInfo.cuit, 30),
        taxCondition: (cleanStr(body.taxCondition, currentInfo.taxCondition, 60) as StoreInfo['taxCondition']),
        businessType: (cleanStr(body.businessType, currentInfo.businessType, 80) as StoreInfo['businessType']),
        address: cleanStr(body.address, currentInfo.address, 200),
        phone: cleanStr(body.phone, currentInfo.phone, 40),
        email: cleanStr(body.email, currentInfo.email, 120),
        invoicePrefix: cleanStr(body.invoicePrefix, currentInfo.invoicePrefix, 10) || '0001',
        currencySymbol: cleanStr(body.currencySymbol, currentInfo.currencySymbol, 5) || '$',
        defaultTaxRate,
        cashDiscountPercent,
        cardSurchargePercent,
        receiptHeaderMessage: cleanStr(body.receiptHeaderMessage, currentInfo.receiptHeaderMessage || '', 250),
        customCategories,
        cardInterestPlans,
        defaultCounterInvoiceType: pickInvoiceType(body.defaultCounterInvoiceType, currentInfo.defaultCounterInvoiceType),
        defaultCurrentAccountInvoiceType: pickInvoiceType(
          body.defaultCurrentAccountInvoiceType,
          currentInfo.defaultCurrentAccountInvoiceType
        ),
        defaultRespInscriptoInvoiceType: pickInvoiceType(
          body.defaultRespInscriptoInvoiceType,
          currentInfo.defaultRespInscriptoInvoiceType
        ),
        afipPointOfSale: cleanStr(body.afipPointOfSale, currentInfo.afipPointOfSale || '0001', 10) || '0001'
      };

      if (!appState.storeInfos) appState.storeInfos = {};
      appState.storeInfos[storeId] = updatedInfo;

      const storeAccount = (appState.stores || []).find(s => s.id === storeId);
      if (storeAccount) {
        storeAccount.name = updatedInfo.name;
        storeAccount.cuit = updatedInfo.cuit;
        storeAccount.businessType = updatedInfo.businessType;
        storeAccount.address = updatedInfo.address;
        storeAccount.phone = updatedInfo.phone;
        storeAccount.email = updatedInfo.email;
      }

      await persistChange(storeId);
      broadcastToStore(storeId, 'STORE_INFO_UPDATED', updatedInfo);
      return res.json({ success: true, data: updatedInfo });
    } catch (err) {
      next(err);
    }
  });

  // --- USERS (ADMIN ONLY) ---
  app.post('/api/users', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body as Partial<SystemUser>;

      if (!body || !body.username?.trim() || !body.name?.trim()) {
        return res.status(400).json({ success: false, error: 'Nombre y usuario son obligatorios.' });
      }

      const cleanUsername = body.username.trim();
      const existingIndex = body.id
        ? appState.users.findIndex(u => u.id === body.id && u.storeId === storeId)
        : -1;

      if (body.id && existingIndex === -1 && appState.users.some(u => u.id === body.id)) {
        return res.status(403).json({ success: false, error: 'No puede modificar usuarios de otro comercio.' });
      }

      const usernameDuplicate = appState.users.find(
        u => u.storeId === storeId && u.username.toLowerCase() === cleanUsername.toLowerCase() && u.id !== body.id
      );
      if (usernameDuplicate) {
        return res.status(400).json({ success: false, error: 'El nombre de usuario ya existe en este comercio.' });
      }

      const allowedRoles: UserRole[] = ['admin', 'manager', 'cashier'];
      const role: UserRole = allowedRoles.includes(body.role as UserRole) ? (body.role as UserRole) : 'cashier';

      if (existingIndex >= 0) {
        const existing = appState.users[existingIndex];
        const nextActive = body.active ?? existing.active;

        if (existing.role === 'admin' && (!nextActive || role !== 'admin')) {
          const otherActiveAdmins = appState.users.filter(
            u => u.storeId === storeId && u.id !== existing.id && u.role === 'admin' && u.active
          );
          if (otherActiveAdmins.length === 0) {
            return res.status(400).json({
              success: false,
              error: 'El comercio debe mantener al menos un administrador activo.'
            });
          }
        }

        const nextPassword =
          body.password && body.password.trim().length > 0
            ? body.password.trim().length < 6
              ? null
              : await hashPasswordAsync(body.password.trim())
            : existing.password;

        if (!nextPassword) {
          return res.status(400).json({ success: false, error: 'La contraseña debe tener al menos 6 caracteres.' });
        }

        appState.users[existingIndex] = {
          ...existing,
          name: body.name.trim(),
          username: cleanUsername,
          role,
          active: nextActive,
          password: nextPassword
        };
        if (!nextActive) {
          disconnectUserSse(storeId, existing.id);
        }
      } else {
        if (!body.password || body.password.trim().length < 6) {
          return res.status(400).json({ success: false, error: 'La contraseña inicial debe tener al menos 6 caracteres.' });
        }
        const newUser: SystemUser = {
          id: generateId('usr'),
          storeId,
          name: body.name.trim(),
          username: cleanUsername,
          password: await hashPasswordAsync(body.password.trim()),
          role,
          active: body.active ?? true,
          createdAt: new Date().toISOString()
        };
        appState.users.unshift(newUser);
      }

      await persistChange(storeId);
      const storeUsers = appState.users.filter(u => u.storeId === storeId).map(sanitizeUser);
      broadcastToStore(storeId, 'USERS_UPDATED', storeUsers);
      return res.json({ success: true, data: storeUsers });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/users/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;

      if (id === req.auth!.userId) {
        return res.status(400).json({ success: false, error: 'No puede eliminar su propio usuario activo.' });
      }

      const target = appState.users.find(u => u.id === id && u.storeId === storeId);
      if (!target) {
        return res.status(404).json({ success: false, error: 'Usuario no encontrado en este comercio.' });
      }

      if (appState.users.filter(u => u.storeId === storeId).length <= 1) {
        return res.status(400).json({ success: false, error: 'No se puede eliminar el único usuario del comercio.' });
      }

      if (target.role === 'admin') {
        const otherAdmins = appState.users.filter(
          u => u.storeId === storeId && u.id !== id && u.role === 'admin' && u.active
        );
        if (otherAdmins.length === 0) {
          return res.status(400).json({ success: false, error: 'Debe quedar al menos un administrador activo.' });
        }
      }

      appState.users = appState.users.filter(u => !(u.id === id && u.storeId === storeId));
      disconnectUserSse(storeId, id);
      await persistChange(storeId, { users: [id] });

      const storeUsers = appState.users.filter(u => u.storeId === storeId).map(sanitizeUser);
      broadcastToStore(storeId, 'USERS_UPDATED', storeUsers);
      return res.json({ success: true, data: storeUsers });
    } catch (err) {
      next(err);
    }
  });

  // --- SUPPLIERS (ADMIN / MANAGER ONLY) ---
  app.post('/api/suppliers', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body as Partial<Supplier>;

      if (!body || !body.name?.trim()) {
        return res.status(400).json({ success: false, error: 'El nombre del proveedor es obligatorio.' });
      }

      const existingIndex = body.id
        ? appState.suppliers.findIndex(s => s.id === body.id && s.storeId === storeId)
        : -1;

      if (body.id && existingIndex === -1 && appState.suppliers.some(s => s.id === body.id)) {
        return res.status(403).json({ success: false, error: 'Acceso denegado a proveedor de otro comercio.' });
      }

      const supplier: Supplier = {
        id: existingIndex >= 0 ? appState.suppliers[existingIndex].id : generateId('sup'),
        storeId,
        name: body.name.trim(),
        cuit: (body.cuit || '').trim(),
        phone: (body.phone || '').trim(),
        email: (body.email || '').trim(),
        contact: (body.contact || '').trim(),
        notes: (body.notes || '').trim(),
        archived: false
      };

      if (existingIndex >= 0) {
        appState.suppliers[existingIndex] = supplier;
      } else {
        appState.suppliers.unshift(supplier);
      }

      await persistChange(storeId);
      const storeSuppliers = appState.suppliers.filter(s => s.storeId === storeId && !s.archived);
      broadcastToStore(storeId, 'SUPPLIERS_UPDATED', storeSuppliers);
      return res.json({ success: true, supplier, data: storeSuppliers });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/suppliers/:id', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const supplier = appState.suppliers.find(s => s.id === id && s.storeId === storeId && !s.archived);
      if (!supplier) {
        return res.status(404).json({ success: false, error: 'Proveedor no encontrado.' });
      }

      const hasProducts = appState.products.some(p => p.storeId === storeId && p.supplierId === id && !p.archived);
      let deleted: DeletedIdsBatch | undefined;
      if (hasProducts) {
        supplier.archived = true;
        supplier.deletedAt = new Date().toISOString();
      } else {
        appState.suppliers = appState.suppliers.filter(s => !(s.id === id && s.storeId === storeId));
        deleted = { suppliers: [id] };
      }

      await persistChange(storeId, deleted);
      const storeSuppliers = appState.suppliers.filter(s => s.storeId === storeId && !s.archived);
      broadcastToStore(storeId, 'SUPPLIERS_UPDATED', storeSuppliers);
      return res.json({ success: true, data: storeSuppliers });
    } catch (err) {
      next(err);
    }
  });

  // --- PRODUCTS (ADMIN / MANAGER ONLY FOR MUTATIONS) ---
  app.post('/api/products', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body as Partial<Product>;

      if (!body || !body.name?.trim() || !body.code?.trim()) {
        return res.status(400).json({ success: false, error: 'El nombre y el código del producto son obligatorios.' });
      }
      const costPrice = roundCurrency(Number(body.costPrice ?? 0));
      const salePrice = roundCurrency(Number(body.salePrice ?? 0));
      const stock = Number(body.stock ?? 0);
      const minStock = Number(body.minStock ?? 0);

      if (
        !isNonNegativeNumber(costPrice) ||
        !isNonNegativeNumber(salePrice) ||
        !isNonNegativeNumber(stock) ||
        !isNonNegativeNumber(minStock)
      ) {
        return res.status(400).json({
          success: false,
          error: 'Precios y stock deben ser valores numéricos mayores o iguales a 0.'
        });
      }

      const existingIndex = body.id
        ? appState.products.findIndex(p => p.id === body.id && p.storeId === storeId)
        : -1;

      if (body.id && existingIndex === -1 && appState.products.some(p => p.id === body.id)) {
        return res.status(403).json({ success: false, error: 'Acceso denegado a producto de otro comercio.' });
      }

      const cleanCode = body.code.trim();
      const targetId = existingIndex >= 0 ? appState.products[existingIndex].id : '';
      const duplicateCode = appState.products.find(
        p =>
          p.storeId === storeId &&
          !p.archived &&
          p.id !== targetId &&
          p.code.trim().toLowerCase() === cleanCode.toLowerCase()
      );
      if (duplicateCode) {
        return res.status(400).json({
          success: false,
          error: `Ya existe un producto activo con el código/SKU "${cleanCode}" ("${duplicateCode.name}").`
        });
      }

      const product: Product = {
        id: existingIndex >= 0 ? appState.products[existingIndex].id : generateId('prod'),
        storeId,
        code: cleanCode,
        name: body.name.trim(),
        category: (body.category || 'General').trim(),
        supplierId: body.supplierId || '',
        costPrice,
        salePrice,
        stock,
        minStock,
        unit: body.unit || 'un',
        size: body.size || '',
        color: body.color || '',
        brand: body.brand || '',
        description: body.description || '',
        archived: false,
        updatedAt: new Date().toISOString()
      };

      if (existingIndex >= 0) {
        appState.products[existingIndex] = product;
      } else {
        appState.products.unshift(product);
      }

      await persistChange(storeId);
      const storeProducts = appState.products.filter(p => p.storeId === storeId && !p.archived);
      broadcastToStore(storeId, 'PRODUCTS_UPDATED', storeProducts);
      return res.json({ success: true, product, data: storeProducts });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/products/:id/adjust-stock', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const { type, quantity, reason } = req.body || {};

      const prod = appState.products.find(p => p.id === id && p.storeId === storeId && !p.archived);
      if (!prod) {
        return res.status(404).json({ success: false, error: 'Producto no encontrado.' });
      }

      const qty = Number(quantity);
      if (!['in', 'out', 'adjust'].includes(type)) {
        return res.status(400).json({ success: false, error: 'Tipo de ajuste inválido.' });
      }
      if (type === 'adjust' ? !isNonNegativeNumber(qty) : !isPositiveNumber(qty)) {
        return res.status(400).json({ success: false, error: 'Cantidad de ajuste inválida.' });
      }

      const prevStock = prod.stock;
      let newStock = prevStock;
      if (type === 'in') newStock = roundCurrency(prevStock + qty);
      else if (type === 'out') {
        if (qty > prevStock) {
          return res.status(400).json({
            success: false,
            error: `Stock insuficiente para retirar ${qty}. Disponible: ${prevStock}.`
          });
        }
        newStock = roundCurrency(prevStock - qty);
      } else {
        newStock = roundCurrency(qty);
      }

      prod.stock = newStock;
      prod.updatedAt = new Date().toISOString();

      const movement = {
        id: generateId('sm'),
        storeId,
        productId: prod.id,
        productName: prod.name,
        type: type as 'in' | 'out' | 'adjust',
        quantity: qty,
        previousStock: prevStock,
        newStock,
        date: new Date().toISOString(),
        reason:
          (reason || '').trim() ||
          (type === 'in' ? 'Ingreso de mercadería' : type === 'out' ? 'Egreso manual' : 'Ajuste de inventario'),
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      appState.stockMovements.unshift(movement);
      await persistChange(storeId);

      const storeProducts = appState.products.filter(p => p.storeId === storeId && !p.archived);
      const storeMovements = appState.stockMovements.filter(m => m.storeId === storeId).slice(0, 500);
      broadcastToStore(storeId, 'STOCK_ADJUSTED', { products: storeProducts, stockMovements: storeMovements });

      return res.json({
        success: true,
        product: prod,
        movement,
        products: storeProducts,
        stockMovements: storeMovements
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/products/:id', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;

      const prod = appState.products.find(p => p.id === id && p.storeId === storeId && !p.archived);
      if (!prod) {
        return res.status(404).json({ success: false, error: 'Producto no encontrado.' });
      }

      const referencedInHistory =
        appState.sales.some(s => s.storeId === storeId && s.items.some(i => i.productId === id)) ||
        appState.withdrawals.some(w => w.storeId === storeId && w.items.some(i => i.productId === id));

      let deleted: DeletedIdsBatch | undefined;
      if (referencedInHistory) {
        prod.archived = true;
        prod.deletedAt = new Date().toISOString();
      } else {
        appState.products = appState.products.filter(p => !(p.id === id && p.storeId === storeId));
        deleted = { products: [id] };
      }

      await persistChange(storeId, deleted);
      const storeProducts = appState.products.filter(p => p.storeId === storeId && !p.archived);
      broadcastToStore(storeId, 'PRODUCTS_UPDATED', storeProducts);
      return res.json({ success: true, data: storeProducts });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/products/replace', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      if (!Array.isArray(req.body?.products)) {
        return res.status(400).json({ success: false, error: 'Lista de productos inválida.' });
      }

      const now = new Date().toISOString();
      appState.products = appState.products.map(p =>
        p.storeId === storeId && !p.archived ? { ...p, archived: true, deletedAt: now } : p
      );

      const newStoreProducts: Product[] = req.body.products.map((p: Partial<Product>) => ({
        id: generateId('prod'),
        storeId,
        code: (p.code || generateId('sku').slice(0, 12)).trim(),
        name: (p.name || 'Producto').trim(),
        category: (p.category || 'General').trim(),
        supplierId: p.supplierId || '',
        costPrice: roundCurrency(Math.max(0, Number(p.costPrice) || 0)),
        salePrice: roundCurrency(Math.max(0, Number(p.salePrice) || 0)),
        stock: Math.max(0, Number(p.stock) || 0),
        minStock: Math.max(0, Number(p.minStock) || 0),
        unit: p.unit || 'un',
        size: p.size || '',
        color: p.color || '',
        brand: p.brand || '',
        description: p.description || '',
        archived: false,
        updatedAt: now
      }));

      appState.products.unshift(...newStoreProducts);
      await persistChange(storeId);

      const activeStoreProducts = appState.products.filter(p => p.storeId === storeId && !p.archived);
      broadcastToStore(storeId, 'PRODUCTS_UPDATED', activeStoreProducts);
      return res.json({ success: true, data: activeStoreProducts });
    } catch (err) {
      next(err);
    }
  });

  // --- GLOBAL PRICE INCREASE ---
  app.post('/api/suppliers/increase-prices', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const { supplierId, categoryFilter, percentage, applyToCost, applyToSale, recalculateMargin } = req.body || {};
      const pct = Number(percentage);

      if (!Number.isFinite(pct) || pct === 0 || pct <= -100) {
        return res.status(400).json({ success: false, error: 'Ingrese un porcentaje válido.' });
      }

      const factor = 1 + pct / 100;
      let count = 0;
      const now = new Date().toISOString();

      appState.products = appState.products.map(p => {
        if (p.storeId !== storeId || p.archived) return p;

        let match = true;
        if (supplierId && supplierId !== 'ALL' && p.supplierId !== supplierId) match = false;
        if (categoryFilter && categoryFilter !== 'ALL' && p.category !== categoryFilter) match = false;
        if (!match) return p;

        count++;
        let newCost = p.costPrice;
        let newSale = p.salePrice;

        if (applyToCost) newCost = Math.round(p.costPrice * factor);
        if (applyToSale) {
          if (recalculateMargin && applyToCost && p.costPrice > 0) {
            const marginRatio = p.salePrice / p.costPrice;
            newSale = Math.round(newCost * marginRatio);
          } else {
            newSale = Math.round(p.salePrice * factor);
          }
        }

        return { ...p, costPrice: newCost, salePrice: newSale, updatedAt: now };
      });

      const supplierObj = appState.suppliers.find(s => s.id === supplierId && s.storeId === storeId);
      const supplierName = supplierId === 'ALL' ? 'Todos los Proveedores' : supplierObj ? supplierObj.name : 'Proveedor';

      const logEntry = {
        id: generateId('inc'),
        storeId,
        supplierId: supplierId || 'ALL',
        supplierName,
        categoryFilter: categoryFilter || 'ALL',
        percentage: pct,
        applyToCost: !!applyToCost,
        applyToSale: !!applyToSale,
        recalculateMargin: !!recalculateMargin,
        affectedProductsCount: count,
        date: now,
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      appState.priceIncreaseLogs.unshift(logEntry);
      await persistChange(storeId);

      const storeProducts = appState.products.filter(p => p.storeId === storeId && !p.archived);
      const storeLogs = appState.priceIncreaseLogs.filter(l => l.storeId === storeId).slice(0, 200);
      broadcastToStore(storeId, 'PRICES_UPDATED', { products: storeProducts, priceIncreaseLogs: storeLogs });

      const responseBody = { success: true, affectedCount: count, products: storeProducts, priceIncreaseLogs: storeLogs };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  // --- SALES (AUTHORITATIVE SERVER-SIDE PRICING & STOCK ENFORCEMENT — AUD-01) ---
  app.post('/api/sales', requireAuth, async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const storeInfo = appState.storeInfos?.[storeId] || createDefaultStoreInfo({ storeId });
      const rawSale = req.body as Partial<Sale> & { cardSurchargePercent?: number };

      if (!rawSale || !Array.isArray(rawSale.items) || rawSale.items.length === 0) {
        return res.status(400).json({ success: false, error: 'La venta debe contener al menos un artículo.' });
      }

      // 1. Validate EVERY item against authoritative server catalog & check stock (NEVER trust client prices!)
      const requestedQtyByProduct = new Map<string, number>();
      const authoritativeItems: Sale['items'] = [];

      for (const item of rawSale.items) {
        const qty = roundCurrency(Number(item.quantity));
        if (!isPositiveNumber(qty)) {
          return res.status(400).json({ success: false, error: `Cantidad inválida para "${item.productName || item.productId}".` });
        }

        const prod = appState.products.find(p => p.id === item.productId && p.storeId === storeId && !p.archived);
        if (!prod) {
          return res.status(404).json({
            success: false,
            error: `Producto no encontrado o inactivo en el catálogo de este comercio (${item.productName || item.productId}).`
          });
        }

        const cumulativeQty = roundCurrency((requestedQtyByProduct.get(prod.id) || 0) + qty);
        if (prod.stock < cumulativeQty) {
          return res.status(400).json({
            success: false,
            error: `Stock insuficiente para "${prod.name}". Disponible: ${prod.stock}, solicitado: ${cumulativeQty}.`
          });
        }
        requestedQtyByProduct.set(prod.id, cumulativeQty);

        // Always compute from server-side catalog salePrice & costPrice
        const unitPrice = prod.salePrice;
        const costPrice = prod.costPrice;
        authoritativeItems.push({
          productId: prod.id,
          code: prod.code,
          productName: prod.name,
          quantity: qty,
          unitPrice,
          costPrice,
          subtotal: roundCurrency(qty * unitPrice),
          unit: prod.unit
        });
      }

      // 2. Authoritative subtotal, discount, surcharge & total calculation
      const subtotal = roundCurrency(authoritativeItems.reduce((sum, i) => sum + i.subtotal, 0));
      const discount = roundCurrency(Math.max(0, Number(rawSale.discount ?? 0)));

      if (!Number.isFinite(discount) || discount > subtotal) {
        return res.status(400).json({ success: false, error: 'El descuento no puede superar el subtotal de la venta.' });
      }

      // Cashiers are capped on maximum discount percentage to prevent unauthorized price-cutting
      if (req.auth!.role === 'cashier' && discount > 0) {
        const maxCashierPct = Math.max(Number(storeInfo.cashDiscountPercent) || 5, 15);
        const maxAllowedDiscount = roundCurrency((subtotal * maxCashierPct) / 100);
        if (discount > maxAllowedDiscount + 0.05) {
          return res.status(403).json({
            success: false,
            error: `Un cajero solo puede aplicar descuentos de hasta ${maxCashierPct}% ($${maxAllowedDiscount.toLocaleString('es-AR')}). Requiere autorización de Encargado o Administrador.`
          });
        }
      }

      const paymentMethod: PaymentMethod = rawSale.paymentMethod || 'cash';
      const validSubMethods: PaymentMethod[] = ['cash', 'card', 'transfer', 'cheque', 'current_account'];
      let surcharge = 0;

      // Sanitize & strictly validate mixed payment breakdown before surcharge & total math
      let paymentsBreakdown: { method: PaymentMethod; amount: number }[] | undefined;
      if (paymentMethod === 'mixed') {
        if (!Array.isArray(rawSale.paymentsBreakdown) || rawSale.paymentsBreakdown.length === 0) {
          return res.status(400).json({ success: false, error: 'Debe especificar el desglose del cobro mixto.' });
        }
        const seenMethods = new Set<string>();
        const normalizedParts: { method: PaymentMethod; amount: number }[] = [];
        for (const p of rawSale.paymentsBreakdown) {
          const amt = roundCurrency(Number(p?.amount));
          if (!p || !validSubMethods.includes(p.method) || !isPositiveNumber(amt)) {
            return res.status(400).json({
              success: false,
              error: 'Cada medio de pago del cobro mixto debe ser válido y tener un monto estrictamente positivo (> 0).'
            });
          }
          if (seenMethods.has(p.method)) {
            return res.status(400).json({
              success: false,
              error: `Medio de pago duplicado en el desglose mixto (${p.method}).`
            });
          }
          seenMethods.add(p.method);
          normalizedParts.push({ method: p.method, amount: amt });
        }
        paymentsBreakdown = normalizedParts;
      }

      if (paymentMethod === 'card') {
        const reqPct =
          rawSale.cardSurchargePercent !== undefined
            ? Number(rawSale.cardSurchargePercent)
            : Number(rawSale.surcharge) > 0 && subtotal > 0
            ? (Number(rawSale.surcharge) / subtotal) * 100
            : 0;
        const safePct = Number.isFinite(reqPct) && reqPct >= 0 && reqPct <= 200 ? reqPct : 0;
        surcharge = Math.round((subtotal * safePct) / 100);
      } else if (paymentMethod === 'mixed' && paymentsBreakdown) {
        const cardEntry = paymentsBreakdown.find(p => p.method === 'card');
        if (cardEntry && cardEntry.amount > 0 && Number(rawSale.surcharge) > 0) {
          const reqSurcharge = roundCurrency(Number(rawSale.surcharge));
          if (reqSurcharge >= 0 && reqSurcharge <= cardEntry.amount && reqSurcharge <= subtotal * 2) {
            surcharge = reqSurcharge;
          }
        }
      }

      const totalAmount = roundCurrency(Math.max(0, subtotal - discount + surcharge));

      // Validate customer belongs to this store if provided
      let customer: Customer | undefined;
      if (rawSale.customerId) {
        customer = appState.customers.find(c => c.id === rawSale.customerId && c.storeId === storeId && !c.archived);
        if (!customer) {
          return res.status(404).json({ success: false, error: 'El cliente seleccionado no pertenece a este comercio.' });
        }
      }

      // Validate payment breakdown sums to authoritative totalAmount
      let cashPortion = 0;
      let ccPortion = 0;
      if (paymentMethod === 'mixed' && paymentsBreakdown) {
        const sumParts = roundCurrency(paymentsBreakdown.reduce((acc, p) => acc + p.amount, 0));
        if (Math.abs(sumParts - totalAmount) > 0.05) {
          return res.status(400).json({
            success: false,
            error: `La suma del cobro mixto ($${sumParts.toLocaleString('es-AR')}) no coincide con el total calculado ($${totalAmount.toLocaleString('es-AR')}).`
          });
        }
        cashPortion = paymentsBreakdown.find(p => p.method === 'cash')?.amount || 0;
        ccPortion = paymentsBreakdown.find(p => p.method === 'current_account')?.amount || 0;
        if (ccPortion > 0 && !customer) {
          return res.status(400).json({ success: false, error: 'Se requiere un cliente registrado para cobro en Cuenta Corriente.' });
        }
      } else if (paymentMethod === 'current_account') {
        if (!customer) {
          return res.status(400).json({ success: false, error: 'Se requiere un cliente registrado para vender a Cuenta Corriente.' });
        }
        ccPortion = totalAmount;
      } else if (paymentMethod === 'cash') {
        cashPortion = totalAmount;
      }

      // Enforce open cash register whenever cash enters the drawer (prevents unrecorded cash discrepancies)
      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (cashPortion > 0 && !openCash) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de registrar ventas en efectivo.'
        });
      }

      // Enforce customer creditLimit on backend for cashiers (Admin/Manager may override)
      if (
        ccPortion > 0 &&
        customer &&
        req.auth!.role === 'cashier' &&
        customer.creditLimit > 0 &&
        roundCurrency(customer.currentBalance + ccPortion) > customer.creditLimit + 0.01
      ) {
        return res.status(403).json({
          success: false,
          error: `La venta supera el límite de crédito de "${customer.name}" ($${customer.creditLimit.toLocaleString('es-AR')}). Requiere autorización de Encargado o Administrador.`
        });
      }

      const now = new Date().toISOString();
      const invoiceNumber = nextInvoiceNumber(storeId);

      const sale: Sale = {
        id: generateId('sale'),
        storeId,
        invoiceNumber,
        invoiceType: rawSale.invoiceType || 'TICKET_X',
        isFiscalAuthorized: false,
        customerCuitDni: rawSale.customerCuitDni || customer?.dniCuit || '20-00000000-0',
        customerTaxCondition: rawSale.customerTaxCondition || 'Consumidor Final / General',
        date: now,
        customerId: customer?.id,
        customerName: customer?.name || rawSale.customerName || 'Consumidor Final',
        items: authoritativeItems,
        subtotal,
        discount,
        surcharge,
        cardBankName: rawSale.cardBankName,
        totalAmount,
        paymentMethod,
        paymentsBreakdown,
        notes: (rawSale.notes || '').trim(),
        status: 'completed',
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      // Deduct stock & record movements
      sale.items.forEach(item => {
        const prod = appState.products.find(p => p.id === item.productId && p.storeId === storeId && !p.archived)!;
        const prev = prod.stock;
        prod.stock = roundCurrency(Math.max(0, prod.stock - item.quantity));
        prod.updatedAt = now;

        appState.stockMovements.unshift({
          id: generateId('sm'),
          storeId,
          productId: prod.id,
          productName: prod.name,
          type: 'sale',
          quantity: item.quantity,
          previousStock: prev,
          newStock: prod.stock,
          date: now,
          reason: `Venta ${sale.invoiceNumber}`,
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      });

      appState.sales.unshift(sale);

      const applyCurrentAccount = (ccAmount: number, suffix: string) => {
        if (!customer || ccAmount <= 0) return;
        customer.currentBalance = roundCurrency(customer.currentBalance + ccAmount);
        customer.updatedAt = now;
        appState.customerTransactions.unshift({
          id: generateId('tx'),
          storeId,
          customerId: customer.id,
          type: 'sale',
          amount: ccAmount,
          balanceAfter: customer.currentBalance,
          date: now,
          description: `Venta ${sale.invoiceNumber} a Cuenta Corriente${suffix}`,
          saleId: sale.id,
          paymentMethod: 'current_account',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      };

      const applyCashIncome = (cashAmount: number, suffix: string) => {
        if (!openCash || cashAmount <= 0) return;
        openCash.cashSales = roundCurrency(openCash.cashSales + cashAmount);
        openCash.expectedTotal = roundCurrency(openCash.expectedTotal + cashAmount);
        openCash.movements.unshift({
          id: generateId('mov'),
          type: 'in',
          amount: cashAmount,
          description: `Venta ${sale.invoiceNumber} (Efectivo${suffix})`,
          category: 'sale',
          date: now,
          paymentMethod: 'cash',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      };

      if (sale.paymentsBreakdown && sale.paymentsBreakdown.length > 0) {
        const cashEntry = sale.paymentsBreakdown.find(p => p.method === 'cash');
        const ccEntry = sale.paymentsBreakdown.find(p => p.method === 'current_account');
        if (ccEntry) applyCurrentAccount(roundCurrency(ccEntry.amount), ' (Pago Mixto)');
        if (cashEntry) applyCashIncome(roundCurrency(cashEntry.amount), ' - Pago Mixto');
      } else {
        if (sale.paymentMethod === 'current_account') applyCurrentAccount(sale.totalAmount, '');
        if (sale.paymentMethod === 'cash') applyCashIncome(sale.totalAmount, '');
      }

      await persistChange(storeId);

      const scopedDelta = {
        sale,
        products: appState.products.filter(p => p.storeId === storeId && !p.archived),
        customers: appState.customers.filter(c => c.storeId === storeId && !c.archived),
        customerTransactions: appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500),
        cashRegisters: appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60),
        stockMovements: appState.stockMovements.filter(sm => sm.storeId === storeId).slice(0, 500)
      };

      broadcastToStore(storeId, 'SALE_COMPLETED', scopedDelta);
      const responseBody = { success: true, ...scopedDelta };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  // --- DEDICATED CUSTOMER ACCOUNT SERVICE INVOICING (ADMIN / MANAGER ONLY — replaces skipStockDeduction!) ---
  app.post('/api/customers/:id/invoice', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const { amount, concept, invoiceType, paymentMethod } = req.body || {};

      const amt = roundCurrency(Number(amount));
      if (!isPositiveNumber(amt)) {
        return res.status(400).json({ success: false, error: 'Ingrese un monto positivo válido para facturar.' });
      }

      const customer = appState.customers.find(c => c.id === id && c.storeId === storeId && !c.archived);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Cliente no encontrado en este comercio.' });
      }

      const now = new Date().toISOString();
      const invType: InvoiceType = invoiceType || 'FACTURA_B';
      const method: PaymentMethod = paymentMethod || 'current_account';
      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (method === 'cash' && !openCash) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de cobrar en efectivo.'
        });
      }
      const cleanConcept = String(concept || '').trim() || 'Facturación de saldo en cuenta corriente';
      const invoiceNumber = nextInvoiceNumber(storeId);

      const sale: Sale = {
        id: generateId('sale-svc'),
        storeId,
        invoiceNumber,
        invoiceType: invType,
        isFiscalAuthorized: false,
        customerCuitDni: customer.dniCuit || '20-00000000-0',
        customerTaxCondition: invType === 'FACTURA_A' ? 'Responsable Inscripto' : 'Consumidor Final / General',
        date: now,
        customerId: customer.id,
        customerName: customer.name,
        items: [
          {
            productId: generateId('svc'),
            code: 'SERV-01',
            productName: cleanConcept,
            quantity: 1,
            unitPrice: amt,
            costPrice: 0,
            subtotal: amt,
            unit: 'serv'
          }
        ],
        subtotal: amt,
        discount: 0,
        surcharge: 0,
        totalAmount: amt,
        paymentMethod: method,
        notes: `Facturado desde Cuentas Corrientes (${cleanConcept})`,
        status: 'completed',
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      appState.sales.unshift(sale);

      if (method === 'current_account') {
        customer.currentBalance = roundCurrency(customer.currentBalance + amt);
        customer.updatedAt = now;
        appState.customerTransactions.unshift({
          id: generateId('tx'),
          storeId,
          customerId: customer.id,
          type: 'sale',
          amount: amt,
          balanceAfter: customer.currentBalance,
          date: now,
          description: `Comprobante ${sale.invoiceNumber} — ${cleanConcept}`,
          saleId: sale.id,
          paymentMethod: 'current_account',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      } else if (method === 'cash' && openCash) {
        openCash.cashSales = roundCurrency(openCash.cashSales + amt);
        openCash.expectedTotal = roundCurrency(openCash.expectedTotal + amt);
        openCash.movements.unshift({
          id: generateId('mov'),
          type: 'in',
          amount: amt,
          description: `Facturación Servicio ${sale.invoiceNumber} (${customer.name})`,
          category: 'sale',
          date: now,
          paymentMethod: 'cash',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      }

      await persistChange(storeId);

      const scopedDelta = {
        sale,
        products: appState.products.filter(p => p.storeId === storeId && !p.archived),
        customers: appState.customers.filter(c => c.storeId === storeId && !c.archived),
        customerTransactions: appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500),
        cashRegisters: appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60),
        stockMovements: appState.stockMovements.filter(sm => sm.storeId === storeId).slice(0, 500)
      };

      broadcastToStore(storeId, 'SALE_COMPLETED', scopedDelta);
      const responseBody = { success: true, ...scopedDelta };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  // --- CANCEL SALE / CREDIT NOTE (ADMIN / MANAGER) ---
  app.post('/api/sales/:id/cancel', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const reason = String(req.body?.reason || '').trim() || 'Anulación administrativa';

      const sale = appState.sales.find(s => s.id === id && s.storeId === storeId);
      if (!sale) {
        return res.status(404).json({ success: false, error: 'Venta no encontrada.' });
      }
      if (sale.status === 'cancelled') {
        return res.status(400).json({ success: false, error: 'Esta venta ya fue anulada.' });
      }

      const now = new Date().toISOString();
      const isPaymentReceipt = sale.id.startsWith('sale-pay-');
      const isWithdrawalBilling = sale.id.startsWith('sale-wb-');

      // Pre-validate linked cheque & open cash register BEFORE mutating any state (RT-06)
      let deletedBatch: DeletedIdsBatch | undefined;
      if (isPaymentReceipt && sale.linkedChequeId) {
        const linkedCheque = appState.cheques.find(c => c.id === sale.linkedChequeId && c.storeId === storeId);
        if (linkedCheque && (linkedCheque.status === 'cashed' || linkedCheque.status === 'rejected')) {
          return res.status(400).json({
            success: false,
            error: `No se puede anular este recibo porque el cheque asociado N° ${linkedCheque.number} ya se encuentra en estado "${linkedCheque.status === 'cashed' ? 'Cobrado' : 'Rechazado'}".`
          });
        }
        if (linkedCheque) {
          deletedBatch = { cheques: [linkedCheque.id] };
        }
      }

      const cashAmount =
        sale.paymentsBreakdown && sale.paymentsBreakdown.length > 0
          ? roundCurrency(sale.paymentsBreakdown.find(p => p.method === 'cash')?.amount || 0)
          : sale.paymentMethod === 'cash'
          ? sale.totalAmount
          : 0;

      const openCashForCancel = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (cashAmount > 0 && !openCashForCancel) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de anular una operación en efectivo.'
        });
      }

      sale.status = 'cancelled';
      sale.cancelledAt = now;
      sale.cancelledBy = req.auth!.name;
      sale.cancellationReason = reason;

      if (deletedBatch?.cheques?.length) {
        appState.cheques = appState.cheques.filter(
          c => !(c.storeId === storeId && deletedBatch!.cheques!.includes(c.id))
        );
      }

      if (isWithdrawalBilling) {
        // Revert linked withdrawals back to pending without double-restoring stock (goods remain with customer until returned)
        appState.withdrawals.forEach(w => {
          if (w.storeId === storeId && w.billedSaleId === sale.id) {
            w.status = 'pending';
            w.billedSaleId = undefined;
          }
        });
      } else if (!isPaymentReceipt) {
        // Normal POS sale: restore stock & record stock movement
        sale.items.forEach(item => {
          const prod = appState.products.find(p => p.id === item.productId && p.storeId === storeId);
          if (prod) {
            const prev = prod.stock;
            prod.stock = roundCurrency(prod.stock + item.quantity);
            prod.updatedAt = now;
            appState.stockMovements.unshift({
              id: generateId('sm'),
              storeId,
              productId: prod.id,
              productName: prod.name,
              type: 'cancellation',
              quantity: item.quantity,
              previousStock: prev,
              newStock: prod.stock,
              date: now,
              reason: `Anulación ${sale.invoiceNumber}: ${reason}`,
              createdByUserId: req.auth!.userId,
              createdByUserName: req.auth!.name
            });
          }
        });
      }

      if (isPaymentReceipt && sale.customerId) {
        // Cancelling a customer payment receipt MUST restore the customer's debt!
        const customer = appState.customers.find(c => c.id === sale.customerId && c.storeId === storeId);
        if (customer) {
          customer.currentBalance = roundCurrency(customer.currentBalance + sale.totalAmount);
          customer.updatedAt = now;
          appState.customerTransactions.unshift({
            id: generateId('tx'),
            storeId,
            customerId: customer.id,
            type: 'adjustment',
            amount: sale.totalAmount,
            balanceAfter: customer.currentBalance,
            date: now,
            description: `Anulación Recibo de Cobro ${sale.invoiceNumber} — Deuda restaurada (${reason})`,
            saleId: sale.id,
            createdByUserId: req.auth!.userId,
            createdByUserName: req.auth!.name
          });
        }
      } else {
        const ccAmount =
          sale.paymentsBreakdown && sale.paymentsBreakdown.length > 0
            ? roundCurrency(sale.paymentsBreakdown.find(p => p.method === 'current_account')?.amount || 0)
            : sale.paymentMethod === 'current_account'
            ? sale.totalAmount
            : 0;

        if (ccAmount > 0 && sale.customerId) {
          const customer = appState.customers.find(c => c.id === sale.customerId && c.storeId === storeId);
          if (customer) {
            customer.currentBalance = roundCurrency(customer.currentBalance - ccAmount);
            customer.updatedAt = now;
            appState.customerTransactions.unshift({
              id: generateId('tx'),
              storeId,
              customerId: customer.id,
              type: 'cancellation',
              amount: ccAmount,
              balanceAfter: customer.currentBalance,
              date: now,
              description: `Nota de Crédito / Anulación ${sale.invoiceNumber} (${reason})`,
              saleId: sale.id,
              createdByUserId: req.auth!.userId,
              createdByUserName: req.auth!.name
            });
          }
        }
      }

      if (cashAmount > 0 && openCashForCancel) {
        openCashForCancel.cashExpenses = roundCurrency(openCashForCancel.cashExpenses + cashAmount);
        openCashForCancel.expectedTotal = roundCurrency(openCashForCancel.expectedTotal - cashAmount);
        openCashForCancel.movements.unshift({
          id: generateId('mov'),
          type: 'out',
          amount: cashAmount,
          description: `Devolución Efectivo Anulación ${sale.invoiceNumber} (${reason})`,
          category: 'cancellation',
          date: now,
          paymentMethod: 'cash',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      }

      await persistChange(storeId, deletedBatch);

      const scopedState = getStoreScopedState(storeId);
      broadcastToStore(storeId, 'FULL_SYNC', scopedState);
      return res.json({ success: true, sale, data: scopedState });
    } catch (err) {
      next(err);
    }
  });

  // --- CUSTOMERS (RBAC: Cashiers can edit contacts/create with 0 debt; ONLY admin/manager can alter balance/creditLimit!) ---
  app.post('/api/customers', requireAuth, async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body as Partial<Customer>;
      const canModifyFinancials = req.auth!.role === 'admin' || req.auth!.role === 'manager';

      if (!body || !body.name?.trim()) {
        return res.status(400).json({ success: false, error: 'El nombre del cliente es obligatorio.' });
      }

      const existingIndex = body.id
        ? appState.customers.findIndex(c => c.id === body.id && c.storeId === storeId)
        : -1;

      if (body.id && existingIndex === -1 && appState.customers.some(c => c.id === body.id)) {
        return res.status(403).json({ success: false, error: 'Acceso denegado a cliente de otro comercio.' });
      }

      const now = new Date().toISOString();
      const existingCustomer = existingIndex >= 0 ? appState.customers[existingIndex] : null;

      const requestedBalance = roundCurrency(Number(body.currentBalance ?? (existingCustomer ? existingCustomer.currentBalance : 0)));
      const requestedCreditLimit = roundCurrency(Number(body.creditLimit ?? (existingCustomer ? existingCustomer.creditLimit : 100000)));

      if (!isNonNegativeNumber(requestedCreditLimit) || !Number.isFinite(requestedBalance)) {
        return res.status(400).json({ success: false, error: 'Límite de crédito o saldo inválido.' });
      }

      // Enforce strict RBAC on financial fields (AUD-02)
      if (!canModifyFinancials) {
        if (existingCustomer) {
          if (Math.abs(requestedBalance - existingCustomer.currentBalance) > 0.001) {
            return res.status(403).json({
              success: false,
              error: 'Solo un Administrador o Encargado puede ajustar manualmente el saldo de deuda de un cliente.'
            });
          }
          if (Math.abs(requestedCreditLimit - existingCustomer.creditLimit) > 0.001) {
            return res.status(403).json({
              success: false,
              error: 'Solo un Administrador o Encargado puede modificar el límite de crédito.'
            });
          }
        } else if (Math.abs(requestedBalance) > 0.001) {
          return res.status(403).json({
            success: false,
            error: 'Un cajero solo puede crear clientes con saldo inicial en $0.'
          });
        }
      }

      const customer: Customer = {
        id: existingCustomer ? existingCustomer.id : generateId('cust'),
        storeId,
        name: body.name.trim(),
        dniCuit: (body.dniCuit || '').trim(),
        phone: (body.phone || '').trim(),
        email: (body.email || '').trim(),
        address: (body.address || '').trim(),
        creditLimit: requestedCreditLimit,
        currentBalance: requestedBalance,
        notes: (body.notes || '').trim(),
        archived: false,
        updatedAt: now
      };

      if (existingCustomer) {
        const diff = roundCurrency(requestedBalance - existingCustomer.currentBalance);
        if (Math.abs(diff) > 0.001) {
          appState.customerTransactions.unshift({
            id: generateId('tx-adj'),
            storeId,
            customerId: customer.id,
            type: 'adjustment',
            amount: diff,
            balanceAfter: requestedBalance,
            date: now,
            description: `Ajuste Manual de Saldo (${diff > 0 ? 'Aumento Deuda +' : 'Reducción Deuda -'}$${Math.abs(diff).toLocaleString('es-AR')})${customer.notes ? ' - ' + customer.notes : ''}`,
            createdByUserId: req.auth!.userId,
            createdByUserName: req.auth!.name
          });
        }
        appState.customers[existingIndex] = customer;
      } else {
        appState.customers.unshift(customer);
      }

      await persistChange(storeId);
      const storeCustomers = appState.customers.filter(c => c.storeId === storeId && !c.archived);
      const storeTxs = appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500);
      broadcastToStore(storeId, 'CUSTOMERS_UPDATED', { customers: storeCustomers, customerTransactions: storeTxs });
      return res.json({ success: true, customer, customers: storeCustomers, customerTransactions: storeTxs });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/customers/:id', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const customer = appState.customers.find(c => c.id === id && c.storeId === storeId && !c.archived);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Cliente no encontrado.' });
      }

      if (Math.abs(customer.currentBalance) > 0.01) {
        return res.status(400).json({
          success: false,
          error: `No se puede eliminar un cliente con saldo pendiente ($${customer.currentBalance.toLocaleString('es-AR')}). Salde la cuenta primero.`
        });
      }

      const hasPendingWithdrawals = appState.withdrawals.some(
        w => w.storeId === storeId && w.customerId === id && w.status === 'pending'
      );
      if (hasPendingWithdrawals) {
        return res.status(400).json({
          success: false,
          error: 'El cliente tiene remitos pendientes de facturar. Liquide o devuelva los remitos primero.'
        });
      }

      const hasHistory =
        appState.customerTransactions.some(t => t.storeId === storeId && t.customerId === id) ||
        appState.sales.some(s => s.storeId === storeId && s.customerId === id);

      let deleted: DeletedIdsBatch | undefined;
      if (hasHistory) {
        customer.archived = true;
        customer.deletedAt = new Date().toISOString();
      } else {
        appState.customers = appState.customers.filter(c => !(c.id === id && c.storeId === storeId));
        deleted = { customers: [id] };
      }

      await persistChange(storeId, deleted);
      const storeCustomers = appState.customers.filter(c => c.storeId === storeId && !c.archived);
      broadcastToStore(storeId, 'CUSTOMERS_UPDATED', { customers: storeCustomers });
      return res.json({ success: true, data: storeCustomers });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/customers/payment', requireAuth, async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const { customerId, amount, paymentMethod, notes, receiptNumber, emitReceiptSale, invoiceType, chequeData } =
        req.body || {};
      const amt = roundCurrency(Number(amount));

      if (!customerId || !isPositiveNumber(amt)) {
        return res.status(400).json({ success: false, error: 'Cliente y monto positivo son obligatorios.' });
      }

      const customer = appState.customers.find(c => c.id === customerId && c.storeId === storeId && !c.archived);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Cliente no encontrado en este comercio.' });
      }

      const method = paymentMethod || 'cash';
      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (method === 'cash' && !openCash) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de registrar cobros en efectivo.'
        });
      }

      // Validate atomic cheque data before mutating anything
      let createdCheque: Cheque | undefined;
      const now = new Date().toISOString();
      if (method === 'cheque' && chequeData && typeof chequeData === 'object') {
        const chqNumber = String(chequeData.number || '').trim();
        const chqBank = String(chequeData.bank || '').trim();
        if (!chqNumber || !chqBank) {
          return res.status(400).json({
            success: false,
            error: 'Para registrar pago con cheque debe ingresar Número de Cheque y Banco Emisor.'
          });
        }
        createdCheque = {
          id: generateId('chq'),
          storeId,
          number: chqNumber,
          bank: chqBank,
          issuerName: String(chequeData.issuerName || customer.name).trim(),
          issuerCuit: String(chequeData.issuerCuit || customer.dniCuit || '').trim(),
          customerId: customer.id,
          customerName: customer.name,
          amount: amt,
          issueDate: chequeData.issueDate || now.slice(0, 10),
          dueDate: chequeData.dueDate || now.slice(0, 10),
          status: 'in_wallet',
          notes: String(chequeData.notes || `Recibido de ${customer.name}`).trim(),
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        };
      }

      customer.currentBalance = roundCurrency(customer.currentBalance - amt);
      customer.updatedAt = now;

      if (createdCheque) {
        appState.cheques.unshift(createdCheque);
      }

      const recNum = receiptNumber || `REC-${Date.now().toString().slice(-6)}`;

      let receiptSale: Sale | undefined;
      if (emitReceiptSale) {
        const invNum = nextInvoiceNumber(storeId);
        receiptSale = {
          id: generateId('sale-pay'),
          storeId,
          invoiceNumber: invNum,
          invoiceType: invoiceType || 'TICKET_X',
          isFiscalAuthorized: false,
          customerCuitDni: customer.dniCuit || '20-00000000-0',
          customerTaxCondition: invoiceType === 'FACTURA_A' ? 'Responsable Inscripto' : 'Consumidor Final / General',
          date: now,
          customerId: customer.id,
          customerName: customer.name,
          items: [
            {
              productId: generateId('pay-item'),
              code: 'REC-01',
              productName: `Cobro / Entrega a Cuenta (${customer.name})`,
              quantity: 1,
              unitPrice: amt,
              costPrice: 0,
              subtotal: amt,
              unit: 'serv'
            }
          ],
          subtotal: amt,
          discount: 0,
          surcharge: 0,
          totalAmount: amt,
          paymentMethod: method,
          notes: `Recibo de Cobranza Cta Cte${notes ? ': ' + notes : ''}`,
          status: 'completed',
          linkedChequeId: createdCheque?.id,
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        };
        appState.sales.unshift(receiptSale);
      }

      const transaction = {
        id: generateId('tx'),
        storeId,
        customerId: customer.id,
        type: 'payment' as const,
        amount: amt,
        balanceAfter: customer.currentBalance,
        date: now,
        description: `Cobro Cuenta Corriente (${method})${notes ? ' - ' + notes : ''}`,
        receiptNumber: receiptSale ? receiptSale.invoiceNumber : recNum,
        saleId: receiptSale?.id,
        paymentMethod: method,
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      appState.customerTransactions.unshift(transaction);

      if (method === 'cash' && openCash) {
        openCash.accountPayments = roundCurrency(openCash.accountPayments + amt);
        openCash.expectedTotal = roundCurrency(openCash.expectedTotal + amt);
        openCash.movements.unshift({
          id: generateId('mov'),
          type: 'in',
          amount: amt,
          description: `Cobro Cta. Cte. ${customer.name}`,
          category: 'customer_payment',
          date: now,
          paymentMethod: 'cash',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      }

      await persistChange(storeId);

      const scopedDelta = {
        customer,
        transaction,
        receiptSale,
        cheque: createdCheque,
        cheques: appState.cheques.filter(c => c.storeId === storeId),
        customers: appState.customers.filter(c => c.storeId === storeId && !c.archived),
        customerTransactions: appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500),
        cashRegisters: appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60),
        sales: appState.sales.filter(s => s.storeId === storeId).slice(0, 500)
      };

      broadcastToStore(storeId, 'CUSTOMER_PAYMENT', scopedDelta);
      const responseBody = { success: true, ...scopedDelta };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  // --- WITHDRAWALS (AUTHORITATIVE SERVER PRICING) ---
  app.post('/api/withdrawals', requireAuth, async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const raw = req.body as Partial<CustomerWithdrawal>;

      if (!raw || !raw.customerId || !Array.isArray(raw.items) || raw.items.length === 0) {
        return res.status(400).json({ success: false, error: 'Cliente y al menos un producto son obligatorios.' });
      }

      const customer = appState.customers.find(c => c.id === raw.customerId && c.storeId === storeId && !c.archived);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Cliente no encontrado en este comercio.' });
      }

      const normalizedItems: CustomerWithdrawal['items'] = [];
      const qtyByProduct = new Map<string, number>();

      for (const item of raw.items) {
        const qty = roundCurrency(Number(item.quantity));
        if (!isPositiveNumber(qty)) {
          return res.status(400).json({ success: false, error: 'Las cantidades retiradas deben ser mayores a 0.' });
        }
        const prod = appState.products.find(p => p.id === item.productId && p.storeId === storeId && !p.archived);
        if (!prod) {
          return res.status(404).json({ success: false, error: `Producto no encontrado (${item.productName || item.productId}).` });
        }
        const cumulative = roundCurrency((qtyByProduct.get(prod.id) || 0) + qty);
        if (prod.stock < cumulative) {
          return res.status(400).json({
            success: false,
            error: `Stock insuficiente para "${prod.name}". Disponible: ${prod.stock}.`
          });
        }
        qtyByProduct.set(prod.id, cumulative);

        // Always use authoritative catalog salePrice
        normalizedItems.push({
          productId: prod.id,
          productCode: prod.code,
          productName: prod.name,
          quantity: qty,
          unitPrice: prod.salePrice,
          totalPrice: roundCurrency(qty * prod.salePrice),
          unit: prod.unit
        });
      }

      const now = new Date().toISOString();
      const withdrawalNumber = nextWithdrawalNumber(storeId);
      const totalAmount = roundCurrency(normalizedItems.reduce((acc, i) => acc + i.totalPrice, 0));

      const withdrawal: CustomerWithdrawal = {
        id: generateId('with'),
        storeId,
        withdrawalNumber,
        customerId: customer.id,
        customerName: customer.name,
        date: now,
        items: normalizedItems,
        totalAmount,
        status: 'pending',
        notes: (raw.notes || '').trim(),
        authorizedBy: (raw.authorizedBy || '').trim() || req.auth!.name,
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      withdrawal.items.forEach(item => {
        const prod = appState.products.find(p => p.id === item.productId && p.storeId === storeId && !p.archived)!;
        const prev = prod.stock;
        prod.stock = roundCurrency(Math.max(0, prod.stock - item.quantity));
        prod.updatedAt = now;
        appState.stockMovements.unshift({
          id: generateId('sm'),
          storeId,
          productId: prod.id,
          productName: prod.name,
          type: 'withdrawal',
          quantity: item.quantity,
          previousStock: prev,
          newStock: prod.stock,
          date: now,
          reason: `Retiro de cliente ${withdrawal.customerName} (${withdrawal.withdrawalNumber})`,
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      });

      appState.withdrawals.unshift(withdrawal);
      await persistChange(storeId);

      const scopedDelta = {
        withdrawal,
        withdrawals: appState.withdrawals.filter(w => w.storeId === storeId).slice(0, 300),
        products: appState.products.filter(p => p.storeId === storeId && !p.archived),
        stockMovements: appState.stockMovements.filter(sm => sm.storeId === storeId).slice(0, 500)
      };

      broadcastToStore(storeId, 'WITHDRAWAL_REGISTERED', scopedDelta);
      const responseBody = { success: true, ...scopedDelta };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/withdrawals/bill', requireAuth, async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const { withdrawalIds, invoiceType, paymentMethod } = req.body || {};
      if (!Array.isArray(withdrawalIds) || withdrawalIds.length === 0) {
        return res.status(400).json({ success: false, error: 'Debe seleccionar al menos un remito pendiente.' });
      }

      const targets = appState.withdrawals.filter(
        w => w.storeId === storeId && withdrawalIds.includes(w.id) && w.status === 'pending'
      );
      if (targets.length === 0) {
        return res.status(404).json({ success: false, error: 'No se encontraron remitos pendientes válidos para facturar.' });
      }

      const now = new Date().toISOString();
      const createdSales: Sale[] = [];
      const method = paymentMethod || 'current_account';
      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (method === 'cash' && !openCash) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de facturar remitos en efectivo.'
        });
      }

      const byCustomer = new Map<string, CustomerWithdrawal[]>();
      targets.forEach(w => {
        const list = byCustomer.get(w.customerId) || [];
        list.push(w);
        byCustomer.set(w.customerId, list);
      });

      // Pre-validate credit limits for cashiers before mutating state
      if (method === 'current_account' && req.auth!.role === 'cashier') {
        for (const [customerId, custWithdrawals] of byCustomer.entries()) {
          const customer = appState.customers.find(c => c.id === customerId && c.storeId === storeId);
          const totalForCust = roundCurrency(custWithdrawals.reduce((sum, w) => sum + w.totalAmount, 0));
          if (
            customer &&
            customer.creditLimit > 0 &&
            roundCurrency(customer.currentBalance + totalForCust) > customer.creditLimit + 0.01
          ) {
            return res.status(403).json({
              success: false,
              error: `Facturar estos remitos supera el límite de crédito de "${customer.name}". Requiere autorización de Encargado o Administrador.`
            });
          }
        }
      }

      for (const [customerId, custWithdrawals] of byCustomer.entries()) {
        const customer = appState.customers.find(c => c.id === customerId && c.storeId === storeId);
        const mergedItems = custWithdrawals.flatMap(w =>
          w.items.map(it => {
            const prod = appState.products.find(p => p.id === it.productId && p.storeId === storeId);
            return {
              productId: it.productId,
              code: it.productCode,
              productName: it.productName,
              quantity: it.quantity,
              unitPrice: it.unitPrice,
              costPrice: prod?.costPrice ?? 0,
              subtotal: it.totalPrice,
              unit: it.unit || prod?.unit || 'un'
            };
          })
        );

        const totalAmount = roundCurrency(mergedItems.reduce((sum, i) => sum + i.subtotal, 0));
        const withdrawalNumbers = custWithdrawals.map(w => w.withdrawalNumber).join(', ');
        const invoiceNumber = nextInvoiceNumber(storeId);

        const sale: Sale = {
          id: generateId('sale-wb'),
          storeId,
          invoiceNumber,
          invoiceType: invoiceType || 'FACTURA_B',
          isFiscalAuthorized: false,
          customerCuitDni: customer?.dniCuit || '20-00000000-0',
          customerTaxCondition: invoiceType === 'FACTURA_A' ? 'Responsable Inscripto' : 'Consumidor Final / General',
          date: now,
          customerId: customer?.id || customerId,
          customerName: customer?.name || custWithdrawals[0].customerName,
          items: mergedItems,
          subtotal: totalAmount,
          discount: 0,
          surcharge: 0,
          totalAmount,
          paymentMethod: method,
          notes: `Facturación unificada de Remitos: ${withdrawalNumbers}`,
          status: 'completed',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        };

        appState.sales.unshift(sale);
        createdSales.push(sale);

        custWithdrawals.forEach(w => {
          w.status = 'billed';
          w.billedSaleId = sale.id;
        });

        if (method === 'current_account' && customer) {
          customer.currentBalance = roundCurrency(customer.currentBalance + totalAmount);
          customer.updatedAt = now;
          appState.customerTransactions.unshift({
            id: generateId('tx'),
            storeId,
            customerId: customer.id,
            type: 'withdrawal_billing',
            amount: totalAmount,
            balanceAfter: customer.currentBalance,
            date: now,
            description: `Facturación Remitos (${withdrawalNumbers}) — Comp. ${sale.invoiceNumber}`,
            saleId: sale.id,
            withdrawalId: custWithdrawals[0].id,
            paymentMethod: 'current_account',
            createdByUserId: req.auth!.userId,
            createdByUserName: req.auth!.name
          });
        } else if (method === 'cash') {
          const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
          if (openCash) {
            openCash.cashSales = roundCurrency(openCash.cashSales + totalAmount);
            openCash.expectedTotal = roundCurrency(openCash.expectedTotal + totalAmount);
            openCash.movements.unshift({
              id: generateId('mov'),
              type: 'in',
              amount: totalAmount,
              description: `Facturación Remitos (${withdrawalNumbers}) - Efectivo`,
              category: 'sale',
              date: now,
              paymentMethod: 'cash',
              createdByUserId: req.auth!.userId,
              createdByUserName: req.auth!.name
            });
          }
        }
      }

      await persistChange(storeId);

      const scopedState = getStoreScopedState(storeId);
      broadcastToStore(storeId, 'FULL_SYNC', scopedState);
      const responseBody = { success: true, sales: createdSales, data: scopedState };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/withdrawals/:id/status', requireAuth, requireRole('admin', 'manager'), async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const { id } = req.params;
      const { status } = req.body || {};

      if (!['pending', 'billed', 'returned'].includes(status)) {
        return res.status(400).json({ success: false, error: 'Estado de remito inválido.' });
      }

      const item = appState.withdrawals.find(w => w.id === id && w.storeId === storeId);
      if (!item) {
        return res.status(404).json({ success: false, error: 'Retiro no encontrado en este comercio.' });
      }

      const prevStatus = item.status;
      if (prevStatus === status) {
        return res.json({ success: true, data: getStoreScopedState(storeId) });
      }

      // Strict accounting state machine: returned & billed withdrawals cannot cycle back to pending or duplicate stock!
      if (prevStatus !== 'pending') {
        return res.status(400).json({
          success: false,
          error: `Un remito en estado "${prevStatus === 'billed' ? 'Facturado' : 'Devuelto'}" no puede cambiar de estado manualmente. Para revertir una facturación, anule la factura correspondiente.`
        });
      }
      if (status !== 'returned') {
        return res.status(400).json({
          success: false,
          error: 'Para facturar un remito pendiente utilice el flujo de facturación (/api/withdrawals/bill).'
        });
      }

      const now = new Date().toISOString();

      if (status === 'returned' && prevStatus === 'pending') {
        item.items.forEach(it => {
          const prod = appState.products.find(p => p.id === it.productId && p.storeId === storeId);
          if (prod) {
            const prev = prod.stock;
            prod.stock = roundCurrency(prod.stock + it.quantity);
            prod.updatedAt = now;
            appState.stockMovements.unshift({
              id: generateId('sm'),
              storeId,
              productId: prod.id,
              productName: prod.name,
              type: 'return',
              quantity: it.quantity,
              previousStock: prev,
              newStock: prod.stock,
              date: now,
              reason: `Devolución de remito ${item.withdrawalNumber} (${item.customerName})`,
              createdByUserId: req.auth!.userId,
              createdByUserName: req.auth!.name
            });
          }
        });
      }

      item.status = status;
      await persistChange(storeId);

      const scopedState = getStoreScopedState(storeId);
      broadcastToStore(storeId, 'FULL_SYNC', scopedState);
      return res.json({ success: true, data: scopedState });
    } catch (err) {
      next(err);
    }
  });

  // --- CHEQUES (Cashiers can register in_wallet; ONLY admin/manager can change cheque status!) ---
  app.post('/api/cheques', requireAuth, async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const body = req.body as Partial<Cheque>;
      const canManageStatus = req.auth!.role === 'admin' || req.auth!.role === 'manager';

      if (!body || !body.number?.trim() || !body.bank?.trim() || !isPositiveNumber(Number(body.amount))) {
        return res.status(400).json({ success: false, error: 'Número, banco y monto positivo son obligatorios.' });
      }

      const existingIndex = body.id
        ? appState.cheques.findIndex(c => c.id === body.id && c.storeId === storeId)
        : -1;

      if (body.id && existingIndex === -1 && appState.cheques.some(c => c.id === body.id)) {
        return res.status(403).json({ success: false, error: 'Acceso denegado a cheque de otro comercio.' });
      }

      const prevStatus = existingIndex >= 0 ? appState.cheques[existingIndex].status : null;
      const nextStatus = body.status || 'in_wallet';

      if (!canManageStatus) {
        if (existingIndex >= 0 || nextStatus !== 'in_wallet') {
          return res.status(403).json({
            success: false,
            error: 'Solo un Administrador o Encargado puede modificar o cambiar el estado de cheques.'
          });
        }
      }

      // Strict cheque accounting state machine: cashed & rejected are terminal states (prevents double cash/debt entries!)
      if (prevStatus === 'cashed' && nextStatus !== 'cashed') {
        return res.status(400).json({
          success: false,
          error: 'Un cheque ya cobrado es definitivo y no puede volver a cartera. Si hubo un error, registre un movimiento de ajuste en Caja.'
        });
      }
      if (prevStatus === 'rejected' && nextStatus !== 'rejected') {
        return res.status(400).json({
          success: false,
          error: 'Un cheque rechazado ya restauró la deuda del cliente y no puede reactivarse.'
        });
      }

      // Validate customerId belongs to this store if provided
      let resolvedCustomerId = '';
      let resolvedCustomerName = (body.customerName || '').trim();
      if (body.customerId) {
        const linkedCustomer = appState.customers.find(c => c.id === body.customerId && c.storeId === storeId);
        if (!linkedCustomer) {
          return res.status(404).json({ success: false, error: 'El cliente asociado al cheque no pertenece a este comercio.' });
        }
        resolvedCustomerId = linkedCustomer.id;
        resolvedCustomerName = linkedCustomer.name;
      }

      // Require open cash register before marking cheque as cashed so cash is always tracked
      const openCashForCheque = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (prevStatus !== 'cashed' && nextStatus === 'cashed' && !openCashForCheque) {
        return res.status(400).json({
          success: false,
          error: 'No hay una caja abierta actualmente. Abra la caja diaria antes de cobrar un cheque en efectivo.'
        });
      }

      const now = new Date().toISOString();
      const cheque: Cheque = {
        id: existingIndex >= 0 ? appState.cheques[existingIndex].id : generateId('chq'),
        storeId,
        number: body.number.trim(),
        bank: body.bank.trim(),
        issuerName: (body.issuerName || 'Emisor Desconocido').trim(),
        issuerCuit: (body.issuerCuit || '').trim(),
        customerId: resolvedCustomerId,
        customerName: resolvedCustomerName,
        amount: roundCurrency(Number(body.amount)),
        issueDate: body.issueDate || now,
        dueDate: body.dueDate || now,
        status: nextStatus,
        notes: (body.notes || '').trim(),
        createdByUserId: existingIndex >= 0 ? appState.cheques[existingIndex].createdByUserId : req.auth!.userId,
        createdByUserName: existingIndex >= 0 ? appState.cheques[existingIndex].createdByUserName : req.auth!.name
      };

      if (existingIndex >= 0) {
        appState.cheques[existingIndex] = cheque;
      } else {
        appState.cheques.unshift(cheque);
      }

      if (prevStatus !== 'cashed' && nextStatus === 'cashed' && openCashForCheque) {
        openCashForCheque.accountPayments = roundCurrency(openCashForCheque.accountPayments + cheque.amount);
        openCashForCheque.expectedTotal = roundCurrency(openCashForCheque.expectedTotal + cheque.amount);
        openCashForCheque.movements.unshift({
          id: generateId('mov'),
          type: 'in',
          amount: cheque.amount,
          description: `Cobro Cheque N° ${cheque.number} (${cheque.bank})`,
          category: 'cheque',
          date: now,
          paymentMethod: 'cheque',
          createdByUserId: req.auth!.userId,
          createdByUserName: req.auth!.name
        });
      }

      if (prevStatus !== 'rejected' && nextStatus === 'rejected' && cheque.customerId) {
        const customer = appState.customers.find(c => c.id === cheque.customerId && c.storeId === storeId);
        if (customer) {
          customer.currentBalance = roundCurrency(customer.currentBalance + cheque.amount);
          customer.updatedAt = now;
          appState.customerTransactions.unshift({
            id: generateId('tx'),
            storeId,
            customerId: customer.id,
            type: 'adjustment',
            amount: cheque.amount,
            balanceAfter: customer.currentBalance,
            date: now,
            description: `Cheque Rechazado N° ${cheque.number} (${cheque.bank}) — Deuda restaurada`,
            paymentMethod: 'cheque',
            createdByUserId: req.auth!.userId,
            createdByUserName: req.auth!.name
          });
        }
      }

      await persistChange(storeId);

      const scopedDelta = {
        cheque,
        cheques: appState.cheques.filter(c => c.storeId === storeId),
        cashRegisters: appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60),
        customers: appState.customers.filter(c => c.storeId === storeId && !c.archived),
        customerTransactions: appState.customerTransactions.filter(t => t.storeId === storeId).slice(0, 500)
      };

      broadcastToStore(storeId, 'CHEQUES_UPDATED', scopedDelta);
      return res.json({ success: true, ...scopedDelta });
    } catch (err) {
      next(err);
    }
  });

  // --- CASH REGISTERS ---
  app.post('/api/cash-registers/open', requireAuth, async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const existingOpen = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (existingOpen) {
        return res.status(400).json({ success: false, error: 'Ya existe una caja abierta para este comercio.' });
      }

      const initialAmount = roundCurrency(Number(req.body?.initialAmount ?? 0));
      if (!isNonNegativeNumber(initialAmount)) {
        return res.status(400).json({ success: false, error: 'El fondo inicial debe ser un número mayor o igual a 0.' });
      }

      const now = new Date().toISOString();
      const register: CashRegister = {
        id: generateId('cash'),
        storeId,
        openDate: now,
        initialAmount,
        cashSales: 0,
        accountPayments: 0,
        cashExpenses: 0,
        expectedTotal: initialAmount,
        status: 'open',
        movements: [],
        notes: (req.body?.notes || '').trim() || `Apertura de caja por ${req.auth!.name}`,
        openedByUserId: req.auth!.userId
      };

      appState.cashRegisters.unshift(register);
      await persistChange(storeId);

      const storeRegisters = appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60);
      broadcastToStore(storeId, 'CASH_UPDATED', storeRegisters);
      return res.json({ success: true, cashRegister: register, data: storeRegisters });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/cash-registers/movement', requireAuth, async (req, res, next) => {
    try {
      const idemKey = checkIdempotency(req, res);
      if (idemKey === '__REPLIED__') return;

      const storeId = req.auth!.storeId;
      const { type, amount, description, category } = req.body || {};
      const amt = roundCurrency(Number(amount));

      if (!['in', 'out'].includes(type) || !isPositiveNumber(amt)) {
        return res.status(400).json({ success: false, error: 'Tipo de movimiento y monto positivo son obligatorios.' });
      }

      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (!openCash) {
        return res.status(400).json({ success: false, error: 'No hay una caja abierta actualmente. Abra una caja primero.' });
      }

      const now = new Date().toISOString();
      const mov = {
        id: generateId('mov'),
        type: type as 'in' | 'out',
        amount: amt,
        description: (description || '').trim() || (type === 'in' ? 'Ingreso manual de caja' : 'Egreso / Gasto manual'),
        category: (category || (type === 'in' ? 'other' : 'expense')) as any,
        date: now,
        paymentMethod: 'cash' as const,
        createdByUserId: req.auth!.userId,
        createdByUserName: req.auth!.name
      };

      openCash.movements.unshift(mov);
      if (type === 'in') {
        openCash.expectedTotal = roundCurrency(openCash.expectedTotal + amt);
      } else {
        openCash.cashExpenses = roundCurrency(openCash.cashExpenses + amt);
        openCash.expectedTotal = roundCurrency(openCash.expectedTotal - amt);
      }

      await persistChange(storeId);
      const storeRegisters = appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60);
      broadcastToStore(storeId, 'CASH_UPDATED', storeRegisters);
      const responseBody = { success: true, movement: mov, data: storeRegisters };
      storeIdempotency(idemKey, 200, responseBody);
      return res.json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/cash-registers/close', requireAuth, async (req, res, next) => {
    try {
      const storeId = req.auth!.storeId;
      const actualTotal = roundCurrency(Number(req.body?.actualTotal));
      if (!isNonNegativeNumber(actualTotal)) {
        return res.status(400).json({ success: false, error: 'Ingrese un monto real contado válido (>= 0).' });
      }

      const openCash = appState.cashRegisters.find(c => c.storeId === storeId && c.status === 'open');
      if (!openCash) {
        return res.status(400).json({ success: false, error: 'No hay una caja abierta para cerrar.' });
      }

      openCash.actualTotal = actualTotal;
      openCash.difference = roundCurrency(actualTotal - openCash.expectedTotal);
      openCash.status = 'closed';
      openCash.closeDate = new Date().toISOString();
      openCash.closedByUserId = req.auth!.userId;
      if (req.body?.notes) {
        openCash.notes = String(req.body.notes).trim();
      }

      await persistChange(storeId);
      const storeRegisters = appState.cashRegisters.filter(cr => cr.storeId === storeId).slice(0, 60);
      broadcastToStore(storeId, 'CASH_UPDATED', storeRegisters);
      return res.json({ success: true, cashRegister: openCash, data: storeRegisters });
    } catch (err) {
      next(err);
    }
  });

  // --- TENANT-SCOPED DEMO RESET (ADMIN ONLY & SANDBOX/DEMO MODE ONLY — FIN-02) ---
  app.post('/api/reset-demo', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      if (!DEMO_MODE_ENABLED) {
        return res.status(403).json({
          success: false,
          error: 'El reinicio de datos demo está deshabilitado en modo producción.'
        });
      }

      const storeId = req.auth!.storeId;
      const demoSeed = normalizeState(initialAppData, true);

      if (ENABLE_SUPABASE) {
        const purgeRes = await SupabaseService.purgeStoreOperationalData(storeId);
        if (!purgeRes.ok) {
          throw new Error(`No se pudo limpiar la base cloud antes del reinicio: ${purgeRes.error}`);
        }
      }

      appState.products = appState.products.filter(p => p.storeId !== storeId);
      appState.suppliers = appState.suppliers.filter(s => s.storeId !== storeId);
      appState.priceIncreaseLogs = appState.priceIncreaseLogs.filter(l => l.storeId !== storeId);
      appState.customers = appState.customers.filter(c => c.storeId !== storeId);
      appState.customerTransactions = appState.customerTransactions.filter(t => t.storeId !== storeId);
      appState.withdrawals = appState.withdrawals.filter(w => w.storeId !== storeId);
      appState.sales = appState.sales.filter(s => s.storeId !== storeId);
      appState.cheques = appState.cheques.filter(c => c.storeId !== storeId);
      appState.cashRegisters = appState.cashRegisters.filter(cr => cr.storeId !== storeId);
      appState.stockMovements = appState.stockMovements.filter(sm => sm.storeId !== storeId);

      const hasSeedForStore = demoSeed.stores?.some(s => s.id === storeId);
      if (hasSeedForStore) {
        appState.products.push(...demoSeed.products.filter(p => p.storeId === storeId));
        appState.suppliers.push(...demoSeed.suppliers.filter(s => s.storeId === storeId));
        appState.priceIncreaseLogs.push(...demoSeed.priceIncreaseLogs.filter(l => l.storeId === storeId));
        appState.customers.push(...demoSeed.customers.filter(c => c.storeId === storeId));
        appState.customerTransactions.push(...demoSeed.customerTransactions.filter(t => t.storeId === storeId));
        appState.withdrawals.push(...demoSeed.withdrawals.filter(w => w.storeId === storeId));
        appState.sales.push(...demoSeed.sales.filter(s => s.storeId === storeId));
        appState.cheques.push(...demoSeed.cheques.filter(c => c.storeId === storeId));
        appState.cashRegisters.push(...demoSeed.cashRegisters.filter(cr => cr.storeId === storeId));
        appState.stockMovements.push(...demoSeed.stockMovements.filter(sm => sm.storeId === storeId));
        if (demoSeed.storeInfos?.[storeId] && appState.storeInfos) {
          appState.storeInfos[storeId] = demoSeed.storeInfos[storeId];
        }
        if (demoSeed.counters?.[storeId] && appState.counters) {
          appState.counters[storeId] = { ...demoSeed.counters[storeId] };
        }
      } else {
        appState.cashRegisters.push({
          id: generateId('cash'),
          storeId,
          openDate: new Date().toISOString(),
          initialAmount: 0,
          cashSales: 0,
          accountPayments: 0,
          cashExpenses: 0,
          expectedTotal: 0,
          status: 'open',
          movements: [],
          notes: 'Caja reiniciada',
          openedByUserId: req.auth!.userId
        });
      }

      await persistChange(storeId);
      const scopedState = getStoreScopedState(storeId);
      broadcastToStore(storeId, 'FULL_SYNC', scopedState);
      return res.json({ success: true, data: scopedState });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ success: false, error: 'Endpoint de API no encontrado.' });
  });

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    logStructured('error', 'unhandled_api_error', {
      requestId: req.requestId,
      path: req.path,
      error: err?.message || String(err)
    });
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ success: false, error: 'El tamaño de la solicitud excede el límite permitido.' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, error: 'JSON mal formado en el cuerpo de la solicitud.' });
    }
    return res.status(500).json({
      success: false,
      error: IS_PROD ? 'Error interno del servidor.' : err?.message || 'Error interno.'
    });
  });

  return { app, initRemoteStore, closeAllSseClients };
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const { app, initRemoteStore, closeAllSseClients } = createApp();

  await initRemoteStore();

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    // Defense-in-depth: never serve server bundles, sourcemaps, or dotfiles even if accidentally placed in dist/
    app.use((req, res, next) => {
      if (/\.(cjs|mjs|map|env)$/i.test(req.path) || req.path.includes('/.')) {
        return res.status(404).end();
      }
      next();
    });
    app.use(
      express.static(distPath, {
        dotfiles: 'ignore',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        }
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    logStructured('info', 'server_listening', { port: PORT, env: process.env.NODE_ENV || 'development' });
  });

  const shutdown = (signal: string) => {
    logStructured('info', 'server_shutdown', { signal });
    closeAllSseClients();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', reason => {
    logStructured('error', 'unhandled_rejection', { reason: String(reason) });
  });
}

const isDirectExecution =
  process.env.NODE_ENV !== 'test' &&
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.cjs') || process.argv[1].endsWith('server.js'));

if (isDirectExecution) {
  startServer();
}
