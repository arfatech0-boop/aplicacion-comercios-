import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  AppState,
  Product,
  Supplier,
  Customer,
  Sale,
  CustomerWithdrawal,
  Cheque,
  CashRegister,
  CustomerTransaction,
  StockMovement,
  GlobalPriceIncreaseLog,
  StoreInfo,
  StoreAccount,
  StoreCounters,
  SystemUser
} from '../types';
import dotenv from 'dotenv';

dotenv.config();

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';

export const supabase: SupabaseClient | null =
  SUPABASE_URL && SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY) : null;

export interface DeletedIdsBatch {
  users?: string[];
  suppliers?: string[];
  products?: string[];
  customers?: string[];
  cheques?: string[];
}

function toNumberPreservingZero(val: unknown, fallback: number): number {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toTimestampOrNull(val: unknown): string | null {
  if (typeof val !== 'string' || !val.trim()) return null;
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toTimestampOrNow(val: unknown): string {
  return toTimestampOrNull(val) || new Date().toISOString();
}

export class SupabaseService {
  // Serialized mutex queue prevents overlapping concurrent cloud writes from racing out-of-order
  private static writeQueue: Promise<any> = Promise.resolve();

  public static isConfigured(): boolean {
    return supabase !== null;
  }

  public static syncStoreSlice(
    storeId: string,
    state: AppState,
    deleted?: DeletedIdsBatch
  ): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return Promise.resolve({ ok: true });

    const run = async (): Promise<{ ok: boolean; error?: string }> => {
      const storeOnlyState: AppState = {
        ...state,
        stores: (state.stores || []).filter(s => s.id === storeId),
        storeInfos: state.storeInfos?.[storeId] ? { [storeId]: state.storeInfos[storeId] } : {},
        users: state.users.filter(u => u.storeId === storeId),
        suppliers: state.suppliers.filter(s => s.storeId === storeId),
        products: state.products.filter(p => p.storeId === storeId),
        customers: state.customers.filter(c => c.storeId === storeId),
        customerTransactions: state.customerTransactions.filter(t => t.storeId === storeId),
        withdrawals: state.withdrawals.filter(w => w.storeId === storeId),
        sales: state.sales.filter(s => s.storeId === storeId),
        cheques: state.cheques.filter(c => c.storeId === storeId),
        cashRegisters: state.cashRegisters.filter(cr => cr.storeId === storeId),
        stockMovements: state.stockMovements.filter(sm => sm.storeId === storeId),
        priceIncreaseLogs: state.priceIncreaseLogs.filter(l => l.storeId === storeId)
      };

      const res = await this.syncAppState(storeOnlyState);
      if (!res.ok) return res;

      // Propagate physical deletions so deleted rows never reappear as zombies after restart
      if (deleted) {
        const delEntries: Array<[string, string[] | undefined]> = [
          ['users', deleted.users],
          ['suppliers', deleted.suppliers],
          ['products', deleted.products],
          ['customers', deleted.customers],
          ['cheques', deleted.cheques]
        ];
        for (const [table, ids] of delEntries) {
          if (ids && ids.length > 0) {
            const { error } = await supabase!.from(table).delete().eq('store_id', storeId).in('id', ids);
            if (error) {
              console.error(`[SupabaseService] Delete sync error on ${table}:`, error.message);
              return { ok: false, error: `${table} delete: ${error.message}` };
            }
          }
        }
      }
      return { ok: true };
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  public static purgeStoreOperationalData(storeId: string): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return Promise.resolve({ ok: true });

    const run = async (): Promise<{ ok: boolean; error?: string }> => {
      // FK-safe deletion order (customer_transactions references customers with ON DELETE RESTRICT)
      const tables = [
        'customer_transactions',
        'sales',
        'withdrawals',
        'cheques',
        'cash_registers',
        'stock_movements',
        'price_increase_logs',
        'products',
        'suppliers',
        'customers'
      ];
      for (const table of tables) {
        const { error } = await supabase!.from(table).delete().eq('store_id', storeId);
        if (error) {
          console.error(`[SupabaseService] Purge error on ${table}:`, error.message);
          return { ok: false, error: `${table} purge: ${error.message}` };
        }
      }
      return { ok: true };
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  private static async fetchAllRows(table: string): Promise<{ data: any[]; error: { message: string } | null }> {
    if (!supabase) return { data: [], error: null };
    const pageSize = 1000;
    const all: any[] = [];
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select('*')
        .range(from, from + pageSize - 1);

      if (error) return { data: all, error };
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < pageSize) break;
      from += pageSize;
    }

    return { data: all, error: null };
  }

  public static async fetchAppState(): Promise<AppState | null> {
    if (!supabase) return null;

    try {
      const [
        storesRes,
        storeInfoRes,
        usersRes,
        suppliersRes,
        productsRes,
        customersRes,
        customerTxsRes,
        withdrawalsRes,
        salesRes,
        chequesRes,
        cashRes,
        stockMovementsRes,
        logsRes
      ] = await Promise.all([
        this.fetchAllRows('stores'),
        this.fetchAllRows('store_info'),
        this.fetchAllRows('users'),
        this.fetchAllRows('suppliers'),
        this.fetchAllRows('products'),
        this.fetchAllRows('customers'),
        this.fetchAllRows('customer_transactions'),
        this.fetchAllRows('withdrawals'),
        this.fetchAllRows('sales'),
        this.fetchAllRows('cheques'),
        this.fetchAllRows('cash_registers'),
        this.fetchAllRows('stock_movements'),
        this.fetchAllRows('price_increase_logs')
      ]);

      if (storesRes.error) {
        console.warn('[SupabaseService] Fetch skipped/error:', storesRes.error.message);
        return null;
      }

      const stores: StoreAccount[] = (storesRes.data || []).map((st: any) => ({
        id: st.id,
        name: st.name,
        cuit: st.cuit || '',
        businessType: st.business_type || 'Comercio General / Multirrubro',
        address: st.address || '',
        phone: st.phone || '',
        email: st.email || '',
        active: st.active ?? true,
        createdAt: st.created_at || new Date().toISOString()
      }));

      if (stores.length === 0) return null;

      const counters: Record<string, StoreCounters> = {};
      (storesRes.data || []).forEach((st: any) => {
        counters[st.id] = {
          invoiceSeq: toNumberPreservingZero(st.invoice_seq, 1051),
          withdrawalSeq: toNumberPreservingZero(st.withdrawal_seq, 45)
        };
      });

      const storeInfos: Record<string, StoreInfo> = {};
      (storeInfoRes.data || []).forEach((si: any) => {
        const key = si.store_id || si.id || stores[0].id;
        storeInfos[key] = {
          storeId: key,
          name: si.name,
          cuit: si.cuit || '',
          taxCondition: si.tax_condition || 'Responsable Inscripto',
          businessType: si.business_type || 'Comercio General / Multirrubro',
          address: si.address || '',
          phone: si.phone || '',
          email: si.email || '',
          invoicePrefix: si.invoice_prefix || '0001',
          currencySymbol: si.currency_symbol || '$',
          defaultTaxRate: toNumberPreservingZero(si.default_tax_rate, 21),
          cashDiscountPercent: toNumberPreservingZero(si.cash_discount_percent, 5),
          cardSurchargePercent: toNumberPreservingZero(si.card_surcharge_percent, 10),
          receiptHeaderMessage: si.receipt_header_message || '',
          customCategories: si.custom_categories || [],
          cardInterestPlans: si.card_interest_plans || [],
          defaultCounterInvoiceType: si.default_counter_invoice_type || 'FACTURA_B',
          defaultCurrentAccountInvoiceType: si.default_current_account_invoice_type || 'REMITO',
          defaultRespInscriptoInvoiceType: si.default_resp_inscripto_invoice_type || 'FACTURA_A',
          afipPointOfSale: si.afip_point_of_sale || '0001'
        };
      });

      const defaultStoreId = stores[0].id;
      const defaultStoreInfo = storeInfos[defaultStoreId] || Object.values(storeInfos)[0] || ({} as StoreInfo);

      const users: SystemUser[] = (usersRes.data || []).map((u: any) => ({
        id: u.id,
        storeId: u.store_id || defaultStoreId,
        username: u.username,
        password: u.password,
        name: u.name,
        role: u.role,
        active: u.active ?? true,
        createdAt: u.created_at,
        lastLogin: u.last_login
      }));

      const suppliers: Supplier[] = (suppliersRes.data || []).map((s: any) => ({
        id: s.id,
        storeId: s.store_id || defaultStoreId,
        name: s.name,
        cuit: s.cuit || '',
        phone: s.phone || '',
        email: s.email || '',
        contact: s.contact || '',
        notes: s.notes,
        archived: s.archived ?? false,
        deletedAt: s.deleted_at
      }));

      const products: Product[] = (productsRes.data || []).map((p: any) => ({
        id: p.id,
        storeId: p.store_id || defaultStoreId,
        code: p.code,
        name: p.name,
        category: p.category,
        supplierId: p.supplier_id || '',
        costPrice: toNumberPreservingZero(p.cost_price, 0),
        salePrice: toNumberPreservingZero(p.sale_price, 0),
        stock: toNumberPreservingZero(p.stock, 0),
        minStock: toNumberPreservingZero(p.min_stock, 5),
        unit: p.unit || 'un',
        size: p.size || '',
        color: p.color || '',
        brand: p.brand || '',
        description: p.description || '',
        archived: p.archived ?? false,
        deletedAt: p.deleted_at,
        updatedAt: p.updated_at
      }));

      const customers: Customer[] = (customersRes.data || []).map((c: any) => ({
        id: c.id,
        storeId: c.store_id || defaultStoreId,
        name: c.name,
        dniCuit: c.dni_cuit || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        creditLimit: Number(c.credit_limit) || 0,
        currentBalance: Number(c.current_balance) || 0,
        notes: c.notes,
        archived: c.archived ?? false,
        deletedAt: c.deleted_at,
        updatedAt: c.updated_at
      }));

      const customerTransactions: CustomerTransaction[] = (customerTxsRes.data || []).map((t: any) => ({
        id: t.id,
        storeId: t.store_id || defaultStoreId,
        customerId: t.customer_id,
        type: t.type,
        amount: Number(t.amount) || 0,
        balanceAfter: Number(t.balance_after) || 0,
        date: t.date,
        description: t.description || '',
        receiptNumber: t.receipt_number,
        saleId: t.sale_id,
        withdrawalId: t.withdrawal_id,
        paymentMethod: t.payment_method,
        createdByUserId: t.created_by_user_id,
        createdByUserName: t.created_by_user_name
      }));

      const withdrawals: CustomerWithdrawal[] = (withdrawalsRes.data || []).map((w: any) => ({
        id: w.id,
        storeId: w.store_id || defaultStoreId,
        withdrawalNumber: w.withdrawal_number,
        customerId: w.customer_id,
        customerName: w.customer_name,
        date: w.date,
        items: w.items || [],
        totalAmount: Number(w.total_amount) || 0,
        status: w.status,
        billedSaleId: w.billed_sale_id,
        notes: w.notes,
        authorizedBy: w.authorized_by,
        createdByUserId: w.created_by_user_id,
        createdByUserName: w.created_by_user_name
      }));

      const sales: Sale[] = (salesRes.data || []).map((s: any) => ({
        id: s.id,
        storeId: s.store_id || defaultStoreId,
        invoiceNumber: s.invoice_number,
        invoiceType: s.invoice_type,
        cae: s.cae,
        caeDueDate: s.cae_due_date,
        isFiscalAuthorized: s.is_fiscal_authorized ?? false,
        customerCuitDni: s.customer_cuit_dni,
        customerTaxCondition: s.customer_tax_condition,
        date: s.date,
        customerId: s.customer_id,
        customerName: s.customer_name,
        items: s.items || [],
        subtotal: Number(s.subtotal) || 0,
        discount: Number(s.discount) || 0,
        surcharge: Number(s.surcharge) || 0,
        cardBankName: s.card_bank_name,
        totalAmount: Number(s.total_amount) || 0,
        paymentMethod: s.payment_method || 'cash',
        paymentsBreakdown: s.payments_breakdown || undefined,
        notes: s.notes,
        status: s.status || 'completed',
        cancelledAt: s.cancelled_at,
        cancelledBy: s.cancelled_by,
        cancellationReason: s.cancellation_reason,
        linkedChequeId: s.linked_cheque_id || undefined,
        createdByUserId: s.created_by_user_id,
        createdByUserName: s.created_by_user_name
      }));

      const cheques: Cheque[] = (chequesRes.data || []).map((c: any) => ({
        id: c.id,
        storeId: c.store_id || defaultStoreId,
        number: c.number,
        bank: c.bank,
        issuerName: c.issuer_name,
        issuerCuit: c.issuer_cuit,
        customerId: c.customer_id,
        customerName: c.customer_name,
        amount: Number(c.amount) || 0,
        issueDate: c.issue_date,
        dueDate: c.due_date,
        status: c.status,
        notes: c.notes,
        createdByUserId: c.created_by_user_id,
        createdByUserName: c.created_by_user_name
      }));

      const cashRegisters: CashRegister[] = (cashRes.data || []).map((c: any) => ({
        id: c.id,
        storeId: c.store_id || defaultStoreId,
        openDate: c.open_date,
        closeDate: c.close_date,
        initialAmount: Number(c.initial_amount) || 0,
        cashSales: Number(c.cash_sales) || 0,
        accountPayments: Number(c.account_payments) || 0,
        cashExpenses: Number(c.cash_expenses) || 0,
        expectedTotal: Number(c.expected_total) || 0,
        actualTotal: c.actual_total !== null && c.actual_total !== undefined ? Number(c.actual_total) : undefined,
        difference: c.difference !== null && c.difference !== undefined ? Number(c.difference) : undefined,
        status: c.status,
        movements: c.movements || [],
        notes: c.notes,
        openedByUserId: c.opened_by_user_id,
        closedByUserId: c.closed_by_user_id
      }));

      const stockMovements: StockMovement[] = (stockMovementsRes.data || []).map((sm: any) => ({
        id: sm.id,
        storeId: sm.store_id || defaultStoreId,
        productId: sm.product_id,
        productName: sm.product_name,
        type: sm.type,
        quantity: Number(sm.quantity) || 0,
        previousStock: Number(sm.previous_stock) || 0,
        newStock: Number(sm.new_stock) || 0,
        date: sm.date,
        reason: sm.reason || '',
        createdByUserId: sm.created_by_user_id,
        createdByUserName: sm.created_by_user_name
      }));

      const priceIncreaseLogs: GlobalPriceIncreaseLog[] = (logsRes.data || []).map((l: any) => ({
        id: l.id,
        storeId: l.store_id || defaultStoreId,
        supplierId: l.supplier_id,
        supplierName: l.supplier_name,
        categoryFilter: l.category_filter,
        percentage: Number(l.percentage) || 0,
        applyToCost: l.apply_to_cost,
        applyToSale: l.apply_to_sale,
        recalculateMargin: l.recalculate_margin,
        affectedProductsCount: l.affected_products_count || 0,
        date: l.date,
        createdByUserId: l.created_by_user_id,
        createdByUserName: l.created_by_user_name
      }));

      return {
        stores,
        storeInfos,
        counters,
        storeInfo: defaultStoreInfo,
        users,
        suppliers,
        products,
        customers,
        customerTransactions,
        withdrawals,
        sales,
        cheques,
        cashRegisters,
        stockMovements,
        priceIncreaseLogs
      };
    } catch (e) {
      console.warn('[SupabaseService] Fetch failed:', e);
      return null;
    }
  }

  public static async syncAppState(state: AppState): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return { ok: true };

    try {
      const stores = state.stores || [];
      if (stores.length > 0) {
        const { error } = await supabase.from('stores').upsert(
          stores.map(st => ({
            id: st.id,
            name: st.name,
            cuit: st.cuit,
            business_type: st.businessType,
            address: st.address,
            phone: st.phone,
            email: st.email,
            active: st.active,
            invoice_seq: state.counters?.[st.id]?.invoiceSeq ?? 1051,
            withdrawal_seq: state.counters?.[st.id]?.withdrawalSeq ?? 45,
            created_at: toTimestampOrNow(st.createdAt)
          }))
        );
        if (error) throw new Error(`stores: ${error.message}`);
      }

      const storeInfos = Object.entries(state.storeInfos || {});
      if (storeInfos.length > 0) {
        const { error } = await supabase.from('store_info').upsert(
          storeInfos.map(([storeId, info]) => ({
            store_id: storeId,
            name: info.name,
            cuit: info.cuit,
            tax_condition: info.taxCondition,
            business_type: info.businessType,
            address: info.address,
            phone: info.phone,
            email: info.email,
            invoice_prefix: info.invoicePrefix,
            currency_symbol: info.currencySymbol,
            default_tax_rate: info.defaultTaxRate,
            cash_discount_percent: info.cashDiscountPercent,
            card_surcharge_percent: info.cardSurchargePercent,
            receipt_header_message: info.receiptHeaderMessage,
            custom_categories: info.customCategories || [],
            card_interest_plans: info.cardInterestPlans || [],
            default_counter_invoice_type: info.defaultCounterInvoiceType,
            default_current_account_invoice_type: info.defaultCurrentAccountInvoiceType,
            default_resp_inscripto_invoice_type: info.defaultRespInscriptoInvoiceType,
            afip_point_of_sale: info.afipPointOfSale
          }))
        );
        if (error) throw new Error(`store_info: ${error.message}`);
      }

      const upsertBatch = async (table: string, rows: any[]) => {
        if (rows.length === 0) return;
        const { error } = await supabase!.from(table).upsert(rows);
        if (error) throw new Error(`${table}: ${error.message}`);
      };

      await upsertBatch(
        'users',
        state.users.map(u => ({
          id: u.id,
          store_id: u.storeId,
          username: u.username,
          password: u.password || '',
          name: u.name,
          role: u.role,
          active: u.active,
          created_at: toTimestampOrNow(u.createdAt),
          last_login: toTimestampOrNull(u.lastLogin)
        }))
      );

      await upsertBatch(
        'suppliers',
        state.suppliers.map(s => ({
          id: s.id,
          store_id: s.storeId,
          name: s.name,
          cuit: s.cuit,
          phone: s.phone,
          email: s.email,
          contact: s.contact,
          notes: s.notes || null,
          archived: s.archived ?? false,
          deleted_at: s.deletedAt || null
        }))
      );

      await upsertBatch(
        'products',
        state.products.map(p => ({
          id: p.id,
          store_id: p.storeId,
          code: p.code,
          name: p.name,
          category: p.category,
          supplier_id: p.supplierId || null,
          cost_price: p.costPrice,
          sale_price: p.salePrice,
          stock: p.stock,
          min_stock: p.minStock,
          unit: p.unit,
          size: p.size || null,
          color: p.color || null,
          brand: p.brand || null,
          description: p.description || null,
          archived: p.archived ?? false,
          deleted_at: toTimestampOrNull(p.deletedAt),
          updated_at: toTimestampOrNow(p.updatedAt)
        }))
      );

      await upsertBatch(
        'customers',
        state.customers.map(c => ({
          id: c.id,
          store_id: c.storeId,
          name: c.name,
          dni_cuit: c.dniCuit,
          phone: c.phone,
          email: c.email,
          address: c.address,
          credit_limit: c.creditLimit,
          current_balance: c.currentBalance,
          notes: c.notes || null,
          archived: c.archived ?? false,
          deleted_at: toTimestampOrNull(c.deletedAt),
          updated_at: toTimestampOrNow(c.updatedAt)
        }))
      );

      await upsertBatch(
        'customer_transactions',
        state.customerTransactions.map(t => ({
          id: t.id,
          store_id: t.storeId,
          customer_id: t.customerId,
          type: t.type,
          amount: t.amount,
          balance_after: t.balanceAfter,
          date: t.date,
          description: t.description,
          receipt_number: t.receiptNumber || null,
          sale_id: t.saleId || null,
          withdrawal_id: t.withdrawalId || null,
          payment_method: t.paymentMethod || null,
          created_by_user_id: t.createdByUserId || null,
          created_by_user_name: t.createdByUserName || null
        }))
      );

      await upsertBatch(
        'withdrawals',
        state.withdrawals.map(w => ({
          id: w.id,
          store_id: w.storeId,
          withdrawal_number: w.withdrawalNumber,
          customer_id: w.customerId,
          customer_name: w.customerName,
          date: w.date,
          items: w.items,
          total_amount: w.totalAmount,
          status: w.status,
          billed_sale_id: w.billedSaleId || null,
          notes: w.notes || null,
          authorized_by: w.authorizedBy || null,
          created_by_user_id: w.createdByUserId || null,
          created_by_user_name: w.createdByUserName || null
        }))
      );

      await upsertBatch(
        'sales',
        state.sales.map(s => ({
          id: s.id,
          store_id: s.storeId,
          invoice_number: s.invoiceNumber,
          invoice_type: s.invoiceType || null,
          cae: s.cae || null,
          cae_due_date: s.caeDueDate || null,
          is_fiscal_authorized: s.isFiscalAuthorized ?? false,
          customer_cuit_dni: s.customerCuitDni || null,
          customer_tax_condition: s.customerTaxCondition || null,
          date: s.date,
          customer_id: s.customerId || null,
          customer_name: s.customerName || null,
          items: s.items,
          subtotal: s.subtotal,
          discount: s.discount,
          surcharge: s.surcharge || 0,
          card_bank_name: s.cardBankName || null,
          total_amount: s.totalAmount,
          payment_method: s.paymentMethod,
          payments_breakdown: s.paymentsBreakdown || null,
          notes: s.notes || null,
          status: s.status,
          cancelled_at: toTimestampOrNull(s.cancelledAt),
          cancelled_by: s.cancelledBy || null,
          cancellation_reason: s.cancellationReason || null,
          linked_cheque_id: s.linkedChequeId || null,
          created_by_user_id: s.createdByUserId || null,
          created_by_user_name: s.createdByUserName || null
        }))
      );

      await upsertBatch(
        'cheques',
        state.cheques.map(c => ({
          id: c.id,
          store_id: c.storeId,
          number: c.number,
          bank: c.bank,
          issuer_name: c.issuerName,
          issuer_cuit: c.issuerCuit || null,
          customer_id: c.customerId || null,
          customer_name: c.customerName || null,
          amount: c.amount,
          issue_date: toTimestampOrNull(c.issueDate),
          due_date: toTimestampOrNull(c.dueDate),
          status: c.status,
          notes: c.notes || null,
          created_by_user_id: c.createdByUserId || null,
          created_by_user_name: c.createdByUserName || null
        }))
      );

      await upsertBatch(
        'cash_registers',
        state.cashRegisters.map(c => ({
          id: c.id,
          store_id: c.storeId,
          open_date: c.openDate,
          close_date: c.closeDate || null,
          initial_amount: c.initialAmount,
          cash_sales: c.cashSales,
          account_payments: c.accountPayments,
          cash_expenses: c.cashExpenses,
          expected_total: c.expectedTotal,
          actual_total: c.actualTotal ?? null,
          difference: c.difference ?? null,
          status: c.status,
          movements: c.movements,
          notes: c.notes || null,
          opened_by_user_id: c.openedByUserId || null,
          closed_by_user_id: c.closedByUserId || null
        }))
      );

      await upsertBatch(
        'stock_movements',
        state.stockMovements.map(sm => ({
          id: sm.id,
          store_id: sm.storeId,
          product_id: sm.productId,
          product_name: sm.productName,
          type: sm.type,
          quantity: sm.quantity,
          previous_stock: sm.previousStock,
          new_stock: sm.newStock,
          date: sm.date,
          reason: sm.reason,
          created_by_user_id: sm.createdByUserId || null,
          created_by_user_name: sm.createdByUserName || null
        }))
      );

      await upsertBatch(
        'price_increase_logs',
        state.priceIncreaseLogs.map(l => ({
          id: l.id,
          store_id: l.storeId,
          supplier_id: l.supplierId,
          supplier_name: l.supplierName,
          category_filter: l.categoryFilter || null,
          percentage: l.percentage,
          apply_to_cost: l.applyToCost,
          apply_to_sale: l.applyToSale,
          recalculate_margin: l.recalculateMargin,
          affected_products_count: l.affectedProductsCount,
          date: l.date,
          created_by_user_id: l.createdByUserId || null,
          created_by_user_name: l.createdByUserName || null
        }))
      );

      return { ok: true };
    } catch (e: any) {
      console.error('[SupabaseService] Sync failed:', e?.message || e);
      return { ok: false, error: e?.message || 'Supabase sync error' };
    }
  }
}
