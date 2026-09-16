-- ============================================================
-- 0038_candidatos_schema_viewer.sql — alinha `src_candidates` ao export real do Product Viewer
--
-- O export da UI tem schema FIXO de 29 colunas (conferido em 15/09/2026). Duas colunas que a 0032
-- assumia simplesmente NÃO EXISTEM nele, e o importador vinha lendo errado por causa disso:
--
--   `Total Offer Count`            → não existe. O que existe é `New Offer Count: Current`.
--   `Sales Rank: 90 days drop %`   → não existe. O que existe é `Sales Rank: 90 days avg.`.
--
-- A segunda era pior que um campo vazio: `rank_drops_30` estava sendo alimentado com uma
-- PORCENTAGEM DE 90 DIAS, enquanto o nome promete contagem de quedas em 30. Resultado no lote de
-- 14/09: 292 de 587 valores negativos, mínimo −298. Contagem de quedas não pode ser negativa — a
-- coluna era inutilizável e qualquer ordenação por "demanda" que a usasse saía errada. Some-se ao
-- proxy de avaliações quebrado e o saldo é que `monthly_sold` (46% de cobertura) era o ÚNICO sinal
-- de demanda confiável. Por isso `rank_drops_30` é removida em vez de renomeada: não há dado bom
-- por trás dela.
--
-- No lugar entram colunas que o export realmente tem e que respondem perguntas que apareceram:
--
--   `sales_rank_90d`   separa "ninguém vendendo porque é oportunidade" de "listing morto" — metade
--                      do catálogo da Copespuma estava sem buy box e não havia como distinguir
--   `category_tree`    o caminho completo. Foi com ele que se descobriu que 11 dos 72 produtos da
--                      Copespuma estavam em ramos NUNCA varridos (Casa › Móveis, Bebês, Esporte)
--   `price_90d_avg`    preço atual contra média de 90 dias: diz se a buy box de hoje é típica
--   `flipability_90d`  volatilidade da buy box
--   `image_url`        o site já tem `ProductThumb`; sem isto a tela de oportunidades nasce cega
--
-- `raw` fica SEM USO e é removida. A 0032 a criou como cache do payload, o importador nunca a
-- preencheu, e agora as 29 colunas do export têm destino tipado — guardar a linha crua ao lado
-- seria duplicar tudo para não responder nada. Menos uma coluna para podar, e a lição do
-- `financial_events` (373 MB de `raw` que nenhuma view lia) não se repete por inércia.
-- ============================================================

-- Uma coluna tipada para CADA uma das 29 do export — decisão do dono em 15/09: "quero todas".
-- Sem isto, 11 delas ficariam sem destino: teria de castear string em toda consulta e não daria
-- para indexar. Quem grava é o bot do dono, direto na tabela, com os dados já parseados.
alter table src_candidates
  -- identidade e apresentação
  add column if not exists locale           text,
  add column if not exists image_url        text,
  add column if not exists item_highlights  text,
  -- demanda
  add column if not exists sales_rank_90d   integer,
  -- avaliações: os valores CRUS de cada janela. A 0032 guardava só o delta calculado, e quando o
  -- proxy se mostrou quebrado (caso da cortina, 1.732 aval/mês) não havia como refazer a conta
  -- nem checar a monotonicidade `avg30 >= avg90 >= avg180 >= avg365`.
  add column if not exists reviews_avg_30d  integer,
  add column if not exists reviews_avg_90d  integer,
  add column if not exists reviews_avg_180d integer,
  add column if not exists reviews_avg_365d integer,
  -- preço e buy box
  add column if not exists price_90d_avg    numeric(12,2),
  add column if not exists amazon_bb_pct    numeric(5,2),   -- o número; `amazon_sells` e so o > 10%
  add column if not exists flipability_90d  integer,
  -- categoria
  add column if not exists category_tree    text,
  add column if not exists category_root    text,
  -- dimensões: pesam no FBA e na decisão de frete do fornecedor
  add column if not exists package_dim_cm3  integer,
  add column if not exists item_dim_cm3     integer,
  add column if not exists item_weight_g    integer;

