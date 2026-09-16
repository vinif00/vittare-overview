-- ============================================================
-- 0054_marcas_sem_estourar_o_timeout.sql — a view de marcas para de recalcular tudo
--
-- Com 8.739 candidatos `v_src_brands` respondia na hora. Com **23.007**, depois da primeira corrida
-- cheia do bot em 16/09, ela passou a levar **4,7 s para devolver 5 linhas**, e um `count` exato
-- estourou o statement timeout de 8 s do Supabase. O problema chegou 17× mais cedo do que eu previ
-- ao propô-la ("em 400 mil pode passar dos 8 s") — e cresce com a varredura, que está rodando.
--
-- Duas causas, as duas de desenho:
--
-- 1. `marca_chave()` era chamada POR LINHA. O `group by` da CTE tinha `marca_chave(brand_raw)` junto
--    de `brand_raw`, então 23.007 linhas × 2 chamadas de `regexp_replace` + `unaccent`. Mas só
--    existem **7.085 grafias distintas**: agrupar por `brand_raw` primeiro e só então calcular a
--    chave faz 7.085 chamadas em vez de 46.014. Mesmo resultado, 6× menos trabalho.
--
-- 2. `v_src_candidates` fazia JOIN com a agregação só para pegar o rótulo da marca. Isso obrigava a
--    agregação inteira a rodar em TODA consulta de candidato — o caminho mais quente do sistema
--    pagando o custo do mais frio. E era desnecessário: o rótulo que se quer numa linha de produto
--    é o nome que a Amazon devolve NAQUELE produto, que é o próprio `brand_raw`. A grafia canônica
--    só importa quando se agrupa, e aí quem responde é `v_src_brands`.
--
-- Some também o `order by` de dentro da view: ele forçava a ordenação completa mesmo num `limit 5`.
-- Quem consulta ordena — as consultas da skill já fazem isso explicitamente.
-- ============================================================

drop view if exists v_src_candidates;
drop view if exists v_src_fornecedores;
drop view if exists v_src_marcas_que_ja_vendo;
drop view if exists v_src_brands;

create view v_src_brands as
with por_grafia as (
  -- agrupa pelo TEXTO primeiro: nenhuma chamada de função no `group by`
  select
    c.tenant_id,
    c.brand_raw,
    count(*)                                                            as n,
    count(*) filter (where c.origem_ean = 'brasil')                     as n_br,
    coalesce(sum(c.reviews_count), 0)                                   as aval,
    coalesce(sum(c.reviews_count) filter (where c.origem_ean = 'brasil'), 0) as aval_br
  from src_candidates c
  where c.brand_raw is not null and c.status <> 'descartado'
  group by c.tenant_id, c.brand_raw
), com_chave as (
  -- e só agora calcula a chave: uma vez por grafia distinta (7.085), não por linha (23.007)
  select g.*, marca_chave(g.brand_raw) as chave from por_grafia g
)
select
  k.tenant_id,
  k.chave,
  (array_agg(k.brand_raw order by k.n desc, k.brand_raw))[1]  as marca,
  array_agg(k.brand_raw order by k.n desc, k.brand_raw)       as grafias,
  sum(k.n)::bigint                                            as produtos,
  sum(k.n_br)::bigint                                         as produtos_br,
  sum(k.aval)::bigint                                         as avaliacoes,
  sum(k.aval_br)::bigint                                      as avaliacoes_br,
  f.ja_procurada,
  f.tem_contato,
  f.so_telefone,
  f.procurada_em
from com_chave k
left join lateral (
  select
    count(*) > 0                                                          as ja_procurada,
    -- `telefone_comercial` NÃO entra: quem vai abordar é uma IA, e voz exige humano
    coalesce(bool_or(s.whatsapp is not null or s.email is not null
            or s.formulario_url is not null), false)                      as tem_contato,
    coalesce(bool_or(s.telefone_comercial is not null
            and s.whatsapp is null and s.email is null
            and s.formulario_url is null), false)                         as so_telefone,
    max(s.searched_at)                                                    as procurada_em
  from src_suppliers s
  where s.tenant_id = k.tenant_id
    and marca_chave(s.brand_name) = k.chave
    and s.status <> 'descartado'
) f on true
group by k.tenant_id, k.chave, f.ja_procurada, f.tem_contato, f.so_telefone, f.procurada_em;

grant select on v_src_brands to authenticated, service_role;

comment on view v_src_brands is
  'Marcas, DERIVADAS de src_candidates. `produtos`/`avaliacoes` somam tudo; `produtos_br`/`avaliacoes_br` so EAN brasileiro. `ja_procurada` evita reprocurar em loop; `tem_contato` e canal que uma IA CONSEGUE USAR (whatsapp, email ou formulario -- telefone nao entra, voz exige humano); `so_telefone` marca quem tem apenas fixo. SEM order by de proposito: quem consulta ordena (0054).';

