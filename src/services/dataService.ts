import {
  AppState,
  Product,
  Supplier,
  Customer,
  Sale,
  CustomerWithdrawal,
  Cheque,
  CashRegister,
  StoreInfo,
  SystemUser,
  PublicStoreOption,
  InvoiceType,
  PaymentMethod
} from '../types';
import { createDefaultStoreInfo } from '../data/mockData';
import { generateId } from '../utils/formatters';

const EMPTY_STATE: AppState = {
  currentStoreId: '',
  stores: [],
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

export interface PublicConfig {
  demoModeEnabled: boolean;
  registrationRequiresCode: boolean;
  demoStores: PublicStoreOption[];
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class DataService {
  private static state: AppState = { ...EMPTY_STATE };
  private static listeners: Array<(state: AppState) => void> = [];
  private static authExpiredListeners: Array<() => void> = [];
  private static isConnected: boolean = false;
  private static eventSource: EventSource | null = null;

  private static currentStoreId: string = '';
  private static currentUserId: string = '';

  public static getCurrentStoreId(): string {
    return this.currentStoreId;
  }

  public static getCurrentUserId(): string {
    return this.currentUserId;
  }

  public static isRealtimeConnected(): boolean {
    return this.isConnected;
  }

  public static getState(): AppState {
    return this.state;
  }

  public static onAuthExpired(listener: () => void): () => void {
    this.authExpiredListeners.push(listener);
    return () => {
      this.authExpiredListeners = this.authExpiredListeners.filter(l => l !== listener);
    };
  }

  public static subscribe(listener: (state: AppState) => void): () => void {
    this.listeners.push(listener);
    listener(this.getState());
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private static notify() {
    const snapshot = this.getState();
    this.listeners.forEach(l => l(snapshot));
  }

  public static clearLocalSession() {
    this.disconnectSSE();
    this.currentStoreId = '';
    this.currentUserId = '';
    this.state = { ...EMPTY_STATE };
    // Clean any legacy keys from older versions
    localStorage.removeItem('gc_auth_token');
    localStorage.removeItem('gc_store_id');
    localStorage.removeItem('gc_user_id');
    localStorage.removeItem('gc_current_user');
    this.notify();
  }

  private static async request<T = any>(
    url: string,
    options: RequestInit = {},
    idempotency: boolean | string = false
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> | undefined)
    };

    if (typeof idempotency === 'string' && idempotency.trim()) {
      headers['Idempotency-Key'] = idempotency.trim();
    } else if (idempotency === true) {
      headers['Idempotency-Key'] = generateId('idem');
    }

    let res: Response;
    try {
      // HttpOnly session cookie is sent automatically by the browser on same-origin requests
      res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    } catch {
      throw new ApiError('No se pudo conectar con el servidor. Verifique su conexión y reintente.', 0);
    }

    let json: any = null;
    try {
      json = await res.json();
    } catch {
      throw new ApiError(`Respuesta inválida del servidor (HTTP ${res.status}).`, res.status);
    }

    if (res.status === 401 && !url.endsWith('/api/login') && !url.endsWith('/api/me')) {
      this.clearLocalSession();
      this.authExpiredListeners.forEach(cb => cb());
      throw new ApiError(json?.error || 'Sesión expirada. Inicie sesión nuevamente.', 401, json?.code);
    }

    if (!res.ok || !json?.success) {
      throw new ApiError(json?.error || `Error del servidor (HTTP ${res.status}).`, res.status, json?.code);
    }

    return json as T;
  }

  // --- PUBLIC CONFIG, AUTH & LOGOUT ---

  public static async fetchPublicConfig(): Promise<PublicConfig> {
    const json = await this.request<{ success: boolean } & PublicConfig>('/api/public/config', { method: 'GET' });
    return {
      demoModeEnabled: !!json.demoModeEnabled,
      registrationRequiresCode: !!json.registrationRequiresCode,
      demoStores: json.demoStores || []
    };
  }

  public static async login(params: {
    username: string;
    password: string;
    storeId?: string;
    storeQuery?: string;
  }): Promise<{ user: SystemUser; storeId: string }> {
    const json = await this.request<{ success: boolean; user: SystemUser; storeId: string }>('/api/login', {
      method: 'POST',
      body: JSON.stringify(params)
    });
    this.currentStoreId = json.storeId;
    this.currentUserId = json.user.id;
    return { user: json.user, storeId: json.storeId };
  }

  public static async logout(): Promise<void> {
    try {
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // ignore network error on logout
    }
    this.clearLocalSession();
  }

  public static async registerStore(payload: {
    storeName: string;
    cuit: string;
    businessType: string;
    adminName: string;
    adminUsername: string;
    adminPassword: string;
    inviteCode?: string;
  }): Promise<{ user: SystemUser; storeId: string }> {
    const json = await this.request<{ success: boolean; user: SystemUser; storeId: string }>('/api/stores/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    this.currentStoreId = json.storeId;
    this.currentUserId = json.user.id;
    return { user: json.user, storeId: json.storeId };
  }

  public static async verifySession(): Promise<SystemUser | null> {
    try {
      const json = await this.request<{ success: boolean; user: SystemUser; storeId: string }>('/api/me', {
        method: 'GET'
      });
      this.currentStoreId = json.storeId;
      this.currentUserId = json.user.id;
      return json.user;
    } catch {
      this.clearLocalSession();
      return null;
    }
  }

  // --- SESSION INIT & REALTIME SSE (Authenticated via HttpOnly cookie — ZERO token in URL!) ---

  public static async init(): Promise<void> {
    if (!this.currentUserId) return;
    await this.fetchLatest();
    this.connectSSE();
  }

  public static disconnectSSE() {
    if (this.eventSource) {
      try {
        this.eventSource.close();
      } catch {
        // ignore
      }
      this.eventSource = null;
    }
    this.isConnected = false;
  }

  private static connectSSE() {
    if (typeof EventSource === 'undefined' || !this.currentUserId) return;
    this.disconnectSSE();

    try {
      const es = new EventSource('/api/events', { withCredentials: true });
      this.eventSource = es;

      es.onopen = () => {
        this.isConnected = true;
        this.notify();
      };

      es.onmessage = event => {
        try {
          const msg = JSON.parse(event.data);
          const { type, payload } = msg;

          if (type === 'CONNECTED') return;

          if (type === 'FULL_SYNC' && payload) {
            this.state = payload;
          } else if (type === 'STORE_INFO_UPDATED' && payload) {
            this.state = { ...this.state, storeInfo: payload };
          } else if (type === 'USERS_UPDATED' && Array.isArray(payload)) {
            this.state = { ...this.state, users: payload };
          } else if (type === 'SUPPLIERS_UPDATED' && Array.isArray(payload)) {
            this.state = { ...this.state, suppliers: payload };
          } else if (type === 'PRODUCTS_UPDATED' && Array.isArray(payload)) {
            this.state = { ...this.state, products: payload };
          } else if (type === 'STOCK_ADJUSTED' && payload) {
            this.state = {
              ...this.state,
              products: payload.products || this.state.products,
              stockMovements: payload.stockMovements || this.state.stockMovements
            };
          } else if (type === 'PRICES_UPDATED' && payload) {
            this.state = {
              ...this.state,
              products: payload.products || this.state.products,
              priceIncreaseLogs: payload.priceIncreaseLogs || this.state.priceIncreaseLogs
            };
          } else if (type === 'SALE_COMPLETED' && payload) {
            const exists = payload.sale && this.state.sales.some(s => s.id === payload.sale.id);
            this.state = {
              ...this.state,
              sales: payload.sale && !exists ? [payload.sale, ...this.state.sales] : this.state.sales,
              products: payload.products || this.state.products,
              customers: payload.customers || this.state.customers,
              customerTransactions: payload.customerTransactions || this.state.customerTransactions,
              cashRegisters: payload.cashRegisters || this.state.cashRegisters,
              stockMovements: payload.stockMovements || this.state.stockMovements
            };
          } else if (type === 'CUSTOMERS_UPDATED' && payload) {
            this.state = {
              ...this.state,
              customers: Array.isArray(payload) ? payload : payload.customers || this.state.customers,
              customerTransactions: payload.customerTransactions || this.state.customerTransactions
            };
          } else if (type === 'CUSTOMER_PAYMENT' && payload) {
            this.state = {
              ...this.state,
              customers: payload.customers || this.state.customers,
              customerTransactions: payload.customerTransactions || this.state.customerTransactions,
              cashRegisters: payload.cashRegisters || this.state.cashRegisters,
              sales: payload.sales || this.state.sales,
              cheques: payload.cheques || this.state.cheques
            };
          } else if (type === 'WITHDRAWAL_REGISTERED' && payload) {
            this.state = {
              ...this.state,
              withdrawals: payload.withdrawals || this.state.withdrawals,
              products: payload.products || this.state.products,
              stockMovements: payload.stockMovements || this.state.stockMovements
            };
          } else if (type === 'CHEQUES_UPDATED' && payload) {
            this.state = {
              ...this.state,
              cheques: Array.isArray(payload) ? payload : payload.cheques || this.state.cheques,
              cashRegisters: payload.cashRegisters || this.state.cashRegisters,
              customers: payload.customers || this.state.customers,
              customerTransactions: payload.customerTransactions || this.state.customerTransactions
            };
          } else if (type === 'CASH_UPDATED' && Array.isArray(payload)) {
            this.state = { ...this.state, cashRegisters: payload };
          } else {
            this.fetchLatest();
            return;
          }

          this.notify();
        } catch (e) {
          console.error('[Realtime] SSE parse error:', e);
        }
      };

      es.onerror = () => {
        this.isConnected = false;
        this.notify();
      };
    } catch (e) {
      console.warn('[Realtime] Failed to initialize SSE stream:', e);
    }
  }

  public static async fetchLatest(): Promise<void> {
    const json = await this.request<{ success: boolean; data: AppState }>('/api/data', { method: 'GET' });
    this.state = json.data;
    this.notify();
  }

  // --- PRODUCTS ---

  public static async saveProduct(product: Product): Promise<Product> {
    const json = await this.request<{ success: boolean; product: Product; data: Product[] }>('/api/products', {
      method: 'POST',
      body: JSON.stringify(product)
    });
    this.state = { ...this.state, products: json.data };
    this.notify();
    return json.product;
  }

  public static async adjustProductStock(
    productId: string,
    params: { type: 'in' | 'out' | 'adjust'; quantity: number; reason: string }
  ): Promise<void> {
    const json = await this.request<{
      success: boolean;
      products: Product[];
      stockMovements: AppState['stockMovements'];
    }>(
      `/api/products/${encodeURIComponent(productId)}/adjust-stock`,
      { method: 'POST', body: JSON.stringify(params) },
      true
    );
    this.state = { ...this.state, products: json.products, stockMovements: json.stockMovements };
    this.notify();
  }

  public static async deleteProduct(id: string): Promise<void> {
    const json = await this.request<{ success: boolean; data: Product[] }>(
      `/api/products/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    this.state = { ...this.state, products: json.data };
    this.notify();
  }

  public static async replaceProducts(products: Product[]): Promise<void> {
    const json = await this.request<{ success: boolean; data: Product[] }>('/api/products/replace', {
      method: 'POST',
      body: JSON.stringify({ products })
    });
    this.state = { ...this.state, products: json.data };
    this.notify();
  }

  // --- SUPPLIERS & GLOBAL PRICE INCREASE ---

  public static async saveSupplier(supplier: Supplier): Promise<Supplier> {
    const json = await this.request<{ success: boolean; supplier: Supplier; data: Supplier[] }>('/api/suppliers', {
      method: 'POST',
      body: JSON.stringify(supplier)
    });
    this.state = { ...this.state, suppliers: json.data };
    this.notify();
    return json.supplier;
  }

  public static async deleteSupplier(id: string): Promise<void> {
    const json = await this.request<{ success: boolean; data: Supplier[] }>(
      `/api/suppliers/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    this.state = { ...this.state, suppliers: json.data };
    this.notify();
  }

  public static async applyGlobalPriceIncrease(params: {
    supplierId: string;
    categoryFilter?: string;
    percentage: number;
    applyToCost: boolean;
    applyToSale: boolean;
    recalculateMargin: boolean;
  }): Promise<{ affectedCount: number }> {
    const json = await this.request<{
      success: boolean;
      affectedCount: number;
      products: Product[];
      priceIncreaseLogs: AppState['priceIncreaseLogs'];
    }>('/api/suppliers/increase-prices', { method: 'POST', body: JSON.stringify(params) }, true);
    this.state = { ...this.state, products: json.products, priceIncreaseLogs: json.priceIncreaseLogs };
    this.notify();
    return { affectedCount: json.affectedCount };
  }

  // --- SALES & CANCELLATION ---

  public static async processSale(sale: Partial<Sale> & { cardSurchargePercent?: number }): Promise<Sale> {
    const json = await this.request<{
      success: boolean;
      sale: Sale;
      products: Product[];
      customers: Customer[];
      customerTransactions: AppState['customerTransactions'];
      cashRegisters: CashRegister[];
      stockMovements: AppState['stockMovements'];
    }>('/api/sales', { method: 'POST', body: JSON.stringify(sale) }, true);

    const exists = this.state.sales.some(s => s.id === json.sale.id);
    this.state = {
      ...this.state,
      sales: exists ? this.state.sales : [json.sale, ...this.state.sales],
      products: json.products,
      customers: json.customers,
      customerTransactions: json.customerTransactions,
      cashRegisters: json.cashRegisters,
      stockMovements: json.stockMovements
    };
    this.notify();
    return json.sale;
  }

  public static async invoiceCustomerService(
    customerId: string,
    params: {
      amount: number;
      concept: string;
      invoiceType: InvoiceType;
      paymentMethod: PaymentMethod;
    }
  ): Promise<Sale> {
    const json = await this.request<{
      success: boolean;
      sale: Sale;
      products: Product[];
      customers: Customer[];
      customerTransactions: AppState['customerTransactions'];
      cashRegisters: CashRegister[];
      stockMovements: AppState['stockMovements'];
    }>(
      `/api/customers/${encodeURIComponent(customerId)}/invoice`,
      { method: 'POST', body: JSON.stringify(params) },
      true
    );

    const exists = this.state.sales.some(s => s.id === json.sale.id);
    this.state = {
      ...this.state,
      sales: exists ? this.state.sales : [json.sale, ...this.state.sales],
      products: json.products,
      customers: json.customers,
      customerTransactions: json.customerTransactions,
      cashRegisters: json.cashRegisters,
      stockMovements: json.stockMovements
    };
    this.notify();
    return json.sale;
  }

  public static async cancelSale(saleId: string, reason: string): Promise<Sale> {
    const json = await this.request<{ success: boolean; sale: Sale; data: AppState }>(
      `/api/sales/${encodeURIComponent(saleId)}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    );
    this.state = json.data;
    this.notify();
    return json.sale;
  }

  // --- CUSTOMERS & PAYMENTS ---

  public static async saveCustomer(customer: Customer): Promise<Customer> {
    const json = await this.request<{
      success: boolean;
      customer: Customer;
      customers: Customer[];
      customerTransactions: AppState['customerTransactions'];
    }>('/api/customers', { method: 'POST', body: JSON.stringify(customer) });
    this.state = {
      ...this.state,
      customers: json.customers,
      customerTransactions: json.customerTransactions
    };
    this.notify();
    return json.customer;
  }

  public static async deleteCustomer(id: string): Promise<void> {
    const json = await this.request<{ success: boolean; data: Customer[] }>(
      `/api/customers/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    this.state = { ...this.state, customers: json.data };
    this.notify();
  }

  public static async registerCustomerPayment(params: {
    customerId: string;
    amount: number;
    paymentMethod: string;
    notes?: string;
    emitReceiptSale?: boolean;
    invoiceType?: InvoiceType;
    chequeData?: {
      number: string;
      bank: string;
      issuerName?: string;
      issuerCuit?: string;
      issueDate?: string;
      dueDate?: string;
      notes?: string;
    };
  }): Promise<{ receiptSale?: Sale }> {
    const json = await this.request<{
      success: boolean;
      receiptSale?: Sale;
      cheques?: Cheque[];
      customers: Customer[];
      customerTransactions: AppState['customerTransactions'];
      cashRegisters: CashRegister[];
      sales: Sale[];
    }>('/api/customers/payment', { method: 'POST', body: JSON.stringify(params) }, true);
    this.state = {
      ...this.state,
      customers: json.customers,
      customerTransactions: json.customerTransactions,
      cashRegisters: json.cashRegisters,
      sales: json.sales,
      cheques: json.cheques || this.state.cheques
    };
    this.notify();
    return { receiptSale: json.receiptSale };
  }

  // --- PAGINATED HISTORY QUERIES (FIN-09) ---

  public static async fetchSalesPage(params: {
    page?: number;
    limit?: number;
    q?: string;
    status?: string;
    paymentMethod?: string;
  } = {}): Promise<{ data: Sale[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.q) qs.set('q', params.q);
    if (params.status) qs.set('status', params.status);
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    const json = await this.request<{
      success: boolean;
      data: Sale[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/api/sales?${qs.toString()}`, { method: 'GET' });
    return { data: json.data, pagination: json.pagination };
  }

  public static async fetchStockMovementsPage(
    page = 1,
    limit = 50
  ): Promise<{ data: AppState['stockMovements']; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
    const json = await this.request<{
      success: boolean;
      data: AppState['stockMovements'];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/api/stock-movements?page=${page}&limit=${limit}`, { method: 'GET' });
    return { data: json.data, pagination: json.pagination };
  }

  public static async fetchCustomerTransactionsPage(
    customerId?: string,
    page = 1,
    limit = 50
  ): Promise<{ data: AppState['customerTransactions']; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
    const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (customerId) qs.set('customerId', customerId);
    const json = await this.request<{
      success: boolean;
      data: AppState['customerTransactions'];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/api/customer-transactions?${qs.toString()}`, { method: 'GET' });
    return { data: json.data, pagination: json.pagination };
  }

  // --- WITHDRAWALS ---

  public static async registerWithdrawal(withdrawal: Partial<CustomerWithdrawal>): Promise<CustomerWithdrawal> {
    const json = await this.request<{
      success: boolean;
      withdrawal: CustomerWithdrawal;
      withdrawals: CustomerWithdrawal[];
      products: Product[];
      stockMovements: AppState['stockMovements'];
    }>('/api/withdrawals', { method: 'POST', body: JSON.stringify(withdrawal) }, true);
    this.state = {
      ...this.state,
      withdrawals: json.withdrawals,
      products: json.products,
      stockMovements: json.stockMovements
    };
    this.notify();
    return json.withdrawal;
  }

  public static async billWithdrawals(
    withdrawalIds: string[],
    invoiceType: InvoiceType = 'FACTURA_B',
    paymentMethod: PaymentMethod = 'current_account'
  ): Promise<Sale[]> {
    const json = await this.request<{ success: boolean; sales: Sale[]; data: AppState }>(
      '/api/withdrawals/bill',
      { method: 'POST', body: JSON.stringify({ withdrawalIds, invoiceType, paymentMethod }) },
      true
    );
    this.state = json.data;
    this.notify();
    return json.sales;
  }

  public static async updateWithdrawalStatus(
    id: string,
    status: 'pending' | 'billed' | 'returned'
  ): Promise<void> {
    const json = await this.request<{ success: boolean; data: AppState }>(
      `/api/withdrawals/${encodeURIComponent(id)}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) }
    );
    this.state = json.data;
    this.notify();
  }

  // --- CHEQUES ---

  public static async saveCheque(cheque: Cheque): Promise<Cheque> {
    const json = await this.request<{
      success: boolean;
      cheque: Cheque;
      cheques: Cheque[];
      cashRegisters: CashRegister[];
      customers: Customer[];
      customerTransactions: AppState['customerTransactions'];
    }>('/api/cheques', { method: 'POST', body: JSON.stringify(cheque) });
    this.state = {
      ...this.state,
      cheques: json.cheques,
      cashRegisters: json.cashRegisters,
      customers: json.customers,
      customerTransactions: json.customerTransactions
    };
    this.notify();
    return json.cheque;
  }

  // --- CASH REGISTERS ---

  public static async openCashRegister(initialAmount: number, notes?: string): Promise<CashRegister> {
    const json = await this.request<{ success: boolean; cashRegister: CashRegister; data: CashRegister[] }>(
      '/api/cash-registers/open',
      { method: 'POST', body: JSON.stringify({ initialAmount, notes }) }
    );
    this.state = { ...this.state, cashRegisters: json.data };
    this.notify();
    return json.cashRegister;
  }

  public static async addCashMovement(params: {
    type: 'in' | 'out';
    amount: number;
    description: string;
    category?: string;
  }): Promise<void> {
    const json = await this.request<{ success: boolean; data: CashRegister[] }>(
      '/api/cash-registers/movement',
      { method: 'POST', body: JSON.stringify(params) },
      true
    );
    this.state = { ...this.state, cashRegisters: json.data };
    this.notify();
  }

  public static async closeCashRegister(actualTotal: number, notes?: string): Promise<CashRegister> {
    const json = await this.request<{ success: boolean; cashRegister: CashRegister; data: CashRegister[] }>(
      '/api/cash-registers/close',
      { method: 'POST', body: JSON.stringify({ actualTotal, notes }) }
    );
    this.state = { ...this.state, cashRegisters: json.data };
    this.notify();
    return json.cashRegister;
  }

  // --- STORE SETTINGS, DEMO RESET & USERS ---

  public static async updateStoreInfo(info: Partial<StoreInfo>): Promise<StoreInfo> {
    const json = await this.request<{ success: boolean; data: StoreInfo }>('/api/store-info', {
      method: 'POST',
      body: JSON.stringify(info)
    });
    this.state = { ...this.state, storeInfo: json.data };
    this.notify();
    return json.data;
  }

  public static async resetDemo(): Promise<void> {
    const json = await this.request<{ success: boolean; data: AppState }>('/api/reset-demo', {
      method: 'POST'
    });
    this.state = json.data;
    this.notify();
  }

  public static async saveUser(user: Partial<SystemUser>): Promise<{ success: boolean; error?: string }> {
    try {
      const json = await this.request<{ success: boolean; data: SystemUser[] }>('/api/users', {
        method: 'POST',
        body: JSON.stringify(user)
      });
      this.state = { ...this.state, users: json.data };
      this.notify();
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e?.message || 'Error al guardar el usuario.' };
    }
  }

  public static async deleteUser(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const json = await this.request<{ success: boolean; data: SystemUser[] }>(
        `/api/users/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      this.state = { ...this.state, users: json.data };
      this.notify();
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e?.message || 'Error al eliminar el usuario.' };
    }
  }
}
