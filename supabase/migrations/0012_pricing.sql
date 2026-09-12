-- ============================================================
-- 0012_pricing.sql — Preço atual, oferta em destaque (Buy Box) e margem esperada por preço
--
-- Fonte: Product Pricing API getItemOffersBatch (job "pricing", worker, 1×/hora).
--   sku_pricing: minha oferta + oferta em destaque (preço, frete, FBA/FBM, é minha?).
--   price_changes: auditoria do botão "Igualar" (worker aplica via Listings Items API patchListingsItem).
--   v_sku_fee_profile: comissão (% do preço) e taxas fixas (R$/un) de cada SKU, a partir dos eventos reais
--                      dos últimos 90 dias; fallback = fee_estimates.
--   v_sku_pricing: junta tudo e calcula margem unitária no meu preço e no preço da oferta em destaque.
--                  Regra de "igualar": meu preço-alvo = preço da oferta em destaque + frete dela
--                  (meu anúncio é FBA com frete grátis; o cliente compara o total).
-- ============================================================

create table if not exists sku_pricing (
  tenant_id            uuid not null references tenants(id),
  seller_sku           text not null,
  asin                 text,
  my_price             numeric(12,2),          -- minha oferta (ListingPrice)
  my_shipping          numeric(12,2),          -- frete da minha oferta
  my_is_buybox         boolean,
  buybox_price         numeric(12,2),          -- oferta em destaque: preço
  buybox_shipping      numeric(12,2),          -- oferta em destaque: frete
  buybox_landed        numeric(12,2),          -- preço + frete
  buybox_seller_id     text,
  buybox_is_fba        boolean,
  buybox_exists        boolean not null default false,
  offers_count         int,
  lowest_landed        numeric(12,2),          -- menor preço total entre as ofertas
  competitive_price    numeric(12,2),          -- "Preço competitivo" da Amazon (getCompetitiveSummary → referencePrices.CompetitivePrice)
  was_price            numeric(12,2),          -- preço anterior de referência (WasPrice)
  foep_price           numeric(12,2),          -- preço estimado pela Amazon para virar oferta em destaque (featuredOfferExpectedPrice)
  foep_status          text,                   -- VALID_FOEP | NO_COMPETING_OFFER | ...
  fetched_at           timestamptz not null default now(),
  raw                  jsonb,
  primary key (tenant_id, seller_sku)
);

create table if not exists price_changes (
  id            bigserial primary key,
  tenant_id     uuid not null references tenants(id),
  seller_sku    text not null,
  old_price     numeric(12,2),
  new_price     numeric(12,2) not null,
  reason        text,
  status        text not null default 'requested',   -- requested | accepted | error
  response      jsonb,
  error         text,
  requested_by  text,
  requested_at  timestamptz not null default now(),
  applied_at    timestamptz
);
create index if not exists price_changes_sku_idx on price_changes (tenant_id, seller_sku, requested_at desc);

alter table sku_map add column if not exists price numeric(12,2);   -- preço do relatório de listagens (fallback)

-- RLS
do $$
declare t text;
begin
  foreach t in array array['sku_pricing', 'price_changes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_tenant_select on %I', t, t);
    execute format('create policy %I_tenant_select on %I for select using (tenant_id = current_tenant_id())', t, t);
  end loop;
end $$;

-- ---------- Perfil de taxas por SKU ----------
create or replace view v_sku_fee_profile
with (security_invoker = true) as
with real_fees as (
  select fr.tenant_id, fr.seller_sku,
         -- comissão como % do principal (Commission/ReferralFee ÷ Principal)
         avg(case when fr.principal > 0 then -fr.referral_fee / fr.principal end)                  as commission_pct,
         -- resto das taxas (FBA, taxa de serviço, chargebacks) por unidade
         avg((-(fr.total_fees - coalesce(fr.referral_fee, 0))) / nullif(oi.quantity, 0))            as fixed_fee,
         count(*)                                                                                   as samples
  from v_order_item_fees_real fr
  join amazon_order_items oi on oi.tenant_id = fr.tenant_id and oi.order_item_id = fr.order_item_id
  join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  where fr.principal > 0 and fr.total_fees < 0
    and o.purchase_date >= now() - interval '90 days'
  group by 1, 2
)
select m.tenant_id, m.seller_sku,
       coalesce(r.commission_pct, case when fe.price_used > 0 then fe.referral_fee / fe.price_used end, 0.15) as commission_pct,
       coalesce(r.fixed_fee, fe.fba_fee + fe.other_fees, 0)                                                 as fixed_fee,
       case when r.seller_sku is not null then 'real' when fe.seller_sku is not null then 'estimate' else 'default' end as source,
       coalesce(r.samples, 0) as samples