-- ---------- v_src_candidates: sem o join com a agregação ----------
-- `marca` passa a ser `brand_raw` direto. Numa linha de produto, o nome certo é o que a Amazon
-- devolve naquele produto; a grafia canônica da marca é assunto de `v_src_brands`. `marca_chave`
-- continua exposta para quem precisar juntar por marca sem reprocessar a normalização.
create view v_src_candidates as
with base as (
  select
    c.*,
    coalesce(s.tax_pct, 0)                as tax_pct,
    coalesce(s.src_referral_pct, 0.1350)  as referral_pct,
    coalesce(s.src_ads_pct, 0.0400)       as ads_pct,
    case
      when c.price >= coalesce(s.src_frete_flat_min, 79.00) then coalesce(s.src_frete_flat, 6.00)
      else coalesce(c.fba_fee, 0)
    end                                   as logistica
  from src_candidates c
  left join settings s on s.tenant_id = c.tenant_id
  where c.status <> 'descartado'
)
select
  tenant_id, source, marketplace, external_id, title, image_url,
  brand_raw              as marca,
  marca_chave(brand_raw) as marca_chave,
  category_name, category_tree, category_root, price, ean,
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
  origem_ean,

  case when monthly_sold is not null then 'amazon'
       when reviews_delta_30 is not null then 'proxy_avaliacoes'
       else 'sem_sinal' end                               as origem_demanda,
  status, discarded_reason, first_seen_at, synced_at
from base;

grant select on v_src_candidates to authenticated, service_role;

-- ---------- as duas que precisam mesmo do agregado ----------
-- Estas somam produtos por marca, então a agregação é o ponto. Rodam sobre dezenas de linhas de
-- `src_suppliers` ou `sku_map`, não sobre o catálogo inteiro, e são consultadas raramente.

create view v_src_fornecedores as
select
  s.tenant_id,
  s.brand_name                                      as marca,
  s.company_name                                    as empresa,
  s.whatsapp                                        as telefone,
  s.email,
  s.url_revenda,
  s.requer_formulario                               as precisa_formulario,
  s.formulario_url,
  s.formulario_campos,
  s.contato_preferencial,
  case
    when s.blocked then 'bloqueado (opt-out)'
    when s.contato_preferencial = 'whatsapp'   and s.whatsapp is not null           then 'WhatsApp'
    when s.contato_preferencial = 'email'      and s.email is not null              then 'e-mail'
    when s.contato_preferencial = 'formulario' and s.formulario_url is not null     then 'formulario'
    when s.contato_preferencial = 'telefone'   and s.telefone_comercial is not null
      then 'telefone (' || s.telefone_comercial || ')'
    when s.whatsapp is not null           then 'WhatsApp'
    when s.email is not null              then 'e-mail'
    when s.requer_formulario              then 'formulario'
    when s.telefone_comercial is not null then 'telefone (' || s.telefone_comercial || ')'
    else 'sem contato'
  end                                               as como_abordar,
  s.telefone_comercial,
  s.cnpj, s.site, s.is_manufacturer,
  s.canal_revenda, s.pedido_minimo_brl, s.condicoes,
  s.confidence, s.source_urls, s.notes,
  s.status, s.blocked, s.searched_at,
  m.produtos                                        as produtos_no_lote,
  m.produtos_br,
  m.avaliacoes
from src_suppliers s
left join v_src_brands m
  on m.tenant_id = s.tenant_id
 and m.chave = marca_chave(s.brand_name)
where s.status <> 'descartado';

grant select on v_src_fornecedores to authenticated, service_role;

create view v_src_marcas_que_ja_vendo as
with minhas as (
  select distinct tenant_id, marca_chave(brand) as chave
    from sku_map
   where brand is not null and trim(brand) <> ''
)
select
  b.tenant_id, b.marca, b.chave,
  b.produtos                                  as produtos_novos,
  b.avaliacoes,
  count(distinct k.seller_sku)                as skus_que_ja_vendo,
  (array_agg(distinct k.seller_sku))[1:5]     as exemplos
from v_src_brands b
join minhas m on m.tenant_id = b.tenant_id and m.chave = b.chave
join sku_map k on k.tenant_id = b.tenant_id and marca_chave(k.brand) = b.chave
where not b.tem_contato
group by b.tenant_id, b.marca, b.chave, b.produtos, b.avaliacoes;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;

comment on view v_src_marcas_que_ja_vendo is
  'Marcas que o dono JA COMPRA e que apareceram na varredura, ainda sem canal para a IA. O contato mais barato que existe. Casamento por marca_chave dos dois lados.';
