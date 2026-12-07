import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createApp } from '../server';
import {
  escapeHtml,
  sanitizeSpreadsheetString,
  normalizeArgentinaWhatsApp,
  roundCurrency,
  formatPaymentMethod,
  getLocalDateKey
} from '../src/utils/formatters';
import { buildXlsxBytes } from '../src/utils/excelExporter';

function createTempDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-pro-test-'));
  return { dir, file: path.join(dir, 'app-data.json') };
}

describe('Security, Formatting & Zero-Dep XLSX Utilities', () => {
  it('escapes HTML characters to prevent Stored XSS', () => {
    const payload = `<script>alert("xss")</script>&'`;
    const escaped = escapeHtml(payload);
    expect(escaped).not.toContain('<script>');
    expect(escaped).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;&#39;');
  });

  it('neutralizes Excel/CSV formula injection prefixes', () => {
    expect(sanitizeSpreadsheetString('=CMD|"/C calc"!A0')).toBe(`'=CMD|"/C calc"!A0`);
    expect(sanitizeSpreadsheetString('+SUM(A1:A2)')).toBe(`'+SUM(A1:A2)`);
    expect(sanitizeSpreadsheetString('-1+1')).toBe(`'-1+1`);
    expect(sanitizeSpreadsheetString('@SUM(1,2)')).toBe(`'@SUM(1,2)`);
    expect(sanitizeSpreadsheetString('Cliente Normal')).toBe('Cliente Normal');
  });

  it('generates a valid PK-ZIP OpenXML .xlsx workbook binary with sanitized formulas', () => {
    const bytes = buildXlsxBytes(
      [{ name: '=HYPERLINK("http://evil")', total: 12500.5 }],
      [
        { key: 'name', label: 'Cliente', type: 'string', width: 20 },
        { key: 'total', label: 'Total', type: 'number', width: 14 }
      ],
      'Ventas'
    );
    // Valid ZIP local file header magic bytes "PK\x03\x04"
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain('xl/worksheets/sheet1.xml');
    expect(decoded).toContain(`&apos;=HYPERLINK(`);
    expect(decoded).toContain('<v>12500.5</v>');
  });

  it('normalizes Argentine phone numbers for WhatsApp & handles currency/dates', () => {
    expect(normalizeArgentinaWhatsApp('011 4455-6677')).toBe('5491144556677');
    expect(normalizeArgentinaWhatsApp('011 15-6789-0123')).toBe('5491167890123');
    expect(normalizeArgentinaWhatsApp('+54 9 341 555-6666')).toBe('5493415556666');
    expect(roundCurrency(0.1 + 0.2)).toBe(0.3);
    expect(formatPaymentMethod('mixed')).toBe('Cobro Mixto');
    expect(getLocalDateKey()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Production Go-Live Certification Suite', () => {
  let tmpDir: string;
  let dataFile: string;
  let closeSse: () => void;

  beforeEach(() => {
    const tmp = createTempDataFile();
    tmpDir = tmp.dir;
    dataFile = tmp.file;
  });

  afterEach(() => {
    try {
      closeSse?.();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function bootApp(extraOpts: Record<string, any> = {}) {
    const instance = createApp({
      dataFile,
      enableSupabase: false,
      enableRateLimit: false,
      ...extraOpts
    });
    closeSse = instance.closeAllSseClients;
    return instance.app;
  }

  it('enforces HttpOnly cookie sessions, zero demo accounts in prod mode, reset-demo 403, CSRF origin check, and logout jti revocation', async () => {
    const app = bootApp({ demoModeEnabled: false });

    // Public config does NOT enumerate customer stores when demoModeEnabled=false
    const pubCfg = await request(app).get('/api/public/config');
    expect(pubCfg.status).toBe(200);
    expect(pubCfg.body.demoModeEnabled).toBe(false);
    expect(pubCfg.body.demoStores).toHaveLength(0);

    // FIN-02: Default demo credentials MUST NOT exist when demoModeEnabled=false!
    const demoAttempt = await request(app)
      .post('/api/login')
      .send({ username: 'admin', password: '123456' });
    expect(demoAttempt.status).toBe(401);

    // Register a real production store cleanly
    const regRes = await request(app).post('/api/stores/register').send({
      storeName: 'Comercio Real Prod',
      cuit: '30-71111111-9',
      adminName: 'Dueño Real',
      adminUsername: 'owner_real',
      adminPassword: 'strongPassword123'
    });
    expect(regRes.status).toBe(201);

    // Login sets HttpOnly SameSite=Lax cookie
    const loginRes = await request(app)
      .post('/api/login')
      .send({ username: 'owner_real', password: 'strongPassword123' });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers['set-cookie'];
    expect(Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie)).toContain('gc_session=');
    expect(Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie)).toContain('HttpOnly');

    const token = loginRes.body.token;
    const cookieHeader = (Array.isArray(setCookie) ? setCookie[0] : String(setCookie)).split(';')[0];

    // Query string token MUST be rejected (prevents proxy log token leaks)
    const queryTokenAttempt = await request(app).get(`/api/data?token=${encodeURIComponent(token)}`);
    expect(queryTokenAttempt.status).toBe(401);

    // FIN-02: /api/reset-demo MUST return 403 when demoModeEnabled=false
    const resetInProd = await request(app).post('/api/reset-demo').set('Cookie', cookieHeader);
    expect(resetInProd.status).toBe(403);

    // FIN-11: Cross-site Origin on cookie-authenticated mutation MUST return 403
    const csrfAttempt = await request(app)
      .post('/api/suppliers')
      .set('Cookie', cookieHeader)
      .set('Origin', 'https://evil-attacker.example')
      .send({ name: 'CSRF Supplier' });
    expect(csrfAttempt.status).toBe(403);

    // HttpOnly cookie authenticates /api/me and /api/data cleanly
    const meRes = await request(app).get('/api/me').set('Cookie', cookieHeader);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.password).toBeUndefined();

    // Logout immediately revokes the session token (jti blacklist)
    const logoutRes = await request(app).post('/api/logout').set('Cookie', cookieHeader);
    expect(logoutRes.status).toBe(200);

    // Reusing the revoked token MUST return 401
    const reuseCookie = await request(app).get('/api/data').set('Cookie', cookieHeader);
    expect(reuseCookie.status).toBe(401);
    const reuseBearer = await request(app).get('/api/data').set('Authorization', `Bearer ${token}`);
    expect(reuseBearer.status).toBe(401);
  });

  it('prevents OWASP price tampering, skipStockDeduction bypass, and enforces strict cashier RBAC', async () => {
    const app = bootApp();

    const adminLogin = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'admin', password: '123456' });
    const adminAuth = { Authorization: `Bearer ${adminLogin.body.token}` };

    // Create a cashier
    const mkCashier = await request(app)
      .post('/api/users')
      .set(adminAuth)
      .send({ name: 'Cajero Test', username: 'cajero_rbac', password: 'password123', role: 'cashier', active: true });
    expect(mkCashier.status).toBe(200);

    const cashierLogin = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'cajero_rbac', password: 'password123' });
    const cashierAuth = { Authorization: `Bearer ${cashierLogin.body.token}` };

    // 1. PRICE TAMPERING ATTACK: client tries to buy $22,000 product for $1 with skipStockDeduction=true
    const tamperedSale = await request(app)
      .post('/api/sales')
      .set(cashierAuth)
      .send({
        skipStockDeduction: true,
        items: [{ productId: 'prod-gen-1', code: '779888999001', productName: 'Termo', quantity: 2, unitPrice: 1, costPrice: 0, subtotal: 2 }],
        subtotal: 2,
        discount: 0,
        totalAmount: 2,
        paymentMethod: 'cash'
      });
    expect(tamperedSale.status).toBe(200);
    // Server MUST ignore client price & skipStockDeduction: 2 x $22,000 = $44,000 and stock deducted 18 -> 16!
    expect(tamperedSale.body.sale.totalAmount).toBe(44000);
    expect(tamperedSale.body.sale.items[0].unitPrice).toBe(22000);
    expect(tamperedSale.body.products.find((p: any) => p.id === 'prod-gen-1').stock).toBe(16);

    // 2. Cashier cannot apply unauthorized 50% discount
    const excessiveDiscount = await request(app)
      .post('/api/sales')
      .set(cashierAuth)
      .send({
        items: [{ productId: 'prod-gen-1', quantity: 1 }],
        discount: 11000,
        paymentMethod: 'cash'
      });
    expect(excessiveDiscount.status).toBe(403);

    // 3. STRICT CASHIER RBAC: cashier CANNOT erase customer debt, delete customers, edit/delete products, adjust stock, or edit suppliers
    const eraseDebt = await request(app)
      .post('/api/customers')
      .set(cashierAuth)
      .send({ id: 'cust-1', name: 'Constructora Horizon S.R.L.', currentBalance: 0, creditLimit: 500000 });
    expect(eraseDebt.status).toBe(403);

    const editProduct = await request(app)
      .post('/api/products')
      .set(cashierAuth)
      .send({ id: 'prod-gen-1', code: '779888999001', name: 'Termo', salePrice: 1, costPrice: 1, stock: 100 });
    expect(editProduct.status).toBe(403);

    const adjustStock = await request(app)
      .post('/api/products/prod-gen-1/adjust-stock')
      .set(cashierAuth)
      .send({ type: 'out', quantity: 5, reason: 'robo' });
    expect(adjustStock.status).toBe(403);

    const delCustomer = await request(app).delete('/api/customers/cust-3').set(cashierAuth);
    expect(delCustomer.status).toBe(403);

    const editSupplier = await request(app)
      .post('/api/suppliers')
      .set(cashierAuth)
      .send({ name: 'Fake Supplier' });
    expect(editSupplier.status).toBe(403);

    // Cashier CAN register a new cheque in_wallet, but CANNOT change its status to rejected
    const chqCreate = await request(app)
      .post('/api/cheques')
      .set(cashierAuth)
      .send({ number: '12345', bank: 'Galicia', issuerName: 'Cliente', amount: 5000, status: 'in_wallet' });
    expect(chqCreate.status).toBe(200);

    const chqMutate = await request(app)
      .post('/api/cheques')
      .set(cashierAuth)
      .send({ ...chqCreate.body.cheque, status: 'rejected' });
    expect(chqMutate.status).toBe(403);

    // Dedicated customer service invoice endpoint works for admin and is blocked for cashier
    const svcCashier = await request(app)
      .post('/api/customers/cust-1/invoice')
      .set(cashierAuth)
      .send({ amount: 1000, concept: 'Test', invoiceType: 'FACTURA_B', paymentMethod: 'current_account' });
    expect(svcCashier.status).toBe(403);

    const svcAdmin = await request(app)
      .post('/api/customers/cust-1/invoice')
      .set(adminAuth)
      .send({ amount: 1000, concept: 'Cargo administrativo', invoiceType: 'FACTURA_B', paymentMethod: 'current_account' });
    expect(svcAdmin.status).toBe(200);
    expect(svcAdmin.body.sale.totalAmount).toBe(1000);
  });

  it('enforces live SSE cross-tenant isolation (Store B receives ZERO events from Store A) and supports invite-code registration & pagination', async () => {
    const app = bootApp({ registrationInviteCode: 'INVITE-2026' });

    // Invite code enforcement on store registration
    const badReg = await request(app).post('/api/stores/register').send({
      storeName: 'Tienda Spam',
      adminUsername: 'spam',
      adminPassword: 'password123',
      inviteCode: 'WRONG'
    });
    expect(badReg.status).toBe(403);

    const okReg = await request(app).post('/api/stores/register').send({
      storeName: 'Tienda Autorizada',
      adminUsername: 'owner_c',
      adminPassword: 'password123',
      inviteCode: 'INVITE-2026'
    });
    expect(okReg.status).toBe(201);

    // Start real HTTP server briefly to test live SSE cross-tenant isolation
    const server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;

    const loginA = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'admin', password: '123456' });
    const loginB = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-b', username: 'donpedro', password: '123456' });

    const cookieA = (loginA.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    const cookieB = (loginB.headers['set-cookie'] as unknown as string[])[0].split(';')[0];

    const eventsA: string[] = [];
    const eventsB: string[] = [];

    const openSse = (cookie: string, bucket: string[]) =>
      new Promise<http.ClientRequest>(resolve => {
        const req = http.get(
          { hostname: '127.0.0.1', port, path: '/api/events', headers: { Cookie: cookie } },
          res => {
            res.setEncoding('utf8');
            res.on('data', chunk => {
              bucket.push(chunk);
              if (chunk.includes('CONNECTED')) resolve(req);
            });
          }
        );
      });

    const sseA = await openSse(cookieA, eventsA);
    const sseB = await openSse(cookieB, eventsB);

    // Store A performs a sale -> ONLY Store A's SSE stream must receive SALE_COMPLETED
    const saleA = await request(app)
      .post('/api/sales')
      .set('Cookie', cookieA)
      .send({ items: [{ productId: 'prod-gen-1', quantity: 1 }], paymentMethod: 'cash' });
    expect(saleA.status).toBe(200);

    await new Promise(r => setTimeout(r, 150));

    sseA.destroy();
    sseB.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));

    expect(eventsA.join('')).toContain('SALE_COMPLETED');
    expect(eventsB.join('')).not.toContain('SALE_COMPLETED');

    // Paginated sales endpoint works and scopes strictly to Store A
    const paged = await request(app).get('/api/sales?page=1&limit=2').set('Cookie', cookieA);
    expect(paged.status).toBe(200);
    expect(paged.body.data.length).toBeLessThanOrEqual(2);
    expect(paged.body.pagination.total).toBeGreaterThanOrEqual(3);
  });

  it('persists all mutations across restart with idempotency, cancellations, and multi-tenant isolation', async () => {
    const app1 = bootApp();

    const loginA = await request(app1)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'admin', password: '123456' });
    const loginB = await request(app1)
      .post('/api/login')
      .send({ storeId: 'store-demo-b', username: 'donpedro', password: '123456' });

    const authA = { Authorization: `Bearer ${loginA.body.token}` };
    const authB = { Authorization: `Bearer ${loginB.body.token}` };

    // Supplier create & delete
    const sup = await request(app1).post('/api/suppliers').set(authA).send({ name: 'Proveedor QA' });
    expect(sup.status).toBe(200);

    // Idempotent sale (double-click protection)
    const idem = 'idem-qa-1';
    const s1 = await request(app1)
      .post('/api/sales')
      .set({ ...authA, 'Idempotency-Key': idem })
      .send({ items: [{ productId: 'prod-gen-1', quantity: 2 }], paymentMethod: 'cash' });
    const s2 = await request(app1)
      .post('/api/sales')
      .set({ ...authA, 'Idempotency-Key': idem })
      .send({ items: [{ productId: 'prod-gen-1', quantity: 2 }], paymentMethod: 'cash' });
    expect(s1.body.sale.id).toBe(s2.body.sale.id);
    expect(s1.body.products.find((p: any) => p.id === 'prod-gen-1').stock).toBe(16);

    // Cancel sale restores stock
    const cancel = await request(app1)
      .post(`/api/sales/${s1.body.sale.id}/cancel`)
      .set(authA)
      .send({ reason: 'Devolución' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.products.find((p: any) => p.id === 'prod-gen-1').stock).toBe(18);

    // Store B replaces its catalog & resets demo -> Store A untouched!
    await request(app1)
      .post('/api/products/replace')
      .set(authB)
      .send({ products: [{ code: 'B1', name: 'Only B', category: 'Almacén', costPrice: 10, salePrice: 20, stock: 5 }] });
    await request(app1).post('/api/reset-demo').set(authB);

    // Cash register movement + close + reopen
    await request(app1).post('/api/cash-registers/movement').set(authA).send({ type: 'out', amount: 1000, description: 'Flete' });
    await request(app1).post('/api/cash-registers/close').set(authA).send({ actualTotal: 57500 });
    await request(app1).post('/api/cash-registers/open').set(authA).send({ initialAmount: 30000 });

    // Restart server from atomic JSON file
    closeSse();
    const app2 = bootApp();
    const after = await request(app2).get('/api/data').set(authA);
    expect(after.status).toBe(200);
    expect(after.body.data.suppliers.some((s: any) => s.name === 'Proveedor QA')).toBe(true);
    expect(after.body.data.products.find((p: any) => p.id === 'prod-gen-1').stock).toBe(18);
    expect(after.body.data.cashRegisters[0].initialAmount).toBe(30000);
  });

  it('prevents financial/accounting exploits: negative mixed breakdown, double cheque cash/reject, withdrawal return loop, receipt cancellation debt restore, atomic cheque payment, closed cash register & store-info mass assignment', async () => {
    const app = bootApp();

    const adminLogin = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'admin', password: '123456' });
    const adminAuth = { Authorization: `Bearer ${adminLogin.body.token}` };

    // 1. FIN-04: Negative mixed payment breakdown MUST be rejected (400)
    const negMixed = await request(app)
      .post('/api/sales')
      .set(adminAuth)
      .send({
        items: [{ productId: 'prod-gen-1', quantity: 1 }],
        paymentMethod: 'mixed',
        paymentsBreakdown: [
          { method: 'current_account', amount: -50000 },
          { method: 'cash', amount: 72000 }
        ]
      });
    expect(negMixed.status).toBe(400);

    // Duplicate payment method in mixed breakdown MUST be rejected (400)
    const dupMixed = await request(app)
      .post('/api/sales')
      .set(adminAuth)
      .send({
        items: [{ productId: 'prod-gen-1', quantity: 1 }],
        paymentMethod: 'mixed',
        paymentsBreakdown: [
          { method: 'cash', amount: 11000 },
          { method: 'cash', amount: 11000 }
        ]
      });
    expect(dupMixed.status).toBe(400);

    // Valid mixed payment with card surcharge (Base: 10000 cash + 12000 card + 10% surcharge = 1200 -> card total 13200, sale total 23200)
    const okMixed = await request(app)
      .post('/api/sales')
      .set(adminAuth)
      .send({
        items: [{ productId: 'prod-gen-1', quantity: 1 }],
        paymentMethod: 'mixed',
        surcharge: 1200,
        cardSurchargePercent: 10,
        paymentsBreakdown: [
          { method: 'cash', amount: 10000 },
          { method: 'card', amount: 13200 }
        ]
      });
    expect(okMixed.status).toBe(200);
    expect(okMixed.body.sale.totalAmount).toBe(23200);

    // 2. FIN-08 + FIN-05: Atomic cheque payment creates cheque + reduces balance; cancelling receipt restores customer debt!
    const beforeCust = (await request(app).get('/api/data').set(adminAuth)).body.data.customers.find(
      (c: any) => c.id === 'cust-1'
    );
    const payAtomic = await request(app)
      .post('/api/customers/payment')
      .set(adminAuth)
      .send({
        customerId: 'cust-1',
        amount: 5000,
        paymentMethod: 'cheque',
        emitReceiptSale: true,
        invoiceType: 'TICKET_X',
        chequeData: { number: '998877', bank: 'Banco Macro' }
      });
    expect(payAtomic.status).toBe(200);
    expect(payAtomic.body.cheque.number).toBe('998877');
    expect(payAtomic.body.customer.currentBalance).toBe(beforeCust.currentBalance - 5000);

    // Cancel that payment receipt -> customer debt MUST be restored AND linked in_wallet cheque MUST be removed (RT-06)!
    const cancelRec = await request(app)
      .post(`/api/sales/${payAtomic.body.receiptSale.id}/cancel`)
      .set(adminAuth)
      .send({ reason: 'Error de carga' });
    expect(cancelRec.status).toBe(200);
    expect(cancelRec.body.data.customers.find((c: any) => c.id === 'cust-1').currentBalance).toBe(
      beforeCust.currentBalance
    );
    expect(cancelRec.body.data.cheques.some((c: any) => c.id === payAtomic.body.cheque.id)).toBe(false);

    // 3. FIN-05: Cheque cashed is TERMINAL (cannot revert to in_wallet and double-credit cash!)
    const freshChq = await request(app)
      .post('/api/cheques')
      .set(adminAuth)
      .send({ number: '776655', bank: 'Banco Galicia', issuerName: 'Cliente QA', amount: 4000, status: 'in_wallet' });
    expect(freshChq.status).toBe(200);

    const cashChq = await request(app)
      .post('/api/cheques')
      .set(adminAuth)
      .send({ ...freshChq.body.cheque, status: 'cashed' });
    expect(cashChq.status).toBe(200);

    const revertChq = await request(app)
      .post('/api/cheques')
      .set(adminAuth)
      .send({ ...cashChq.body.cheque, status: 'in_wallet' });
    expect(revertChq.status).toBe(400);

    // 4. FIN-05: Withdrawal returned is TERMINAL (cannot cycle returned -> pending -> returned to duplicate stock!)
    const wRes = await request(app)
      .post('/api/withdrawals')
      .set(adminAuth)
      .send({ customerId: 'cust-1', items: [{ productId: 'prod-gen-1', quantity: 1 }] });
    expect(wRes.status).toBe(200);
    const wId = wRes.body.withdrawal.id;

    const ret1 = await request(app).patch(`/api/withdrawals/${wId}/status`).set(adminAuth).send({ status: 'returned' });
    expect(ret1.status).toBe(200);

    const cycleBack = await request(app)
      .patch(`/api/withdrawals/${wId}/status`)
      .set(adminAuth)
      .send({ status: 'pending' });
    expect(cycleBack.status).toBe(400);

    // 5. FIN-05: Cash sale MUST fail with 400 when Cash Register is closed
    await request(app).post('/api/cash-registers/close').set(adminAuth).send({ actualTotal: 0 });
    const closedCashSale = await request(app)
      .post('/api/sales')
      .set(adminAuth)
      .send({ items: [{ productId: 'prod-gen-1', quantity: 1 }], paymentMethod: 'cash' });
    expect(closedCashSale.status).toBe(400);

    // 6. FIN-07: store-info rejects invalid types / out-of-range percentages (mass assignment defense)
    const badInfo = await request(app)
      .post('/api/store-info')
      .set(adminAuth)
      .send({ cashDiscountPercent: 95, customCategories: 'not-an-array' });
    expect(badInfo.status).toBe(400);

    // 7. FIN-05: Cashier CANNOT exceed customer creditLimit on current_account sale
    await request(app)
      .post('/api/users')
      .set(adminAuth)
      .send({ name: 'Cajero Limit', username: 'cajero_lim', password: 'password123', role: 'cashier', active: true });
    const cLogin = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'cajero_lim', password: 'password123' });
    const cAuth = { Authorization: `Bearer ${cLogin.body.token}` };
    const lowLimitCust = await request(app)
      .post('/api/customers')
      .set(adminAuth)
      .send({ name: 'Cliente Tope Bajo', creditLimit: 1000, currentBalance: 0 });
    const exceedRes = await request(app)
      .post('/api/sales')
      .set(cAuth)
      .send({
        customerId: lowLimitCust.body.customer.id,
        items: [{ productId: 'prod-gen-1', quantity: 1 }],
        paymentMethod: 'current_account'
      });
    expect(exceedRes.status).toBe(403);
  });

  it('enforces Red-Team v4 protections: duplicate SKU rejection, X-Forwarded-Host CSRF support, concurrent serialized sales without stock oversell, and closed-cash cancellation guard', async () => {
    const app = bootApp();

    const adminLogin = await request(app)
      .post('/api/login')
      .send({ storeId: 'store-demo-a', username: 'admin', password: '123456' });
    const adminAuth = { Authorization: `Bearer ${adminLogin.body.token}` };
    const cookieHeader = (adminLogin.headers['set-cookie'] as unknown as string[])[0].split(';')[0];

    // 1. RT-09: Duplicate active SKU/barcode in the same store MUST be rejected (400)
    const dupSku = await request(app)
      .post('/api/products')
      .set(adminAuth)
      .send({
        code: '779888999001', // already used by prod-gen-1
        name: 'Producto Duplicado',
        category: 'General',
        costPrice: 100,
        salePrice: 200,
        stock: 5,
        minStock: 1
      });
    expect(dupSku.status).toBe(400);

    // 2. RT-08: Cookie-authenticated mutation behind reverse proxy with X-Forwarded-Host matching Origin MUST succeed
    const proxyOk = await request(app)
      .post('/api/suppliers')
      .set('Cookie', cookieHeader)
      .set('Origin', 'https://app.micomercio.com.ar')
      .set('X-Forwarded-Host', 'app.micomercio.com.ar')
      .send({ name: 'Proveedor Proxy OK' });
    expect(proxyOk.status).toBe(200);

    // 3. RT-02: Concurrent sales on limited stock MUST serialize cleanly without overselling
    const limitedProd = await request(app)
      .post('/api/products')
      .set(adminAuth)
      .send({
        code: 'SKU-CONC-1',
        name: 'Item Stock Limitado',
        category: 'General',
        costPrice: 500,
        salePrice: 1000,
        stock: 3,
        minStock: 0
      });
    expect(limitedProd.status).toBe(200);
    const limitedId = limitedProd.body.product.id;

    // Fire 3 concurrent sales of qty=2 each against stock=3 -> ONLY 1 can succeed, 2 MUST fail with 400!
    const [r1, r2, r3] = await Promise.all([
      request(app).post('/api/sales').set(adminAuth).send({ items: [{ productId: limitedId, quantity: 2 }], paymentMethod: 'cash' }),
      request(app).post('/api/sales').set(adminAuth).send({ items: [{ productId: limitedId, quantity: 2 }], paymentMethod: 'cash' }),
      request(app).post('/api/sales').set(adminAuth).send({ items: [{ productId: limitedId, quantity: 2 }], paymentMethod: 'cash' })
    ]);
    const statuses = [r1.status, r2.status, r3.status].sort();
    expect(statuses).toEqual([200, 400, 400]);

    const okSale = [r1, r2, r3].find(r => r.status === 200)!;
    const afterData = await request(app).get('/api/data').set(adminAuth);
    expect(afterData.body.data.products.find((p: any) => p.id === limitedId).stock).toBe(1);

    // 4. RT-06: Cancelling a cash sale while Cash Register is closed MUST be rejected (400)
    await request(app).post('/api/cash-registers/close').set(adminAuth).send({ actualTotal: 0 });
    const cancelClosedCash = await request(app)
      .post(`/api/sales/${okSale.body.sale.id}/cancel`)
      .set(adminAuth)
      .send({ reason: 'Intento con caja cerrada' });
    expect(cancelClosedCash.status).toBe(400);
  });
});
