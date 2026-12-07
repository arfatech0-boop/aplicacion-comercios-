import { AppState, StoreInfo } from '../types';

export const createDefaultStoreInfo = (overrides: Partial<StoreInfo> = {}): StoreInfo => ({
  storeId: overrides.storeId || 'store-demo-a',
  name: overrides.name || 'Comercio Demo A - Ferretería Central',
  cuit: overrides.cuit || '20-12345678-9',
  taxCondition: overrides.taxCondition || 'Responsable Inscripto',
  businessType: overrides.businessType || 'Comercio General / Multirrubro',
  address: overrides.address || 'Av. Corrientes 1234, CABA',
  phone: overrides.phone || '11 4444-5555',
  email: overrides.email || 'contacto@ferreteriacentral.com',
  invoicePrefix: overrides.invoicePrefix || '0001',
  currencySymbol: overrides.currencySymbol || '$',
  defaultTaxRate: overrides.defaultTaxRate ?? 21,
  cashDiscountPercent: overrides.cashDiscountPercent ?? 5,
  cardSurchargePercent: overrides.cardSurchargePercent ?? 10,
  receiptHeaderMessage: overrides.receiptHeaderMessage || '¡Gracias por su compra! Conserve este comprobante.',
  defaultCounterInvoiceType: overrides.defaultCounterInvoiceType || 'FACTURA_B',
  defaultCurrentAccountInvoiceType: overrides.defaultCurrentAccountInvoiceType || 'REMITO',
  defaultRespInscriptoInvoiceType: overrides.defaultRespInscriptoInvoiceType || 'FACTURA_A',
  afipPointOfSale: overrides.afipPointOfSale || '0001',
  cardInterestPlans: overrides.cardInterestPlans || [
    { id: 'p1', name: 'Débito / 1 Pago Efectivo', surchargePercent: 0, description: 'Sin recargo' },
    { id: 'p2', name: 'Visa / Mastercard 1 Pago', surchargePercent: 5, description: 'Recargo contado Posnet' },
    { id: 'p3', name: 'Mercado Pago / QR', surchargePercent: 8, description: 'Tasa cobro digital' },
    { id: 'p4', name: '3 Cuotas (Cuota Simple)', surchargePercent: 15, description: 'Plan nacional 3 pagos' },
    { id: 'p5', name: '6 Cuotas Financiamiento', surchargePercent: 28, description: 'Plan banco 6 pagos' },
    { id: 'p6', name: '12 Cuotas Larga Duración', surchargePercent: 42, description: 'Plan banco 12 pagos' }
  ],
  customCategories: overrides.customCategories || [
    'Bazar & Hogar',
    'Electrónica',
    'Regalería',
    'Librería',
    'Kiosco',
    'Bebidas'
  ]
});

const storeAInfo = createDefaultStoreInfo({
  storeId: 'store-demo-a',
  name: 'Comercio Demo A - Ferretería Central',
  cuit: '20-12345678-9',
  businessType: 'Comercio General / Multirrubro',
  address: 'Av. Corrientes 1234, CABA',
  phone: '11 4444-5555',
  email: 'contacto@ferreteriacentral.com'
});

const storeBInfo = createDefaultStoreInfo({
  storeId: 'store-demo-b',
  name: 'Comercio Demo B - Almacén Don Pedro',
  cuit: '30-98765432-1',
  businessType: 'Supermercado / Almacén',
  address: 'Calle San Martín 456, Rosario',
  phone: '341 555-6666',
  email: 'ventas@almacendonpedro.com',
  invoicePrefix: '0002',
  afipPointOfSale: '0002',
  customCategories: ['Almacén', 'Bebidas', 'Lácteos', 'Limpieza', 'Snacks']
});

