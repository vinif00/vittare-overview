-- ============================================================
-- 0033_pricing_cache.sql — Materializa v_sku_pricing (a tela de Produtos ficava vazia)
--
-- Sintoma relatado em 14/09/2026: ao clicar em "Subir preço" na tela de Produtos, a página ficava
-- carregando e depois voltava SEM os dados de preço.
--
-- Medido: `v_sku_pricing` leva **8.004 ms** e o statement timeout do Supabase é 8.000 ms. Ela está
-- exatamente na borda. E o erro não aparece: `apps/web/lib/queries.ts` faz `return (data ?? [])`,
-- então timeout vira lista vazia e a tela mostra "sem dados" como se não houvesse preço nenhum.
--
-- Por que justamente ao mexer no preço: o botão chama o worker, que roda o job `pricing`; o job
-- ESCREVE em `sku_pricing`, que é a tabela que esta view LÊ. A contenção empurra os 8.004 ms para
-- além do limite. Não é intermitente por acaso — acontece toda vez que se mexe em preço.
--
-- Agravante: a tela dispara quatro consultas em paralelo (`produtos/page.tsx`), e esta é a mais
-- cara de longe (8.004 ms contra 1.427, 265 e 265).
--
-- Curiosidade que ajuda a diagnosticar casos assim: com `limit 1` a view era MAIS lenta que sem
-- limite (timeout contra 3,2 s). O `LIMIT` faz o planner supor que pode parar cedo e escolher um
-- plano pior. Não confie em `select ... limit 1` para medir o custo de uma view.
--
-- Mesma solução da 0005 (margem), 0006 (custo) e 0014 (ads): materializar + view-porteira que
-- filtra por tenant, porque matview não tem RLS.
-- ============================================================

create materialized view if not exists mv_sku_pricing as
select * from public.v_sku_pricing;

-- `concurrently` exige índice único: sem ele o refresh tranca a leitura da tela.
create unique index if not exists mv_sku_pricing_pk on mv_sku_pricing (tenant_id, seller_sku);

revoke all on mv_sku_pricing from anon, authenticated;

create or replace view v_sku_pricing_cached
with (security_barrier = true) as
select *
from public.mv_sku_pricing
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');
grant select on v_sku_pricing_cached to authenticated, service_role;

-- ---------- Refresh ----------
-- Um passo por função, como a 0026 estabeleceu: assim um passo lento não derruba os outros e o log
-- diz qual estourou.

create or replace function refresh_mv_sku_pricing()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_sku_pricing;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_sku_pricing;
end $$;

revoke execute on function refresh_mv_sku_pricing() from public, anon;
-- `authenticated` também pode chamar (o site refresca ao salvar regras, que mudam imposto e,
-- portanto, a margem). Mas a ação de ALTERAR PREÇO deliberadamente NÃO chama isto: a Amazon
-- responde ACCEPTED e só aplica minutos depois, então o refresh imediato custaria ~8 s para
-- devolver o mesmo preço. Quem comunica a mudança é `price_changes` ("aceito pela Amazon,
-- aguardando confirmação"), e o preço novo entra quando o job `pricing` rodar.
grant execute on function refresh_mv_sku_pricing() to service_role, authenticated;

-- O guarda-chuva da 0026 passa a incluir o preço.
create or replace function refresh_dashboard()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '30min'
as $$
begin
  perform refresh_mv_product_unit_cost();
  perform refresh_mv_sale_cost();
  perform refresh_mv_order_item_margin();
  perform refresh_mv_ads_spend_daily();
  perform refresh_mv_sku_pricing();
end $$;

-- ---------- Primeira carga ----------
-- Sem `concurrently`: a matview acabou de nascer e ainda não está populada.
refresh materialized view public.mv_sku_pricing;
