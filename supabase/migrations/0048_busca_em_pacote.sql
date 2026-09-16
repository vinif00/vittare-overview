-- ============================================================
-- 0048_busca_em_pacote.sql — uma busca do Keepa pode cobrir várias categorias
--
-- O `categories_include` do Product Finder aceita **até 50 ids e combina com OU** — conferido
-- empiricamente em 16/09: `Cuidados com Bebês` (43 aprovados) + `Mobilidade` (465) numa chamada só
-- devolveu `totalResults` **490**, a união com 18 produtos em comum. Se fosse E teria dado ≤ 43.
--
-- Isso importa porque cada busca paga **10 tokens de base** independente do tamanho. Numa varredura
-- de 2.037 categorias, 2.000 delas são pequenas e a base sozinha custa 20 mil tokens — 14 dias de
-- recarga para trazer uma fração dos ASINs. Empacotando as pequenas dentro do mesmo nó 2, a mesma
-- varredura cai de 2.037 para 433 buscas e de 33,9 para 22,0 dias, com os MESMOS ASINs.
--
-- O limite do pacote não é o teto de 50 ids: é a soma dos produtos. O `/query` trunca EM SILÊNCIO
-- acima de 10.000 ASINs devolvidos, então o pacote respeita o mesmo corte de 25.000 produtos brutos
-- que uma categoria sozinha respeita (25.000 × 31% = 7.750, com folga até o teto).
--
-- Agrupar dentro do nó 2 em vez de misturar tudo custa 0,6 dia e permite varrer nicho a nicho —
-- `Casa › Móveis` como um bloco, separado de `Casa › Banho`. Decisão do dono em 16/09.
--
-- `src_searches.category_id` guarda UMA categoria e não serve mais sozinha. Em vez de trocá-la
-- (o que quebraria as buscas já gravadas), entra `category_ids`: para busca de categoria única as
-- duas dizem a mesma coisa; para pacote, `category_id` fica nula e `category_ids` tem todas.
-- ============================================================

alter table src_searches
  add column if not exists category_ids text[];

-- As buscas que já existem viram arrays de um elemento, para a view abaixo enxergar todas do
-- mesmo jeito e ninguém precisar tratar os dois formatos na consulta.
update src_searches
   set category_ids = array[category_id]
 where category_ids is null
   and category_id is not null;

-- E as que rodaram em pacote ANTES desta migration existir: `category_id` é nula nelas, mas o
-- `selection` inteiro foi gravado em `filtros`, e `categories_include` é a lista exata de ids que
-- foi ao Keepa. Ou seja, o dado nunca se perdeu — só não estava em coluna consultável. Isto torna
-- a ordem entre aplicar a migration e rodar a varredura irrelevante.
update src_searches
   set category_ids = array(select jsonb_array_elements_text(filtros -> 'categories_include'))
 where category_ids is null
   and jsonb_typeof(filtros -> 'categories_include') = 'array';

comment on column src_searches.category_ids is
  'Todas as categorias cobertas pela busca. Uma so quando e busca simples; ate 50 quando e pacote (categories_include combina com OU). `category_id` fica nula no pacote.';

create index if not exists src_searches_cats_idx on src_searches using gin (category_ids);

-- ---------- `varrida` passa a enxergar a categoria dentro do pacote ----------
-- Só a coluna `varrida` muda. O `left join lateral` continua casando por `category_id`, de
-- propósito: `total_results` de um pacote é do pacote inteiro e atribuí-lo a uma categoria
-- sozinha seria mentira — `passam_nos_filtros` deve continuar vindo só de busca de categoria única.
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

  s.total_results                                  as passam_nos_filtros,
  s.ran_at                                         as sondada_em,
  -- agora conta o pacote: a categoria foi varrida se aparece em QUALQUER busca que trouxe ASINs
  exists (select 1 from src_searches v
           where v.tenant_id = b.tenant_id
             and v.asins is not null
             and b.category_id = any(v.category_ids))  as varrida,

  ceil(b.product_count * b.taxa_max)::int          as estimativa_passam,
  greatest(1, ceil(coalesce(s.total_results, b.product_count * b.taxa_max) / b.teto))::int
                                                   as fatias_sugeridas,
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
  'Arvore de categorias + metricas do Keepa + o que ja foi sondado/varrido. `varrida` cobre buscas em pacote (0048). `fatias_sugeridas` diz em quantas faixas de preco dividir a busca para nao estourar o teto de 10.000 do /query, que trunca EM SILENCIO. `sold_by_amazon_pct` e o campo que mais decide onde entrar.';
