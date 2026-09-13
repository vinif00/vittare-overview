-- ============================================================
-- 0029_cost_compare_do_cache.sql — As views de conferência do FIFO leem o cache
--
-- Problema: `v_cost_compare_monthly` e `v_cost_compare_product` (0024) fazem `from v_sale_cost`,
-- a view VIVA — que reconstrói a fila FIFO inteira, dos dois canais, a cada consulta. Com 5.325
-- pedidos isso passava; com os 12.831 do backfill de 1 ano as duas estouram o statement timeout
-- de 8 s e não respondem mais nem pelo SQL Editor com o banco ocioso. Era exatamente o que
-- bloqueava a revisão do FIFO pedida nos Próximos passos.
--
-- A materialização já existe desde a 0025 (`mv_sale_cost` + a view-porteira `v_sale_cost_cached`,
-- que filtra por tenant porque matview não tem RLS) e é a MESMA coisa: `mv_sale_cost` é
-- literalmente `select * from v_sale_cost`. As margens já leem dela; só estas duas views de
-- conferência é que ficaram para trás.
--
-- Trocar a fonte é o suficiente. Os números não mudam — muda quando são calculados: passam a vir
-- do refresh do worker (`refresh_mv_sale_cost`, 0026) em vez de recalcular a cada SELECT.
-- Em troca, refletem o último refresh, não o instante da consulta. Para conferência de custo
-- histórico isso é irrelevante: o FIFO só muda quando entra nota ou venda nova.
-- ============================================================

create or replace view v_cost_compare_monthly
with (security_invoker = true) as
select
  sc.tenant_id,
  sc.channel,
  to_char((sc.sold_at at time zone 'America/Sao_Paulo')::date, 'YYYY-MM') as mes,
  count(*)                                              as vendas,
  sum(sc.units)                                         as unidades,
  sum(sc.total_cost)                                    as custo_fifo,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0)) as custo_atual,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0))
    - sum(sc.total_cost)                                as diferenca,
  sum(sc.uncovered_units)                               as unidades_sem_lastro,
  count(*) filter (where sc.backdated)                  as vendas_com_lote_futuro
from v_sale_cost_cached sc
group by 1, 2, 3;

create or replace view v_cost_compare_product
with (security_invoker = true) as
select
  sc.tenant_id,
  sc.product_id,
  p.name                                                as produto,
  sum(sc.units)                                         as unidades,
  sum(sc.total_cost)                                    as custo_fifo,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0)) as custo_atual,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0))
    - sum(sc.total_cost)                                as diferenca,
  max(sc.replacement_unit_cost)                         as custo_reposicao,
  sum(sc.total_cost) / nullif(sum(sc.units), 0)         as custo_fifo_medio,
  sum(sc.uncovered_units)                               as unidades_sem_lastro
from v_sale_cost_cached sc
left join v_products p on p.tenant_id = sc.tenant_id and p.product_id = sc.product_id
group by 1, 2, 3;
