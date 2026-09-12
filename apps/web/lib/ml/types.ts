// Tipos das views do canal Mercado Livre (supabase/migrations/0017 e 0018).
// Ficam aqui, e não em @amz/db, para o canal continuar apartado do da Amazon.

export interface MlDailyPnl {
  tenant_id: string;
  date: string;
  orders: number;
  units: number;
  net_revenue: number;
  ml_fees: number;
  acquisition_cost: number;
  taxes: number;
  gross_margin: number;
  other_charges: number;
  ads_spend: number;
  storage_fees: number;
  shipping_other?: number;   // envio cobrado fora do pedido (CFCBE), migration 0019
  net_margin: number;
  net_margin_pct: number | null;
  has_estimates: boolean;
  has_missing_cost: boolean;
}

export interface MlDailyUnits {
  tenant_id: string;
  date: string;
  item_id: string;
  variation_id: string;
  seller_sku: string | null;
  title: string | null;
  units: number;
  revenue: number;
  gross_margin: number;
  orders: number;
}

export interface MlStockCoverage {
  tenant_id: string;
  item_id: string;
  variation_id: string;
  seller_sku: string | null;
  title: string | null;
  thumbnail: string | null;
  status: string | null;
  logistic_type: string | null;
  is_full: boolean;
  stock_qty: number;
  not_available_qty: number | null;
  avg7: number;
  avg30: number;
  daily_rate: number;
  days_left: number | null;
  level: "critical" | "warning" | "ok" | "no_sales";
  suggested_purchase: number;
}

export interface MlProductSummary30d {
  tenant_id: string;
  item_id: string;
  variation_id: string;
  seller_sku: string | null;
  title: string | null;
  thumbnail: string | null;
  permalink: string | null;
  status: string | null;
  logistic_type: string | null;
  price: number | null;
  product_id: string | null;
  unit_cost: number | null;
  units30: number;
  revenue30: number;
  gross_margin30: number;
  orders30: number;
  margin_pct30: number | null;
  visits30: number | null;
  conversion30: number | null;
  stock_qty: number | null;
  days_left: number | null;
  stock_level: MlStockCoverage["level"] | null;
  suggested_purchase: number | null;
}

export interface MlItemConversion {
  tenant_id: string;
  date: string;
  item_id: string;
  visits: number;
  units: number;
  revenue: number;
  conversion: number | null;
}

export interface MlOrder {
  tenant_id: string;
  order_id: string;
  date_created: string;
  status: string;
  status_detail: string | null;
  buyer_nickname: string | null;
  total_amount: number | null;
  paid_amount: number | null;
  shipping_cost_seller: number;
  shipping_cost_buyer: number;
  pack_id: string | null;
  tags: string[] | null;
}

export interface MlItem {
  tenant_id: string;
  item_id: string;
  variation_id: string;
  seller_sku: string | null;
  product_id: string | null;
  units_per_sku: number;
  title: string | null;
  thumbnail: string | null;
  permalink: string | null;
  status: string | null;
  logistic_type: string | null;
  price: number | null;
  available_quantity: number | null;
  inventory_id: string | null;
}

export interface MlSettings {
  tenant_id: string;
  cost_method: "stock" | "avg" | "last";
  tax_pct: number;
  lead_time_days: number;
  coverage_target_days: number;
  stock_alert_days: number;
  timezone: string;
  updated_at: string;
}

export interface MlBillingSummaryRow {
  charge_type: string | null;
  detail: string | null;
  total: number;
  lines: number;
}
