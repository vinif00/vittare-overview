-- ============================================================
-- 0046_fatias_por_preco.sql — quantas fatias de preço uma categoria precisa, calculado
--
-- O `/query` tem teto de **10.000 ASINs por busca** e, acima disso, devolve um subconjunto **SEM
-- AVISAR**. É a falha mais perigosa do pipeline: a varredura "funciona", grava 10 mil linhas, e
-- ninguém descobre que faltaram 36 mil. As cinco sondagens de 15/09 TODAS estouravam:
-- Ferramentas Elétricas e Manuais 46.400, Artigos para Festa 23.000, Ferragens 20.700.
--
-- A saída é fatiar por faixa de preço. A pergunta era como saber, sem gastar token, se precisa.
--
-- A CONTA QUE RESOLVE, e que veio da observação do dono:
--
--   sondagem (`perPage: 50`)      = 10 de base + 1  = 11 tokens
--   uma fatia a mais, à toa       = 10 de base      = 10 tokens
--
-- Os ASINs se paga de qualquer jeito (1 por 100), então a fatia extra custa só a base — fatiar por
-- precaução sai praticamente igual a sondar para descobrir se precisa. Como a estimativa é
-- pessimista, categoria muito grande chega a sobre-fatiar (Casa › Móveis: 13 sugeridas contra ~7
-- prováveis, 60 tokens a mais), e ali uma sondagem se pagaria. **Decisão do dono em 15/09: manter a
-- regra simples** — sobre-fatiar custa token, truncar em silêncio custa ASIN que ninguém sabe que
-- faltou.
--
-- O ESTIMADOR: a "taxa de aprovação" — quanto de uma categoria sobrevive aos filtros. Medida em 9
-- categorias em 15/09, fica entre **15% e 31%**:
--
--   Máscaras e Artigos Médicos   32.829 → 4.999   15,2%
--   Ferramentas Elét. e Manuais 289.326 → 46.400  16,0%
--   Ferragens                   126.578 → 20.700  16,4%
--   Mobilidade                    2.667 → 465     17,4%
--   Acessibilidade                6.128 → 1.171   19,1%
--   Proteção e Segurança         79.775 → 16.800  21,1%
--   Jogos e Acessórios           68.809 → 16.600  24,1%
--   Artigos para Festa           75.201 → 23.000  30,6%
--
-- `fatias_sugeridas` usa a taxa PESSIMISTA (31%) e teto de 9.000 em vez de 10.000: erra sempre
-- para o lado barato, que custa 10 tokens, nunca para o lado que perde ASIN em silêncio.
--
-- Quando a categoria já foi sondada ou varrida, `src_searches` tem o número REAL — e aí a
-- estimativa dá lugar ao fato.
-- ============================================================

alter table settings
  add column if not exists src_taxa_aprovacao_max numeric(5,4) not null default 0.3100,
  add column if not exists src_teto_por_busca     integer      not null default 9000;

comment on column settings.src_taxa_aprovacao_max is
  'Fracao PESSIMISTA de uma categoria que passa nos filtros do /query. Medida entre 0,15 e 0,31 em 15/09. Usada para estimar fatias de preco. Recalibrar conforme mais categorias forem sondadas.';
comment on column settings.src_teto_por_busca is
  'ASINs por busca antes de fatiar. O teto real do Keepa e 10.000 e ele trunca EM SILENCIO; 9.000 e a margem.';

drop view if exists v_src_categorias;

create view v_src_categorias as
with base as (
  select
    c.*,
    case when p.name = 'Categorias' then avo.name else p.name end as raiz_nome,
    coalesce(s.src_taxa_aprovacao_max, 0.31)  as taxa_max,
    coalesce(s.src_teto_por_busca, 9000)      as teto
  from src_categories c
  left join src_categories p   on p.tenant_id   = c.tenant_id and p.category_id   = c.parent_id
  left join src_categories avo on avo.tenant_id = c.tenant_id and avo.category_id = p.parent_id
  left join settings s         on s.tenant_id   = c.tenant_id
)
select
  b.tenant_id, b.category_id, b.depth,
  coalesce(b.raiz_nome || ' › ', '') || b.name     as caminho,
  b.name, b.raiz_nome as raiz, b.parent_id,
  b.product_count, b.brand_count, b.seller_count,
  b.sold_by_amazon_pct, b.avg_offer_count_new, b.avg_rating,
  b.avg_buy_box                                    as buy_box_medio,
  b.is_fba_pct, b.has_coupon_pct,
  b.top_brands,
  cardinality(coalesce(b.children_ids, '{}'))      as filhos,
  b.explorado,

  -- o que JÁ SE SABE, quando a categoria foi sondada ou varrida: fato, não estimativa
  s.total_results                                  as passam_nos_filtros,
  s.ran_at                                         as sondada_em,
  exists (select 1 from src_searches v
           where v.tenant_id = b.tenant_id and v.category_id = b.category_id
             and v.asins is not null)              as varrida,

  -- estimativa pessimista de quantos passariam, quando ainda não se sabe
  ceil(b.product_count * b.taxa_max)::int          as estimativa_passam,

  -- quantas buscas por faixa de preço. 1 = cabe numa só; acima disso, fatiar ou perde ASIN calado.
  greatest(1, ceil(coalesce(s.total_results, b.product_count * b.taxa_max) / b.teto))::int
                                                   as fatias_sugeridas,

  -- custo estimado: 10 de base por fatia + 1 por 100 ASINs devolvidos
  (greatest(1, ceil(coalesce(s.total_results, b.product_count * b.taxa_max) / b.teto)) * 10
   + ceil(coalesce(s.total_results, b.product_count * b.taxa_max) / 100))::int
                                                   as tokens_estimados
from base b
left join lateral (
  select total_results, ran_at from src_searches s2
   where s2.tenant_id = b.tenant_id and s2.category_id = b.category_id
   order by s2.ran_at desc limit 1
) s on true
order by b.product_count desc nulls last;

grant select on v_src_categorias to authenticated, service_role;

comment on view v_src_categorias is
  'Arvore de categorias + metricas do Keepa + o que ja foi sondado/varrido. `fatias_sugeridas` diz em quantas faixas de preco dividir a busca para nao estourar o teto de 10.000 do /query, que trunca EM SILENCIO. `sold_by_amazon_pct` e o campo que mais decide onde entrar.';
