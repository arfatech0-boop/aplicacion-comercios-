export type ProductUnit = 'un' | 'kg' | 'lt' | 'mt' | 'm2' | 'caja' | 'pack' | 'docena' | 'hs' | 'serv' | 'juego';

export type TaxCondition = 'Responsable Inscripto' | 'Monotributo' | 'Exento' | 'Consumidor Final / General';

export type BusinessRubro =
  | 'Supermercado / Almacén'
  | 'Ferretería / Corralón'
  | 'Indumentaria / Calzado'
  | 'Electrónica / Computación'
  | 'Gastronomía / Panadería'
  | 'Autopartes / Repuestos'
  | 'Servicios / Profesional'
  | 'Comercio General / Multirrubro';

export interface Product {
  id: string;
  storeId?: string;
  code: string; // Barcode or SKU
  name: string;
  category: string;
  supplierId: string;
  costPrice: number;
  salePrice: number;
  stock: number;
  minStock: number;
  unit: ProductUnit;
  size?: string;  // Talle / Medida
  color?: string; // Color / Variante
  brand?: string; // Marca / Fabricante
  description?: string;
  archived?: boolean;
  deletedAt?: string;
  updatedAt: string;
}

export interface Supplier {
  id: string;
  storeId?: string;
  name: string;
  cuit: string;
  phone: string;
  email: string;
  contact: string;
  notes?: string;
  archived?: boolean;
  deletedAt?: string;
}

