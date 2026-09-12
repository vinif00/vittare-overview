-- ============================================================
-- 0019_ml_ajustes.sql — Correção nos totais de publicidade/armazenagem do canal ML
--
-- Achado ao conferir 12 meses de faturamento real: além das cobranças (C***), o ML lança
-- BONIFICAÇÕES/estornos com prefixo B*** para as mesmas coisas. Em publicidade a diferença é grande:
--   PADS (cobrança de Product Ads)  R$ -2.296,07
--   BPAD (bônus de publicidade)     R$   +763,13   → gasto líquido R$ -1.532,94
-- A `v_ml_daily_other_charges` só olhava PADS/CFW%, então o KPI "publicidade" aparecia inflado
-- (o total de `other_charges` sempre esteve certo — só a quebra por tipo estava incompleta).
--
-- Aditivo: só redefine views criadas na 0018 (do próprio canal ML). Nada da Amazon é tocado.
-- ============================================================

create or replace view v_ml_daily_other_charges
with (security_invoker = true) as
select
  b.tenant_id,
  (b.charged_at at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as date,
  sum(b.amount)                                                         as other_charges,
  -- publicidade líquida: cobrança (PADS) + bônus (BPAD)
  sum(b.amount) filter (where b.charge_type in ('PADS', 'BPAD'))        as ads_spend,
  -- armazenagem no Full (CFWA) e respectivos estornos (BFWA)
  sum(b.amount) filter (where b.charge_type like '_FW%')                as storage_fees,
  -- envio sem pedido associado (CFCBE/BFCBE: cobrança de envio consolidada)
  sum(b.amount) filter (where b.charge_type like '_FCBE')               as shipping_other
from ml_billing_charges b
left join ml_settings s on s.tenant_id = b.tenant_id
where b.order_id is null and b.charged_at is not null
group by 1, 2;

-- v_ml_daily_pnl passa a expor também o envio sem pedido (mesmas colunas de antes + shipping_other)
create or replace view v_ml_daily_pnl
with (security_invoker = true) as
with sales as (
  select
    tenant_id, sale_date as date,
    count(distinct order_id)  as orders,
    sum(quantity)             as units,
    sum(net_revenue)          as net_revenue,
    sum(ml_fees)              as ml_fees,
    sum(acquisition_cost)     as acquisition_cost,
    sum(taxes)                as taxes,
    sum(gross_margin)         as gross_margin,
    bool_or(fees_estimated)   as has_estimates,
    bool_or(cost_missing)     as has_missing_cost
  from v_ml_order_item_margin_cached
  where status <> 'cancelled'
  group by 1, 2
)
select
  s.tenant_id, s.date, s.orders, s.units, s.net_revenue, s.ml_fees,
  s.acquisition_cost, s.taxes, s.gross_margin,
  coalesce(o.other_charges, 0)                  as other_charges,
  coalesce(o.ads_spend, 0)                      as ads_spend,
  coalesce(o.storage_fees, 0)                   as storage_fees,
  s.gross_margin + coalesce(o.other_charges, 0) as net_margin,
  case when s.net_revenue > 0
       then (s.gross_margin + coalesce(o.other_charges, 0)) / s.net_revenue end as net_margin_pct,
  s.has_estimates, s.has_missing_cost,
  coalesce(o.shipping_other, 0)                 as shipping_other
from sales s
left join v_ml_daily_other_charges o on o.tenant_id = s.tenant_id and o.date = s.date;
