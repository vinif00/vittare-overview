-- ============================================================
-- 0045_categorias_caminho.sql — conserta `v_src_categorias` (0044)
--
-- Dois defeitos, vistos no primeiro uso real:
--
-- 1. `buy_box_medio` dividia por 100 DE NOVO. A API manda em centavos, o script já converte ao
--    gravar (`avg_buy_box` está em reais), e a view dividia outra vez — Ferramentas Manuais
--    aparecia com "R$ 2" em vez de R$ 210. Erro fácil de não notar: o número continua plausível.
--
-- 2. `caminho` mostrava "Categorias › Móveis". A árvore da Amazon BR tem um nó intermediário
--    chamado literalmente "Categorias" entre a raiz e as subcategorias reais, então juntar com o
--    pai direto não diz nada. Agora sobe até a RAIZ: "Casa › Móveis".
-- ============================================================

-- `create or replace view` não serve: a coluna `raiz` entra NO MEIO da lista e o Postgres só aceita
-- acrescentar no fim (`42P16: cannot change name of view column`). Mesma pedra da 0036 — vale
-- lembrar que view com estrutura nova é sempre drop + create, nunca replace.
-- Seguro: a view nasceu na 0044, nada depende dela. Sem `cascade`, para falhar alto se depender.
drop view if exists v_src_categorias;

create view v_src_categorias as
select
  c.tenant_id, c.category_id, c.depth,
  -- sobe dois níveis quando o pai é o nó "Categorias", que não é informação
  coalesce(
    case when p.name = 'Categorias' then avo.name else p.name end || ' › ',
  '') || c.name                                    as caminho,
  c.name,
  case when p.name = 'Categorias' then avo.name else p.name end as raiz,
  c.parent_id,
  c.product_count, c.brand_count, c.seller_count,
  c.sold_by_amazon_pct, c.avg_offer_count_new, c.avg_rating,
  c.avg_buy_box                                    as buy_box_medio,   -- JÁ está em reais
  c.is_fba_pct, c.has_coupon_pct,
  c.top_brands,
  cardinality(coalesce(c.children_ids, '{}'))      as filhos,
  c.explorado,
  s.total_results                                  as passam_nos_filtros,
  s.ran_at                                         as sondada_em,
  exists (select 1 from src_searches v
           where v.tenant_id = c.tenant_id and v.category_id = c.category_id
             and v.asins is not null)              as varrida
from src_categories c
left join src_categories p   on p.tenant_id   = c.tenant_id and p.category_id   = c.parent_id
left join src_categories avo on avo.tenant_id = c.tenant_id and avo.category_id = p.parent_id
left join lateral (
  select total_results, ran_at from src_searches s2
   where s2.tenant_id = c.tenant_id and s2.category_id = c.category_id
   order by s2.ran_at desc limit 1
) s on true
order by c.product_count desc nulls last;

grant select on v_src_categorias to authenticated, service_role;
