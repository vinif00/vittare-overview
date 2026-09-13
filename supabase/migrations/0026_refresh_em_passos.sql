-- ============================================================
-- 0026_refresh_em_passos.sql — Quebra o refresh das matviews em passos independentes
--
-- Problema (13/09/2026, depois do backfill de 1 ano):
--   `refresh_dashboard()` fazia 4 `refresh materialized view concurrently` numa chamada só, e
--   `refresh_ml_dashboard()` mais 2. Chamadas pelo PostgREST, herdavam o `statement_timeout` de 8 s
--   do papel do worker. Com a base em ~139 mil `financial_events` e 12.831 pedidos (contra 38 mil e
--   5.325 de antes), o conjunto não cabe mais em 8 s: o log do Railway mostra
--   `refresh_dashboard falhou: canceling statement due to statement timeout` em todo job, e o site
--   ficou com a foto antiga (`mv_order_item_margin` parada em 2.725 linhas contra ~11.276 itens
--   elegíveis). Não é transitório e não se resolve esperando o banco esvaziar.
--
-- Correção, em duas frentes:
--   1. Um passo = uma função = uma chamada. Um passo lento não derruba mais os outros, e o log
--      passa a dizer QUAL matview estourou e em quantos ms.
--   2. `set statement_timeout` no próprio corpo da função (vale só enquanto ela roda, não muda o
--      papel nem afeta as outras consultas do site). 10 min para os passos pesados; nada aqui é
--      interativo, é tudo cron do worker.
--
-- `refresh_dashboard()` / `refresh_ml_dashboard()` continuam existindo e chamando os passos na
-- ordem certa — servem para rodar tudo de uma vez no SQL Editor, que não tem o limite do PostgREST.
-- O worker passa a chamar os passos um a um (`lib/syncRun.ts`).
--
-- Ordem obrigatória: o custo por venda (mv_sale_cost) alimenta as duas margens, então vem antes.
-- ============================================================

-- ---------- Passos ----------

create or replace function refresh_mv_product_unit_cost()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_product_unit_cost;
end $$;

-- O `concurrently` exige índice único e a matview já populada; se qualquer um faltar, o Postgres
-- levanta feature_not_supported / object_not_in_prerequisite_state e caímos no refresh comum
-- (que tranca a leitura, mas conclui). Mesmo padrão da 0025.
create or replace function refresh_mv_sale_cost()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_sale_cost;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_sale_cost;
end $$;

create or replace function refresh_mv_order_item_margin()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_order_item_margin;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_order_item_margin;
end $$;

create or replace function refresh_mv_ads_spend_daily()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_ads_spend_daily;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ads_spend_daily;
end $$;

create or replace function refresh_mv_ml_order_item_margin()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_ml_order_item_margin;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ml_order_item_margin;
end $$;

-- ---------- Guarda-chuvas (SQL Editor / rodar tudo de uma vez) ----------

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
end $$;

create or replace function refresh_ml_dashboard()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '30min'
as $$
begin
  perform refresh_mv_sale_cost();
  perform refresh_mv_ml_order_item_margin();
end $$;

-- ---------- Permissões ----------
-- `authenticated` mantém acesso só ao guarda-chuva da Amazon, como na 0006: o site chama
-- refresh_dashboard() ao salvar regras / vincular SKU. Os passos são do worker.

revoke execute on function refresh_mv_product_unit_cost()      from public, anon, authenticated;
revoke execute on function refresh_mv_sale_cost()              from public, anon, authenticated;
revoke execute on function refresh_mv_order_item_margin()      from public, anon, authenticated;
revoke execute on function refresh_mv_ads_spend_daily()        from public, anon, authenticated;
revoke execute on function refresh_mv_ml_order_item_margin()   from public, anon, authenticated;
revoke execute on function refresh_ml_dashboard()              from public, anon, authenticated;
revoke execute on function refresh_dashboard()                 from public, anon;

grant execute on function refresh_mv_product_unit_cost()      to service_role;
grant execute on function refresh_mv_sale_cost()              to service_role;
grant execute on function refresh_mv_order_item_margin()      to service_role;
grant execute on function refresh_mv_ads_spend_daily()        to service_role;
grant execute on function refresh_mv_ml_order_item_margin()   to service_role;
grant execute on function refresh_ml_dashboard()              to service_role;
grant execute on function refresh_dashboard()                 to service_role, authenticated;

-- ---------- Recuperação: põe as matviews em dia agora ----------
select refresh_dashboard();
select refresh_ml_dashboard();
