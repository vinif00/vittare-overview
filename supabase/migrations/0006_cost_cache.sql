-- ============================================================
-- 0006_cost_cache.sql — Cache do custo unitário por produto
--
-- v_product_unit_cost (0004) leva 0,3 s como owner, mas > 8 s para o usuário logado (RLS em sku_map,
-- inventory_snapshots e settings degrada o plano das CTEs com window functions) → timeout em
-- v_sku_cost e v_product_summary_30d → tela Produtos vazia ("Nenhum SKU mapeado").
--
-- Mesmo padrão da 0005: materializa, view-porteira filtra por tenant, worker chama refresh_dashboard().
-- A regra de custo continua na v_product_unit_cost (0004); a materialização é só cache.
-- ============================================================

create materialized view if not exists mv_product_unit_cost as
select * from public.v_product_unit_cost;
create unique index if not exists mv_product_unit_cost_pk on mv_product_unit_cost (tenant_id, product_id);
revoke all on mv_product_unit_cost from anon, authenticated;

-- Porteira: usuário da API vê só o seu tenant; postgres (refresh) e service_role (worker) veem tudo.
-- (auth.role()/current_tenant_id() são nulos durante o refresh como postgres — por isso o teste por current_user.)
create or replace view v_product_unit_cost_cached
with (security_barrier = true) as
select *
from public.mv_product_unit_cost
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');
grant select on v_product_unit_cost_cached to authenticated, service_role;

-- Mesma correção na porteira da 0005 (hoje funciona, mas fica consistente e à prova de refresh aninhado).
create or replace view v_order_item_margin_cached
with (security_barrier = true) as
select *
from public.mv_order_item_margin
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');

-- v_sku_cost passa a ler do cache (mesmas colunas). Quem usa: v_order_item_margin (→ mv) e v_product_summary_30d.
create or replace view v_sku_cost
with (security_invoker = true) as
select m.tenant_id, m.seller_sku, m.asin, m.ean, m.product_id, c.avg_unit_cost
from sku_map m
left join v_product_unit_cost_cached c on c.tenant_id = m.tenant_id and c.product_id = m.product_id;

-- Ordem importa: custo primeiro, porque a margem materializada lê v_sku_cost → cache de custo.
create or replace function refresh_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  refresh materialized view concurrently public.mv_product_unit_cost;
  refresh materialized view concurrently public.mv_order_item_margin;
end;
$$;
revoke execute on function refresh_dashboard() from public, anon;
-- authenticated também pode chamar: o site atualiza o cache ao salvar regras (cost_method, imposto) ou vincular SKU.
-- Cadastro público é fechado, então só o dono chega aqui.
grant  execute on function refresh_dashboard() to service_role, authenticated;

-- Popula a margem já com o custo vindo do cache
refresh materialized view concurrently public.mv_order_item_margin;
