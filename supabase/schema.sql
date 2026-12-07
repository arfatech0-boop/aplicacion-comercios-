-- Multi-Tenant Production SQL Migration Schema for GestiónComercio Pro (Supabase / PostgreSQL)

-- 0. STORES (TENANTS)
CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cuit TEXT,
  business_type TEXT NOT NULL DEFAULT 'Comercio General / Multirrubro',
  address TEXT,
  phone TEXT,
  email TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  invoice_seq INTEGER NOT NULL DEFAULT 1051,
  withdrawal_seq INTEGER NOT NULL DEFAULT 45,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. STORE INFO (1:1 per store)
CREATE TABLE IF NOT EXISTS store_info (
  store_id TEXT PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  cuit TEXT,
  tax_condition TEXT DEFAULT 'Responsable Inscripto',
  business_type TEXT DEFAULT 'Comercio General / Multirrubro',
  address TEXT,
  phone TEXT,
  email TEXT,
  invoice_prefix TEXT DEFAULT '0001',
  currency_symbol TEXT DEFAULT '$',
  default_tax_rate NUMERIC DEFAULT 21,
  cash_discount_percent NUMERIC DEFAULT 5,
  card_surcharge_percent NUMERIC DEFAULT 10,
  receipt_header_message TEXT,
  custom_categories JSONB DEFAULT '[]'::jsonb,
  card_interest_plans JSONB DEFAULT '[]'::jsonb,
  default_counter_invoice_type TEXT DEFAULT 'FACTURA_B',
  default_current_account_invoice_type TEXT DEFAULT 'REMITO',
  default_resp_inscripto_invoice_type TEXT DEFAULT 'FACTURA_A',
  afip_point_of_sale TEXT DEFAULT '0001'
);

-- 2. USERS (Scoped per store, password stores salted scrypt hash)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('admin', 'manager', 'cashier')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login TIMESTAMPTZ,
  UNIQUE (store_id, username)
);
CREATE INDEX IF NOT EXISTS idx_users_store_id ON users(store_id);

-- 3. SUPPLIERS
CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  cuit TEXT,
  phone TEXT,
  email TEXT,
  contact TEXT,
  notes TEXT,
  archived BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_suppliers_store_id ON suppliers(store_id);

-- 4. PRODUCTS
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  supplier_id TEXT,
  cost_price NUMERIC NOT NULL DEFAULT 0,
  sale_price NUMERIC NOT NULL DEFAULT 0,
  stock NUMERIC NOT NULL DEFAULT 0,
  min_stock NUMERIC NOT NULL DEFAULT 5,
  unit TEXT NOT NULL DEFAULT 'un',
  size TEXT,
  color TEXT,
  brand TEXT,
  description TEXT,
  archived BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_store_code ON products(store_id, code);

-- 5. CUSTOMERS
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dni_cuit TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  credit_limit NUMERIC NOT NULL DEFAULT 0,
  current_balance NUMERIC NOT NULL DEFAULT 0,
  notes TEXT,
  archived BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customers_store_id ON customers(store_id);

-- 6. CUSTOMER TRANSACTIONS (RESTRICT delete to preserve accounting ledger)
CREATE TABLE IF NOT EXISTS customer_transactions (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  balance_after NUMERIC NOT NULL DEFAULT 0,
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  description TEXT,
  receipt_number TEXT,
  sale_id TEXT,
  withdrawal_id TEXT,
  payment_method TEXT,
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_customer_tx_store_id ON customer_transactions(store_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_customer_tx_customer ON customer_transactions(store_id, customer_id);

-- 7. WITHDRAWALS
CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  withdrawal_number TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_amount NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  billed_sale_id TEXT,
  notes TEXT,
  authorized_by TEXT,
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_store_id ON withdrawals(store_id, date DESC);

-- 8. SALES
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  invoice_type TEXT,
  cae TEXT,
  cae_due_date TEXT,
  is_fiscal_authorized BOOLEAN NOT NULL DEFAULT false,
  customer_cuit_dni TEXT,
  customer_tax_condition TEXT,
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  customer_id TEXT,
  customer_name TEXT,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC NOT NULL DEFAULT 0,
  discount NUMERIC NOT NULL DEFAULT 0,
  surcharge NUMERIC NOT NULL DEFAULT 0,
  card_bank_name TEXT,
  total_amount NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  payments_breakdown JSONB,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  cancelled_at TIMESTAMPTZ,
  cancelled_by TEXT,
  cancellation_reason TEXT,
  linked_cheque_id TEXT,
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_sales_store_id ON sales(store_id, date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_store_invoice ON sales(store_id, invoice_number);

-- 9. CHEQUES
CREATE TABLE IF NOT EXISTS cheques (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  bank TEXT NOT NULL,
  issuer_name TEXT NOT NULL,
  issuer_cuit TEXT,
  customer_id TEXT,
  customer_name TEXT,
  amount NUMERIC NOT NULL DEFAULT 0,
  issue_date TIMESTAMPTZ,
  due_date TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'in_wallet',
  notes TEXT,
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_cheques_store_id ON cheques(store_id);

-- 10. CASH REGISTERS
CREATE TABLE IF NOT EXISTS cash_registers (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  open_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  close_date TIMESTAMPTZ,
  initial_amount NUMERIC NOT NULL DEFAULT 0,
  cash_sales NUMERIC NOT NULL DEFAULT 0,
  account_payments NUMERIC NOT NULL DEFAULT 0,
  cash_expenses NUMERIC NOT NULL DEFAULT 0,
  expected_total NUMERIC NOT NULL DEFAULT 0,
  actual_total NUMERIC,
  difference NUMERIC,
  status TEXT NOT NULL DEFAULT 'open',
  movements JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  opened_by_user_id TEXT,
  closed_by_user_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_cash_registers_store_id ON cash_registers(store_id, open_date DESC);

-- 11. STOCK MOVEMENTS
CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  type TEXT NOT NULL,
  quantity NUMERIC NOT NULL DEFAULT 0,
  previous_stock NUMERIC NOT NULL DEFAULT 0,
  new_stock NUMERIC NOT NULL DEFAULT 0,
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reason TEXT,
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_id ON stock_movements(store_id, date DESC);

-- 12. PRICE INCREASE LOGS
CREATE TABLE IF NOT EXISTS price_increase_logs (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  category_filter TEXT,
  percentage NUMERIC NOT NULL DEFAULT 0,
  apply_to_cost BOOLEAN NOT NULL DEFAULT true,
  apply_to_sale BOOLEAN NOT NULL DEFAULT true,
  recalculate_margin BOOLEAN NOT NULL DEFAULT true,
  affected_products_count INTEGER NOT NULL DEFAULT 0,
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_user_id TEXT,
  created_by_user_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_price_logs_store_id ON price_increase_logs(store_id, date DESC);

-- ENABLE ROW LEVEL SECURITY ON ALL TABLES (Backend accesses via service_role key)
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_info ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE cheques ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_increase_logs ENABLE ROW LEVEL SECURITY;
