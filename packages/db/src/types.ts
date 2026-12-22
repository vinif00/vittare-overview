// Tipos das tabelas/views do Supabase (espelham supabase/migrations).
// TODO: gerar automaticamente com `supabase gen types typescript` quando o projeto estiver ligado.

export type Uuid = string;

export interface Tenant { id: Uuid; name: string; created_at: string }

export interface Settings {
  tenant_id: Uuid;
  cost_method: "stock" | "avg" | "last";
  tax_pct: number;
  refresh_hours: number;
  lead_time_days: number;
  coverage_target_days: number;
  stock_alert_days: number;
  timezone: string;
  updated_at: string;
}

export interface SkuMap {
  tenant_id: Uuid;
  seller_sku: string;
  asin: string | null;
  ean: string | null;
  product_id: string | null;   // = EAN (v_products.product_id)
  units_per_sku: number;       // kit/fardo: unidades do produto interno por unidade vendida (0008)
  image_url: string | null;    // imagem principal do anúncio (0010)
  title: string | null;
  fulfillment_channel: "AFN" | "MFN" | string | null;
  status: string | null;
  lead_time_days: number | null;
  coverage_target_days: number | null;
  price: number | null;
  brand: string | null;
  own_listing: boolean;
  own_listing_source: "auto" | "manual";
  own_listing_checked_at: string | null;
  updated_at: string;
}

export interface AmazonOrder {
  tenant_id: Uuid;
  amazon_order_id: string;
  purchase_date: string;
  last_updated: string;
  status: string;
  fulfillment_channel: string | null;
  sales_channel: string | null;
  buyer_state: string | null;
  buyer_city: string | null;
  total_amount: number | null;
  currency: string | null;
  items_synced: boolean;
  raw?: unknown;
}

export interface AmazonOrderItem {
  tenant_id: Uuid;
  order_item_id: string;
  amazon_order_id: string;
  seller_sku: string | null;
  asin: string | null;
  title: string | null;
  quantity: number;
  quantity_shipped: number;
  item_price: number;
  item_tax: number;
  shipping_price: number;
  shipping_tax: number;
  shipping_discount: number;   // frete grátis FBA: ShippingPrice − ShippingDiscount = 0 (0011)
  promotion_discount: number;
  raw?: unknown;
}

export interface FinancialEvent {
  tenant_id: Uuid;
  event_id: string;
  event_group: string | null;
  amazon_order_id: string | null;
  order_item_id: string | null;
  seller_sku: string | null;
  posted_date: string;
  fee_type: string;
  amount: number;
  currency: string | null;
  raw?: unknown;
}

export interface FeeEstimate {
  tenant_id: Uuid;
  seller_sku: string;
  price_used: number;
  referral_fee: number;
  fba_fee: number;
  other_fees: number;
  total_fee: number;
  estimated_at: string;
  raw?: unknown;
}

export interface TrafficDaily {
  tenant_id: Uuid;
  date: string;
  asin: string;
  parent_asin: string | null;
  sessions: number;
  page_views: number;
  unit_session_pct: number | null;
  buy_box_pct: number | null;
  ordered_units: number;
  ordered_revenue: number;
  raw?: unknown;
}

export interface AdsDaily {
  tenant_id: Uuid;
  date: string;
  campaign_id: string;
  campaign_name: string | null;
  ad_group_id: string | null;
  asin: string;
  impressions: number;
  clicks: number;
  spend: number;
  sales_7d: number;
  orders_7d: number;
  raw?: unknown;
}

export interface InventorySnapshot {
  tenant_id: Uuid;
  snapshot_at: string;
  seller_sku: string;
  asin: string | null;
  fulfillable_qty: number;
  inbound_qty: number;
  reserved_qty: number;
  unsellable_qty: number;
  raw?: unknown;
}

export interface SyncRun {
  id: number;
  tenant_id: Uuid;
  job: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "ok" | "error";
  rows_written: number;
  cursor: unknown;
  error: string | null;
}

// ---- Views ----

export interface DailyPnl {
  tenant_id: Uuid;
  date: string;
  orders: number;
  units: number;
  net_revenue: number;
  amazon_fees: number;
  acquisition_cost: number;
  taxes: number;
  refunds: number;
  gross_margin: number;
  ads_spend: number;
  net_margin: number;
  net_margin_pct: number | null;
  tacos: number | null;
  has_estimates: boolean;
  has_missing_cost: boolean;
}

export interface DailyUnits {
  tenant_id: Uuid;
  asin: string | null;
  seller_sku: string | null;
  date: string;
  units: number;
  revenue: number;
  gross_margin: number;
  orders: number;
}

export interface StockCoverage {
  tenant_id: Uuid;
  seller_sku: string;
  asin: string | null;
  title: string | null;
  ean: string | null;
  fulfillment_channel: string | null;
  snapshot_at: string;
  fulfillable_qty: number;
  inbound_qty: number;
  reserved_qty: number;
  stock_total: number;
  avg7: number;
  avg30: number;
  units30: number;
  avg_used: number;
  days_left: number | null;
  stockout_date: string | null;
  suggested_purchase_qty: number;
  level: "ok" | "warning" | "critical" | "no_sales";
}

export interface ProductSummary30d {
  tenant_id: Uuid;
  seller_sku: string;
  asin: string | null;
  ean: string | null;
  title: string | null;
  fulfillment_channel: string | null;
  units30: number;
  revenue30: number;
  gross_margin30: number;
  orders30: number;
  margin_pct30: number | null;
  sessions: number | null;
  page_views: number | null;
  conversion: number | null;
  buy_box_pct: number | null;
  avg_unit_cost: number | null;
  stock_total: number | null;
  days_left: number | null;
  stock_level: StockCoverage["level"] | null;
}

export interface SkuPricing {
  tenant_id: Uuid;
  seller_sku: string;
  asin: string | null;
  fulfillment_channel: string | null;
  my_price: number | null;
  my_shipping: number;
  my_is_buybox: boolean | null;
  buybox_exists: boolean | null;
  buybox_price: number | null;
  buybox_shipping: number | null;
  buybox_landed: number | null;
  buybox_is_fba: boolean | null;
  buybox_seller_id: string | null;
  offers_count: number | null;
  lowest_landed: number | null;
  competitive_price: number | null;
  was_price: number | null;
  foep_price: number | null;
  foep_status: string | null;
  fetched_at: string | null;
  unit_cost: number | null;
  commission_pct: number;
  fixed_fee: number;
  fee_source: "real" | "estimate" | "default";
  tax_pct: number;
  match_price: number | null;
  margin_at_my_price: number | null;
  margin_pct_at_my_price: number | null;
  margin_at_buybox: number | null;
  margin_at_competitive: number | null;
  margin_at_foep: number | null;
  margin_pct_at_buybox: number | null;
  breakeven_price: number | null;
}
