-- ============================================================
-- 0053_contato_que_a_ia_usa.sql — "tem contato" passa a significar "a IA consegue abordar"
--
-- Quem vai falar com o fornecedor é uma IA, por WhatsApp ou e-mail (decisão do dono em 16/09).
-- Isso muda o que conta como resolvido: `telefone_comercial` é um canal de verdade, mas **voz exige
-- humano**. Uma marca que só publica fixo saía da fila como se estivesse pronta, e não estava.
--
-- São 5 dos 55 fornecedores de hoje — e entre eles **COPESPUMA e Dunlopillo**, justamente as de
-- colchão com o maior ticket visto na varredura. Elas estavam marcadas `contato_ok` com um fixo, e
-- a IA não teria o que fazer com elas.
--
-- `tem_contato` passa a ser whatsapp OU e-mail OU formulário. Formulário fica dentro porque um bot
-- de navegador preenche — é o caso do bot do dono. Telefone sai, e ganha `so_telefone` para não se
-- perder: a marca continua na fila, mas quem consulta sabe que já há por onde ligar se quiser.
--
-- O e-mail vira alvo de primeira classe na busca, não achado incidental: é o canal mais fácil de
-- encontrar (`comercial@`, `vendas@`) e o mais simples de automatizar. Hoje 30 dos 55 têm e-mail
-- contra 19 com WhatsApp.
-- ============================================================

drop view if exists v_src_candidates;
drop view if exists v_src_fornecedores;
drop view if exists v_src_marcas_que_ja_vendo;
drop view if exists v_src_brands;

create view v_src_brands as
with por_grafia as (
  select
    c.tenant_id,
    marca_chave(c.brand_raw)                                            as chave,
    c.brand_raw,
    count(*)                                                            as n,
    count(*) filter (where c.origem_ean = 'brasil')                     as n_br,
    coalesce(sum(c.reviews_count), 0)                                   as aval,
    coalesce(sum(c.reviews_count) filter (where c.origem_ean = 'brasil'), 0) as aval_br
  from src_candidates c
  where c.brand_raw is not null and c.status <> 'descartado'
  group by c.tenant_id, marca_chave(c.brand_raw), c.brand_raw
)
select
  g.tenant_id,
  g.chave,
  (array_agg(g.brand_raw order by g.n desc, g.brand_raw))[1]  as marca,
  array_agg(g.brand_raw order by g.n desc, g.brand_raw)       as grafias,
  sum(g.n)::bigint                                            as produtos,
  sum(g.n_br)::bigint                                         as produtos_br,
  sum(g.aval)::bigint                                         as avaliacoes,
  sum(g.aval_br)::bigint                                      as avaliacoes_br,
  f.ja_procurada,
  f.tem_contato,
  f.so_telefone,
  f.procurada_em
from por_grafia g
left join lateral (
  select
    -- `count(*) > 0`, não uma constante `true`: o lateral devolve UMA linha mesmo sem fornecedor
    -- nenhum (é a natureza do agregado sem `group by`), e uma constante marcaria toda marca nunca
    -- procurada como já procurada — o oposto do que esta migration existe para fazer.
    count(*) > 0                                                          as ja_procurada,
    -- `telefone_comercial` NÃO entra: quem vai abordar é uma IA, e voz exige humano. Marca que só
    -- publica fixo continua na fila para se procurar e-mail ou WhatsApp.
    coalesce(bool_or(s.whatsapp is not null or s.email is not null
            or s.formulario_url is not null), false)                      as tem_contato,
    coalesce(bool_or(s.telefone_comercial is not null
            and s.whatsapp is null and s.email is null
            and s.formulario_url is null), false)                         as so_telefone,
    max(s.searched_at)                                                    as procurada_em
  from src_suppliers s
  where s.tenant_id = g.tenant_id
    and marca_chave(s.brand_name) = g.chave
    and s.status <> 'descartado'
) f on true
group by g.tenant_id, g.chave, f.ja_procurada, f.tem_contato, f.so_telefone, f.procurada_em
order by sum(g.aval) desc, sum(g.n) desc;

grant select on v_src_brands to authenticated, service_role;

comment on view v_src_brands is
  'Marcas, DERIVADAS de src_candidates. `produtos`/`avaliacoes` somam tudo; `produtos_br`/`avaliacoes_br` so EAN brasileiro. `ja_procurada` evita reprocurar em loop; `tem_contato` e canal que uma IA CONSEGUE USAR (whatsapp, email ou formulario -- telefone nao entra, voz exige humano); `so_telefone` marca quem tem apenas fixo e continua valendo procura; `procurada_em` permite reabrir depois de uma janela. Ver 0053.';

-- ---------- as três que liam a view voltam, sem mudança de conteúdo ----------

create view v_src_candidates as
with base as (
  select
    c.*,
    coalesce(b.marca, c.brand_raw)        as marca_resolvida,
    coalesce(s.tax_pct, 0)                as tax_pct,
    coalesce(s.src_referral_pct, 0.1350)  as referral_pct,
    coalesce(s.src_ads_pct, 0.0400)       as ads_pct,
    case
      when c.price >= coalesce(s.src_frete_flat_min, 79.00) then coalesce(s.src_frete_flat, 6.00)
      else coalesce(c.fba_fee, 0)
    end                                   as logistica
  from src_candidates c
  left join v_src_brands b on b.tenant_id = c.tenant_id and b.chave = marca_chave(c.brand_raw)
  left join settings   s on s.tenant_id = c.tenant_id
  where c.status <> 'descartado'
)
select
  tenant_id, source, marketplace, external_id, title, image_url,
  marca_resolvida as marca,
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
where s.status <> 'descartado'
order by s.whatsapp is null, m.produtos desc nulls last;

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
group by b.tenant_id, b.marca, b.chave, b.produtos, b.avaliacoes
order by b.produtos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;

comment on view v_src_marcas_que_ja_vendo is
  'Marcas que o dono JA COMPRA e que apareceram na varredura, ainda sem fornecedor cadastrado. O contato mais barato que existe. Casamento por marca_chave dos dois lados (0050).';