export const initialAppData: AppState = {
  stores: [
    {
      id: 'store-demo-a',
      name: storeAInfo.name,
      cuit: storeAInfo.cuit,
      businessType: storeAInfo.businessType,
      address: storeAInfo.address,
      phone: storeAInfo.phone,
      email: storeAInfo.email,
      active: true,
      createdAt: '2026-08-01T00:00:00.000Z'
    },
    {
      id: 'store-demo-b',
      name: storeBInfo.name,
      cuit: storeBInfo.cuit,
      businessType: storeBInfo.businessType,
      address: storeBInfo.address,
      phone: storeBInfo.phone,
      email: storeBInfo.email,
      active: true,
      createdAt: '2026-08-01T00:00:00.000Z'
    }
  ],
  storeInfos: {
    'store-demo-a': storeAInfo,
    'store-demo-b': storeBInfo
  },
  counters: {
    'store-demo-a': { invoiceSeq: 1051, withdrawalSeq: 45 },
    'store-demo-b': { invoiceSeq: 1, withdrawalSeq: 1 }
  },
  storeInfo: storeAInfo,
  suppliers: [
    {
      id: 'sup-1',
      storeId: 'store-demo-a',
      name: 'Distribuidora Central S.A.',
      cuit: '30-58912344-2',
      phone: '011 4782-9900',
      email: 'pedidos@distribuidoracentral.com',
      contact: 'Roberto Gómez',
      notes: 'Proveedor principal de bazar, electrónica y bebidas'
    },
    {
      id: 'sup-b-1',
      storeId: 'store-demo-b',
      name: 'Mayorista Litoral Alimentos S.A.',
      cuit: '30-71122334-5',
      phone: '0341 445-8800',
      email: 'ventas@litoralalimentos.com',
      contact: 'Lucía Morales',
      notes: 'Entregas semanales martes y viernes'
    }
  ],
  products: [
    {
      id: 'prod-gen-1',
      storeId: 'store-demo-a',
      code: '779888999001',
      name: 'Termo de Acero Inoxidable 1 Litro',
      category: 'Bazar & Hogar',
      supplierId: 'sup-1',
      costPrice: 12500,
      salePrice: 22000,
      stock: 18,
      minStock: 5,
      unit: 'un',
      brand: 'Stanley / Lumilagro',
      description: 'Termo de doble pared con pico cebador continuo 24hs frío/calor',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-gen-2',
      storeId: 'store-demo-a',
      code: '779888999002',
      name: 'Auriculares Inalámbricos Bluetooth TWS',
      category: 'Electrónica',
      supplierId: 'sup-1',
      costPrice: 8900,
      salePrice: 16500,
      stock: 25,
      minStock: 6,
      unit: 'un',
      brand: 'Xiaomi / TWS',
      description: 'Auriculares estéreo con estuche de carga USB-C',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-gen-3',
      storeId: 'store-demo-a',
      code: '779888999003',
      name: 'Caja de Chocolates Surtidos 250g',
      category: 'Regalería',
      supplierId: 'sup-1',
      costPrice: 4200,
      salePrice: 7800,
      stock: 30,
      minStock: 10,
      unit: 'un',
      brand: 'Ferrero / Bon o Bon',
      description: 'Bombones y chocolates surtidos en caja para regalo',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-gen-4',
      storeId: 'store-demo-a',
      code: '779888999004',
      name: 'Pack x12 Lapiceras Tinta Gel 0.5mm',
      category: 'Librería',
      supplierId: 'sup-1',
      costPrice: 2100,
      salePrice: 4200,
      stock: 40,
      minStock: 10,
      unit: 'pack',
      brand: 'BIC / Faber-Castell',
      description: 'Bolígrafos trazo fino colores surtidos',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-gen-5',
      storeId: 'store-demo-a',
      code: '779888999005',
      name: 'Golosinas Surtidas Display Alfajores x12',
      category: 'Kiosco',
      supplierId: 'sup-1',
      costPrice: 5500,
      salePrice: 9600,
      stock: 15,
      minStock: 5,
      unit: 'caja',
      brand: 'Guaymallén / Havanna',
      description: 'Caja display alfajores de dulce de leche con baño de chocolate',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-gen-6',
      storeId: 'store-demo-a',
      code: '779888999006',
      name: 'Bebida Energizante 473ml Pack x6',
      category: 'Bebidas',
      supplierId: 'sup-1',
      costPrice: 6000,
      salePrice: 10800,
      stock: 20,
      minStock: 8,
      unit: 'pack',
      brand: 'Speed / Red Bull',
      description: 'Latas de bebida energizante fría',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-b-1',
      storeId: 'store-demo-b',
      code: '779000111001',
      name: 'Yerba Mate Tradicional 1kg',
      category: 'Almacén',
      supplierId: 'sup-b-1',
      costPrice: 2800,
      salePrice: 4200,
      stock: 45,
      minStock: 10,
      unit: 'un',
      brand: 'Playadito',
      description: 'Yerba mate elaborada con palo 1kg',
      updatedAt: '2026-08-06T08:00:00.000Z'
    },
    {
      id: 'prod-b-2',
      storeId: 'store-demo-b',
      code: '779000111002',
      name: 'Aceite de Girasol Puro 1.5L',
      category: 'Almacén',
      supplierId: 'sup-b-1',
      costPrice: 2100,
      salePrice: 3300,
      stock: 32,
      minStock: 8,
      unit: 'un',
      brand: 'Natura',
      description: 'Botella de aceite girasol 1.5 litros',
      updatedAt: '2026-08-06T08:00:00.000Z'
    }
  ],
  priceIncreaseLogs: [
    {
      id: 'inc-1',
      storeId: 'store-demo-a',
      supplierId: 'sup-1',
      supplierName: 'Distribuidora Central S.A.',
      percentage: 12.5,
      applyToCost: true,
      applyToSale: true,
      recalculateMargin: true,
      affectedProductsCount: 6,
      date: '2026-07-25T14:30:00.000Z'
    }
  ],
  customers: [
    {
      id: 'cust-1',
      storeId: 'store-demo-a',
      name: 'Constructora Horizon S.R.L.',
      dniCuit: '30-78112233-4',
      phone: '011 4455-6677',
      email: 'administracion@constructorahorizon.com',
      address: 'Calle Los Ciruelos 450',
      creditLimit: 500000,
      currentBalance: 185000,
      notes: 'Cliente corporativo habitual. Pago a 30 días',
      updatedAt: '2026-08-05T12:00:00.000Z'
    },
    {
      id: 'cust-2',
      storeId: 'store-demo-a',
      name: 'Juan Carlos Pérez (Electricidad)',
      dniCuit: '20-28991234-8',
      phone: '011 15-6789-0123',
      email: 'jcperez.elec@gmail.com',
      address: 'Av. Belgrano 1280',
      creditLimit: 150000,
      currentBalance: 42500,
      notes: 'Contratista de obras particulares',
      updatedAt: '2026-08-04T16:00:00.000Z'
    },
    {
      id: 'cust-3',
      storeId: 'store-demo-a',
      name: 'María Elena Soria',
      dniCuit: '27-31445566-3',
      phone: '011 15-4123-9876',
      email: 'maria.soria@hotmail.com',
      address: 'Mitre 890, 2do B',
      creditLimit: 80000,
      currentBalance: 0,
      notes: 'Cliente final recurrente',
      updatedAt: '2026-08-01T09:00:00.000Z'
    },
    {
      id: 'cust-b-1',
      storeId: 'store-demo-b',
      name: 'Panadería La Espiga',
      dniCuit: '30-69887766-1',
      phone: '341 555-7788',
      email: 'compras@laespiga.com',
      address: 'Bv. Oroño 920, Rosario',
      creditLimit: 200000,
      currentBalance: 15000,
      notes: 'Cliente habitual del almacén',
      updatedAt: '2026-08-05T10:00:00.000Z'
    }
  ],
  customerTransactions: [
    {
      id: 'tx-1',
      storeId: 'store-demo-a',
      customerId: 'cust-1',
      type: 'sale',
      amount: 215000,
      balanceAfter: 215000,
      date: '2026-07-28T11:00:00.000Z',
      description: 'Venta FC-0001-00001042 a Cuenta Corriente',
      saleId: 'sale-101'
    },
    {
      id: 'tx-2',
      storeId: 'store-demo-a',
      customerId: 'cust-1',
      type: 'payment',
      amount: 30000,
      balanceAfter: 185000,
      date: '2026-08-02T15:30:00.000Z',
      description: 'Pago parcial de cuenta corriente - Transferencia',
      receiptNumber: 'REC-0001-0089'
    },
    {
      id: 'tx-3',
      storeId: 'store-demo-a',
      customerId: 'cust-2',
      type: 'sale',
      amount: 42500,
      balanceAfter: 42500,
      date: '2026-08-04T16:00:00.000Z',
      description: 'Venta FC-0001-00001048 a Cuenta Corriente',
      saleId: 'sale-102'
    }
  ],
  withdrawals: [
    {
      id: 'with-1',
      storeId: 'store-demo-a',
      withdrawalNumber: 'RET-0001-00045',
      customerId: 'cust-1',
      customerName: 'Constructora Horizon S.R.L.',
      date: '2026-08-03T10:15:00.000Z',
      items: [
        {
          productId: 'prod-gen-1',
          productCode: '779888999001',
          productName: 'Termo de Acero Inoxidable 1 Litro',
          quantity: 2,
          unitPrice: 22000,
          totalPrice: 44000,
          unit: 'un'
        },
        {
          productId: 'prod-gen-4',
          productCode: '779888999004',
          productName: 'Pack x12 Lapiceras Tinta Gel 0.5mm',
          quantity: 5,
          unitPrice: 4200,
          totalPrice: 21000,
          unit: 'pack'
        }
      ],
      totalAmount: 65000,
      status: 'pending',
      notes: 'Retirado por capataz Miguel Ángel. Pendiente de facturar a fin de mes.',
      authorizedBy: 'Carlos Gómez (Encargado)'
    }
  ],
  sales: [
    {
      id: 'sale-201',
      storeId: 'store-demo-a',
      invoiceNumber: 'FC-0001-00001050',
      invoiceType: 'FACTURA_B',
      date: '2026-08-06T10:30:00.000Z',
      customerId: 'cust-3',
      customerName: 'María Elena Soria',
      items: [
        {
          productId: 'prod-gen-1',
          code: '779888999001',
          productName: 'Termo de Acero Inoxidable 1 Litro',
          quantity: 1,
          unitPrice: 22000,
          costPrice: 12500,
          subtotal: 22000,
          unit: 'un'
        },
        {
          productId: 'prod-gen-2',
          code: '779888999002',
          productName: 'Auriculares Inalámbricos Bluetooth TWS',
          quantity: 1,
          unitPrice: 16500,
          costPrice: 8900,
          subtotal: 16500,
          unit: 'un'
        }
      ],
      subtotal: 38500,
      discount: 0,
      totalAmount: 38500,
      paymentMethod: 'cash',
      status: 'completed',
      notes: 'Venta contado mostrador'
    },
    {
      id: 'sale-202',
      storeId: 'store-demo-a',
      invoiceNumber: 'FC-0001-00001051',
      invoiceType: 'FACTURA_B',
      date: '2026-08-06T14:15:00.000Z',
      customerId: 'cust-2',
      customerName: 'Juan Carlos Pérez (Electricidad)',
      items: [
        {
          productId: 'prod-gen-5',
          code: '779888999005',
          productName: 'Golosinas Surtidas Display Alfajores x12',
          quantity: 2,
          unitPrice: 9600,
          costPrice: 5500,
          subtotal: 19200,
          unit: 'caja'
        }
      ],
      subtotal: 19200,
      discount: 1200,
      totalAmount: 18000,
      paymentMethod: 'transfer',
      status: 'completed',
      notes: 'Descuento por pago contado transferencia'
    }
  ],
  cheques: [
    {
      id: 'chq-1',
      storeId: 'store-demo-a',
      number: '00849120',
      bank: 'Banco Galicia',
      issuerName: 'Constructora Horizon S.R.L.',
      issuerCuit: '30-78112233-4',
      customerId: 'cust-1',
      customerName: 'Constructora Horizon S.R.L.',
      amount: 120000,
      issueDate: '2026-08-01T00:00:00.000Z',
      dueDate: '2026-08-15T00:00:00.000Z',
      status: 'in_wallet',
      notes: 'Cheque diferido entregado a cuenta de factura anterior'
    }
  ],
  cashRegisters: [
    {
      id: 'cash-today-a',
      storeId: 'store-demo-a',
      openDate: '2026-08-06T08:00:00.000Z',
      initialAmount: 25000,
      cashSales: 38500,
      accountPayments: 0,
      cashExpenses: 5000,
      expectedTotal: 58500,
      status: 'open',
      movements: [
        {
          id: 'mov-1',
          type: 'in',
          amount: 38500,
          description: 'Venta FC-0001-00001050 (Efectivo)',
          category: 'sale',
          date: '2026-08-06T10:30:00.000Z',
          paymentMethod: 'cash'
        },
        {
          id: 'mov-2',
          type: 'out',
          amount: 5000,
          description: 'Flete local envíos de insumos',
          category: 'expense',
          date: '2026-08-06T11:45:00.000Z',
          paymentMethod: 'cash'
        }
      ],
      notes: 'Caja abierta de turno mañana/tarde'
    },
    {
      id: 'cash-today-b',
      storeId: 'store-demo-b',
      openDate: '2026-08-06T08:00:00.000Z',
      initialAmount: 15000,
      cashSales: 0,
      accountPayments: 0,
      cashExpenses: 0,
      expectedTotal: 15000,
      status: 'open',
      movements: [],
      notes: 'Caja inicial Almacén Don Pedro'
    }
  ],
  stockMovements: [
    {
      id: 'sm-1',
      storeId: 'store-demo-a',
      productId: 'prod-gen-1',
      productName: 'Termo de Acero Inoxidable 1 Litro',
      type: 'sale',
      quantity: 1,
      previousStock: 19,
      newStock: 18,
      date: '2026-08-06T10:30:00.000Z',
      reason: 'Venta FC-0001-00001050'
    }
  ],
  users: [
    {
      id: 'user-admin-default',
      storeId: 'store-demo-a',
      username: 'admin',
      password: '123456',
      name: 'Administrador Principal',
      role: 'admin',
      active: true,
      createdAt: '2026-08-01T00:00:00.000Z'
    },
    {
      id: 'usr-demo-b',
      storeId: 'store-demo-b',
      username: 'donpedro',
      password: '123456',
      name: 'Don Pedro',
      role: 'admin',
      active: true,
      createdAt: '2026-08-01T00:00:00.000Z'
    }
  ]
};