from sku_map m
left join real_fees r on r.tenant_id = m.tenant_id and r.seller_sku = m.seller_sku
left join fee_estimates fe on fe.tenant_id = m.tenant_id and fe.seller_sku = m.seller_sku;

-- ---------- Preço, Buy Box e margem esperada ----------
create or replace view v_sku_pricing
with (security_invoker = true) as
with base as (
  select m.tenant_id, m.seller_sku, m.asin, m.fulfillment_channel,
         coalesce(p.my_price, m.price)                            as my_price,
         coalesce(p.my_shipping, 0)                               as my_shipping,
         p.my_is_buybox, p.buybox_exists, p.buybox_price, p.buybox_shipping, p.buybox_landed,
         p.buybox_is_fba, p.buybox_seller_id, p.offers_count, p.lowest_landed,
         p.competitive_price, p.was_price, p.foep_price, p.foep_status, p.fetched_at,
         c.avg_unit_cost                                          as unit_cost,
         f.commission_pct, f.fixed_fee, f.source as fee_source,
         coalesce(s.tax_pct, 0)                                   as tax_pct
  from sku_map m
  left join sku_pricing p on p.tenant_id = m.tenant_id and p.seller_sku = m.seller_sku
  left join v_sku_cost c on c.tenant_id = m.tenant_id and c.seller_sku = m.seller_sku
  left join v_sku_fee_profile f on f.tenant_id = m.tenant_id and f.seller_sku = m.seller_sku
  left join settings s on s.tenant_id = m.tenant_id
)
select b.*,
       -- preço-alvo para igualar: estimativa da Amazon para ganhar a oferta em destaque (FOEP); senão o total
       -- da oferta em destaque (preço + frete dela — meu frete é grátis, o cliente compara pelo total)
       case when not coalesce(b.my_is_buybox, false) then
         coalesce(case when b.foep_status = 'VALID_FOEP' then b.foep_price end,
                  case when b.buybox_exists then b.buybox_landed end) end                   as match_price,
       -- margem no "preço competitivo" da Amazon e no preço estimado para destaque
       case when b.competitive_price is not null then
         b.competitive_price - b.competitive_price * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.competitive_price * b.tax_pct end
                                                                                          as margin_at_competitive,
       case when b.foep_price is not null then
         b.foep_price - b.foep_price * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.foep_price * b.tax_pct end
                                                                                          as margin_at_foep,
       -- margem unitária em um preço P = P − P×comissão − taxas fixas − custo − P×imposto
       b.my_price - b.my_price * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.my_price * b.tax_pct
                                                                                          as margin_at_my_price,
       case when b.my_price > 0 then
         (b.my_price - b.my_price * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.my_price * b.tax_pct) / b.my_price end
                                                                                          as margin_pct_at_my_price,
       case when b.buybox_landed is not null then
         b.buybox_landed - b.buybox_landed * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.buybox_landed * b.tax_pct end
                                                                                          as margin_at_buybox,
       case when b.buybox_landed > 0 then
         (b.buybox_landed - b.buybox_landed * b.commission_pct - b.fixed_fee - coalesce(b.unit_cost, 0) - b.buybox_landed * b.tax_pct) / b.buybox_landed end
                                                                                          as margin_pct_at_buybox,
       -- preço mínimo para margem zero: (custo + fixas) ÷ (1 − comissão − imposto)
       case when (1 - b.commission_pct - b.tax_pct) > 0 then
         (coalesce(b.unit_cost, 0) + b.fixed_fee) / (1 - b.commission_pct - b.tax_pct) end          as breakeven_price
from base b;
