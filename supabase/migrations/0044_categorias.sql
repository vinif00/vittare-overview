-- ============================================================
-- 0044_categorias.sql — a árvore de categorias da Amazon BR, com as métricas que o Keepa dá
--
-- Até aqui a escolha de categoria era feita no escuro. As 10 varridas em 14/09 foram herdadas sem
-- lista de alternativas, e ao mapear a árvore em 15/09 apareceram ramos que nunca tinham sido
-- considerados e que estavam nos dados por acidente: `Casa › Móveis` (349 mil produtos, onde estão
-- os colchões), `Bebês` como RAIZ própria (diferente de "Cuidados com Bebês", que fica dentro de
-- Saúde), e `Esporte`.
--
-- O `/category` custa **1 token por 10 categorias** e devolve muito mais que a contagem. Os campos
-- que mudam decisão, medidos em 15/09:
--
--   sold_by_amazon_pct   Ferramentas Manuais tem 35,4% da buy box na mão da AMAZON; as categorias
--                        de Saúde ficam entre 8 e 18%. Entrar onde a Amazon domina é outro jogo.
--   avg_offer_count_new  concorrência média. `Artigos para Festa` tem 1,2 — quase ninguém disputa.
--   avg_buy_box          ticket médio, que decide capital de giro por unidade.
--   brand_count          quantas marcas existem ali: proxy de quão fragmentado é o fornecimento.
--
-- Guarda TUDO que a API devolve, inclusive os arrays (`top_brands`, `top_sellers`): o custo é o
-- mesmo e descobrir depois que faltou um campo significa repagar a varredura inteira.
--
-- `explorado` existe porque a árvore é grande e o bucket é de 60 tokens a 1/min: o mapeamento é
-- retomável, roda em pedaços, e nunca repete o que já trouxe.
-- ============================================================

create table if not exists src_categories (
  tenant_id               uuid not null references tenants(id),
  category_id             text not null,
  domain_id               integer,
  name                    text,
  context_free_name       text,
  parent_id               text,
  depth                   integer,          -- 1 = raiz
  children_ids            text[],

  -- tamanho e fragmentação
  product_count           integer,
  brand_count             integer,
  seller_count            integer,

  -- preço
  avg_buy_box             numeric(12,2),    -- em reais; a API manda em centavos
  avg_buy_box_90          numeric(12,2),
  avg_buy_box_365         numeric(12,2),
  avg_buy_box_deviation   numeric(12,2),

  -- concorrência e quem domina
  avg_offer_count_new     numeric(6,2),
  avg_offer_count_used    numeric(6,2),
  sold_by_amazon_pct      numeric(5,2),     -- O CAMPO MAIS DECISIVO desta tabela
  is_fba_pct              numeric(5,2),
  has_coupon_pct          numeric(5,2),

  -- qualidade e movimento
  avg_rating              numeric(4,2),
  avg_review_count        numeric(12,2),
  avg_delta_pct_30_amazon numeric(8,2),
  avg_delta_pct_30_buybox numeric(8,2),
  avg_delta_pct_90_amazon numeric(8,2),
  avg_delta_pct_90_buybox numeric(8,2),
  highest_rank            integer,
  lowest_rank             integer,

  -- quem está lá
  top_brands              text[],
  top_sellers             text[],
  related_seller_names    text[],

  is_browse_node          boolean,
  website_display_group   text,

  explorado               boolean not null default false,  -- os filhos já foram buscados?
  synced_at               timestamptz not null default now(),
  primary key (tenant_id, category_id)
);

create index if not exists src_categories_parent_idx   on src_categories(tenant_id, parent_id);
create index if not exists src_categories_depth_idx    on src_categories(tenant_id, depth);
create index if not exists src_categories_pendente_idx on src_categories(tenant_id, explorado) where not explorado;

alter table src_categories enable row level security;
drop policy if exists src_categories_tenant on src_categories;
create policy src_categories_tenant on src_categories
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
grant select, insert, update, delete on src_categories to authenticated, service_role;

-- ---------- A tabela como se escolhe categoria ----------
-- Junta com `src_searches` para dizer o que JÁ foi varrido ou sondado — sem isso, é fácil repagar
-- uma busca que já foi feita, ou sondar de novo o que já se sabe.

create or replace view v_src_categorias as
select
  c.tenant_id, c.category_id, c.depth,
  -- caminho legível: pai › filho
  coalesce(p.name || ' › ', '') || c.name          as caminho,
  c.name, c.parent_id,
  c.product_count, c.brand_count, c.seller_count,
  c.sold_by_amazon_pct, c.avg_offer_count_new, c.avg_rating,
  round(c.avg_buy_box / 100, 2)                    as buy_box_medio,
  c.top_brands,
  cardinality(coalesce(c.children_ids, '{}'))      as filhos,
  c.explorado,
  -- o que já se sabe desta categoria
  s.total_results                                  as passam_nos_filtros,
  s.ran_at                                         as sondada_em,
  exists (select 1 from src_searches v
           where v.tenant_id = c.tenant_id and v.category_id = c.category_id
             and v.asins is not null)              as varrida
from src_categories c
left join src_categories p on p.tenant_id = c.tenant_id and p.category_id = c.parent_id
left join lateral (
  select total_results, ran_at from src_searches s2
   where s2.tenant_id = c.tenant_id and s2.category_id = c.category_id
   order by s2.ran_at desc limit 1
) s on true
order by c.product_count desc nulls last;

grant select on v_src_categorias to authenticated, service_role;

comment on view v_src_categorias is
  'Arvore de categorias com metricas do Keepa + o que ja foi sondado/varrido. `sold_by_amazon_pct` e o campo que mais decide: acima de ~25% a Amazon domina a buy box e a categoria e outro jogo.';
