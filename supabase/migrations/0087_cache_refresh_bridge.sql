-- 0087 — o worker em produção ainda chama só os passos antigos.
-- A 0086 trocou as views das telas pela foto. Sem este elo, o worker atual refresca margem e
-- resumo de produtos, mas a foto de estoque, P&L e unidades fica parada no instante da 0086.
-- O passo final que ele já executa passa a refrescar também as fotos novas e a marcar a hora.

create table if not exists dashboard_cache_state (
  tenant_id uuid primary key references tenants(id),
  amazon_refreshed_at timestamptz,
  ml_refreshed_at timestamptz
);

alter table dashboard_cache_state enable row level security;

drop policy if exists dashboard_cache_state_tenant_select on dashboard_cache_state;
create policy dashboard_cache_state_tenant_select on dashboard_cache_state
  for select to authenticated
  using (tenant_id = current_tenant_id());

revoke all on dashboard_cache_state from public, anon, authenticated;
grant select on dashboard_cache_state to authenticated;
grant select, insert, update on dashboard_cache_state to service_role;

insert into dashboard_cache_state (tenant_id, amazon_refreshed_at, ml_refreshed_at)
select id, now(), now() from tenants
on conflict (tenant_id) do nothing;

create or replace function marcar_cache_amazon()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into dashboard_cache_state (tenant_id, amazon_refreshed_at)
  select id, now() from tenants
  on conflict (tenant_id) do update set amazon_refreshed_at = excluded.amazon_refreshed_at;
end $$;

create or replace function marcar_cache_ml()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into dashboard_cache_state (tenant_id, ml_refreshed_at)
  select id, now() from tenants
  on conflict (tenant_id) do update set ml_refreshed_at = excluded.ml_refreshed_at;
end $$;

revoke execute on function marcar_cache_amazon() from public, anon, authenticated;
revoke execute on function marcar_cache_ml() from public, anon, authenticated;
grant execute on function marcar_cache_amazon() to service_role;
grant execute on function marcar_cache_ml() to service_role;

-- O worker atual termina o refresh da Amazon neste passo. As fotos da 0086 entram aqui
-- para a produção continuar atualizando antes do deploy do worker novo.
create or replace function refresh_mv_product_summary_30d()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '30min'
as $$
begin
  perform refresh_mv_daily_units();
  perform refresh_mv_daily_pnl();
  perform refresh_mv_stock_coverage();
  begin
    refresh materialized view concurrently public.mv_product_summary_30d;
  exception when feature_not_supported or object_not_in_prerequisite_state then
    refresh materialized view public.mv_product_summary_30d;
  end;
  perform marcar_cache_amazon();
end $$;

create or replace function refresh_mv_ml_order_item_margin()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '30min'
as $$
begin
  begin
    refresh materialized view concurrently public.mv_ml_order_item_margin;
  exception when feature_not_supported or object_not_in_prerequisite_state then
    refresh materialized view public.mv_ml_order_item_margin;
  end;
  perform refresh_mv_ml_daily_units();
  perform refresh_mv_ml_daily_pnl();
  perform refresh_mv_ml_stock_coverage();
  perform refresh_mv_ml_product_summary_30d();
  perform marcar_cache_ml();
end $$;

revoke execute on function refresh_mv_product_summary_30d() from public, anon, authenticated;
revoke execute on function refresh_mv_ml_order_item_margin() from public, anon, authenticated;
grant execute on function refresh_mv_product_summary_30d() to service_role;
grant execute on function refresh_mv_ml_order_item_margin() to service_role;

create or replace function refresh_dashboard()
returns void language plpgsql security definer
set search_path = public set statement_timeout = '30min' as $$
begin
  perform refresh_mv_product_unit_cost();
  perform refresh_mv_sale_cost();
  perform refresh_mv_order_item_margin();
  perform refresh_mv_ads_spend_daily();
  perform refresh_mv_sku_pricing();
  perform refresh_mv_daily_units();
  perform refresh_mv_daily_pnl();
  perform refresh_mv_stock_coverage();
  perform refresh_mv_product_summary_30d();
end $$;

create or replace function refresh_ml_dashboard()
returns void language plpgsql security definer
set search_path = public set statement_timeout = '30min' as $$
begin
  perform refresh_mv_sale_cost();
  perform refresh_mv_ml_order_item_margin();
  perform refresh_mv_ml_daily_units();
  perform refresh_mv_ml_daily_pnl();
  perform refresh_mv_ml_stock_coverage();
  perform refresh_mv_ml_product_summary_30d();
end $$;