export interface GlobalPriceIncreaseLog {
  id: string;
  storeId?: string;
  supplierId: string;
  supplierName: string;
  categoryFilter?: string;
  percentage: number;
  applyToCost: boolean;
  applyToSale: boolean;
  recalculateMargin: boolean;
  affectedProductsCount: number;
  date: string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export interface Customer {
  id: string;
  storeId?: string;
  name: string;
  dniCuit: string;
  phone: string;
  email: string;
  address: string;
  creditLimit: number;
  currentBalance: number; // Positive = owes money, Negative = credit in favor
  notes?: string;
  archived?: boolean;
  deletedAt?: string;
  updatedAt: string;
}

export type CustomerTransactionType = 'sale' | 'payment' | 'adjustment' | 'withdrawal_billing' | 'cancellation';

export interface CustomerTransaction {
  id: string;
  storeId?: string;
  customerId: string;
  type: CustomerTransactionType;
  amount: number;
  balanceAfter: number;
  date: string;
  description: string;
  saleId?: string;
  withdrawalId?: string;
  receiptNumber?: string;
  paymentMethod?: PaymentMethod | string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export type WithdrawalStatus = 'pending' | 'billed' | 'returned';

export interface WithdrawalItem {
  productId: string;
  productCode: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  unit?: ProductUnit;
}

export interface CustomerWithdrawal {
  id: string;
  storeId?: string;
  withdrawalNumber: string;
  customerId: string;
  customerName: string;
  date: string;
  items: WithdrawalItem[];
  totalAmount: number;
  status: WithdrawalStatus;
  billedSaleId?: string;
  notes?: string;
  authorizedBy?: string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'cheque' | 'current_account' | 'mixed';

export type InvoiceType = 'FACTURA_A' | 'FACTURA_B' | 'FACTURA_C' | 'TICKET_X' | 'REMITO';

export interface SaleItem {
  productId: string;
  code: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  costPrice: number;
  subtotal: number;
  unit?: ProductUnit;
}

export interface Sale {
  id: string;
  storeId?: string;
  invoiceNumber: string; // e.g., FC-0001-00001234
  invoiceType?: InvoiceType;
  cae?: string;
  caeDueDate?: string;
  isFiscalAuthorized?: boolean;
  customerCuitDni?: string;
  customerTaxCondition?: TaxCondition;
  date: string;
  customerId?: string;
  customerName?: string;
  items: SaleItem[];
  subtotal: number;
  discount: number;
  surcharge?: number;
  cardBankName?: string;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  paymentsBreakdown?: { method: PaymentMethod; amount: number }[];
  notes?: string;
  status: 'completed' | 'cancelled';
  cancelledAt?: string;
  cancelledBy?: string;
  cancellationReason?: string;
  linkedChequeId?: string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export type ChequeStatus = 'pending' | 'in_wallet' | 'deposited' | 'cashed' | 'endorsed' | 'rejected';

export interface Cheque {
  id: string;
  storeId?: string;
  number: string;
  bank: string;
  issuerName: string;
  issuerCuit?: string;
  customerId?: string;
  customerName?: string;
  amount: number;
  issueDate: string;
  dueDate: string;
  status: ChequeStatus;
  notes?: string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export interface CashMovement {
  id: string;
  type: 'in' | 'out';
  amount: number;
  description: string;
  category: 'sale' | 'customer_payment' | 'supplier_payment' | 'expense' | 'withdrawal' | 'cheque' | 'cancellation' | 'other';
  date: string;
  paymentMethod: PaymentMethod;
  createdByUserId?: string;
  createdByUserName?: string;
}

export interface CashRegister {
  id: string;
  storeId?: string;
  openDate: string;
  closeDate?: string;
  initialAmount: number;
  cashSales: number;
  accountPayments: number;
  cashExpenses: number;
  expectedTotal: number;
  actualTotal?: number;
  difference?: number;
  status: 'open' | 'closed';
  movements: CashMovement[];
  notes?: string;
  openedByUserId?: string;
  closedByUserId?: string;
}

export interface StockMovement {
  id: string;
  storeId?: string;
  productId: string;
  productName: string;
  type: 'in' | 'out' | 'adjust' | 'sale' | 'withdrawal' | 'return' | 'cancellation';
  quantity: number;
  previousStock: number;
  newStock: number;
  date: string;
  reason: string;
  createdByUserId?: string;
  createdByUserName?: string;
}

export interface CardInterestPlan {
  id: string;
  name: string;
  surchargePercent: number;
  description?: string;
}

export interface StoreInfo {
  storeId?: string;
  name: string;
  cuit: string;
  taxCondition: TaxCondition;
  businessType: BusinessRubro;
  address: string;
  phone: string;
  email: string;
  invoicePrefix: string;
  currencySymbol: string;
  defaultTaxRate: number;
  cashDiscountPercent: number;
  cardSurchargePercent: number;
  receiptHeaderMessage: string;
  customCategories: string[];
  defaultCounterInvoiceType?: InvoiceType;
  defaultCurrentAccountInvoiceType?: InvoiceType;
  defaultRespInscriptoInvoiceType?: InvoiceType;
  afipPointOfSale?: string;
  cardInterestPlans?: CardInterestPlan[];
}

export interface StoreAccount {
  id: string;
  name: string;
  cuit: string;
  businessType: BusinessRubro;
  address: string;
  phone: string;
  email: string;
  active: boolean;
  createdAt: string;
}

export interface PublicStoreOption {
  id: string;
  name: string;
  businessType: BusinessRubro;
  active: boolean;
}

export interface StoreCounters {
  invoiceSeq: number;
  withdrawalSeq: number;
}

export type UserRole = 'admin' | 'cashier' | 'manager';

export interface SystemUser {
  id: string;
  storeId: string;
  username: string;
  password?: string; // Never sent back from backend in responses
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  lastLogin?: string;
}

export interface AppState {
  currentStoreId?: string;
  currentUserId?: string;
  stores?: StoreAccount[];
  storeInfos?: Record<string, StoreInfo>;
  counters?: Record<string, StoreCounters>;
  storeInfo: StoreInfo;
  products: Product[];
  suppliers: Supplier[];
  priceIncreaseLogs: GlobalPriceIncreaseLog[];
  customers: Customer[];
  customerTransactions: CustomerTransaction[];
  withdrawals: CustomerWithdrawal[];
  sales: Sale[];
  cheques: Cheque[];
  cashRegisters: CashRegister[];
  stockMovements: StockMovement[];
  users: SystemUser[];
}