comment on column src_candidates.sales_rank_90d  is 'Sales Rank: 90 days avg. Menor = vende mais. Separa listing morto de oportunidade.';
comment on column src_candidates.category_tree   is 'Caminho completo (Categories: Tree). Diz se o produto veio de um ramo varrido.';
comment on column src_candidates.price_90d_avg   is 'Buy Box: 90 days avg. Comparar com `price` para saber se o preco de hoje e tipico.';
comment on column src_candidates.flipability_90d is 'Buy Box: Flipability 90 days. Volatilidade da buy box.';
comment on column src_candidates.amazon_bb_pct   is 'Buy Box: % Amazon 90 days, o numero. `amazon_sells` e apenas este valor > 10.';
comment on column src_candidates.reviews_avg_180d is 'Media de 180d da contagem de avaliacoes. Guardar as 4 janelas permite validar avg30>=avg90>=avg180>=avg365 antes de usar o proxy de demanda — a serie so cresce, entao violacao = degrau (reagrupamento de variacao pela Amazon), e o proxy deve devolver NULO.';

-- A view seleciona as colunas removidas, então precisa sair antes dos drops.
drop view if exists v_src_candidates;
alter table src_candidates drop column if exists rank_drops_30;
alter table src_candidates drop column if exists raw;

create view v_src_candidates as
with base as (
  select
    c.*,
    coalesce(b.name_display, c.brand_raw) as marca_resolvida,
    coalesce(s.tax_pct, 0)                as tax_pct,
    coalesce(s.src_referral_pct, 0.1350)  as referral_pct,
    coalesce(s.src_ads_pct, 0.0400)       as ads_pct,
    case
      when c.price >= coalesce(s.src_frete_flat_min, 79.00) then coalesce(s.src_frete_flat, 6.00)
      else coalesce(c.fba_fee, 0)
    end                                   as logistica
  from src_candidates c
  left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
  left join settings   s on s.tenant_id = c.tenant_id
  where c.status <> 'descartado'
)
select
  tenant_id, source, marketplace, external_id, title, image_url,
  marca_resolvida as marca,
  brand_id, category_name, category_tree, category_root, price, ean,
  rating, reviews_count, reviews_delta_30, reviews_delta_90,
  monthly_sold, sales_rank_90d, offer_count, amazon_sells, amazon_bb_pct,
  price_90d_avg, flipability_90d,
  weight_g, item_weight_g, package_dim_cm3, item_dim_cm3,
  reviews_avg_30d, reviews_avg_90d, reviews_avg_180d, reviews_avg_365d,
  -- o proxy de demanda só vale quando a série é monotônica; degrau devolve nulo em vez de número
  (reviews_avg_30d >= reviews_avg_90d
   and reviews_avg_90d >= reviews_avg_180d
   and reviews_avg_180d >= reviews_avg_365d)                as reviews_serie_ok,

  logistica,
  round(price * referral_pct, 2)                          as comissao_brl,
  round(price * tax_pct, 2)                               as imposto_brl,
  round(price * ads_pct, 2)                               as ads_brl,

  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct, 2)     as sobra_unidade,
  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct
              - price * 0.20, 2)                          as teto_custo_20,
  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct
              - price * 0.30, 2)                          as teto_custo_30,

  referral_fee_pct                                        as referral_fee_pct_keepa,
  fba_fee                                                 as fba_fee_keepa,

  case when monthly_sold is not null then 'amazon'
       when reviews_delta_30 is not null then 'proxy_avaliacoes'
       else 'sem_sinal' end                               as origem_demanda,
  status, discarded_reason, first_seen_at, synced_at
from base;

grant select on v_src_candidates to authenticated, service_role;

-- ---------- A fila do bot: ASINs achados pela busca que ainda não foram detalhados ----------
-- O `/query` do Keepa devolve ASIN; o detalhe vem do export da UI. Esta view é a diferença entre
-- os dois: o que a busca já achou e o Product Viewer ainda não leu. É o que o bot consome todo dia.
--
-- `limit 10000` NÃO fica aqui de propósito — é limite da UI do Keepa, não do dado. Quem consome
-- aplica o seu próprio limite, e assim a view continua servindo para conferir o tamanho da fila.

create or replace view v_src_asins_pendentes as
select distinct a.asin
  from src_searches s
  cross join lateral unnest(s.asins) as a(asin)
 where s.asins is not null
   and not exists (
     select 1 from src_candidates c
      where c.tenant_id = s.tenant_id
        and c.source    = 'keepa'
        and c.external_id = a.asin
   );

grant select on v_src_asins_pendentes to authenticated, service_role;

-- Sem `raw` em `src_candidates`, a poda dela perde objeto. `prune_src_raw()` (0032) só tocava
-- nessa coluna, então some junto com a política — não deixar função morta apontando para coluna
-- que não existe mais.
drop function if exists prune_src_raw();
delete from raw_retention where source = 'keepa:product';
