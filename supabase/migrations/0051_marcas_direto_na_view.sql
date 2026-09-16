-- ============================================================
-- 0051_marcas_direto_na_view.sql — a fila de prospecção deixa de ser view própria
--
-- `v_src_marcas_a_prospectar` (0042) calculava oito métricas por marca: produtos nacionais, venda
-- confirmada, GMV/mês, preço médio, teto de custo para 20%, ofertas médias, melhor rank, categorias
-- e ASINs de exemplo. Decisão do dono em 16/09: para escolher quem prospectar primeiro ele usa
-- **duas** — quantidade de produtos e quantidade de avaliações. O resto era peso que ninguém lia.
--
-- Então some, e `v_src_brands` passa a responder sozinha. Uma view a menos para manter em sincronia
-- quando o schema mexer — foi o que aconteceu hoje: a 0050 teve de reescrever cinco views por causa
-- de uma coluna.
--
-- O QUE NÃO PODE SE PERDER NA SIMPLIFICAÇÃO: o filtro de EAN brasileiro. Ele morava na view que
-- está saindo, e é o corte que mais decide: **86% dos produtos não são de fabricante nacional**
-- (3.063 EUA/Canadá, 3.799 sem EAN, 1.256 Brasil, em 16/09). Sem ele, a priorização por avaliações
-- traz a Mueller e a JOBST no topo — marcas grandes que só importam e das quais não há fornecedor
-- brasileiro para achar.
--
-- A saída é não escolher: as duas contagens vão lado a lado, e quem consulta ordena pela que
-- quiser. `produtos` e `avaliacoes` somam tudo; `produtos_br` e `avaliacoes_br` só o nacional.
-- ============================================================

drop view if exists v_src_marcas_a_prospectar;

-- `v_src_candidates`, `v_src_fornecedores` e `v_src_marcas_que_ja_vendo` leem `v_src_brands` e
-- precisam cair antes do replace — o Postgres recusa trocar uma view de que outras dependem.
drop view if exists v_src_candidates;
drop view if exists v_src_fornecedores;
drop view if exists v_src_marcas_que_ja_vendo;
drop view if exists v_src_brands;

create view v_src_brands as
with por_grafia as (
  -- agrega por grafia primeiro: é o que permite escolher o rótulo pela mais frequente sem
  -- reprocessar as linhas duas vezes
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
  -- o rótulo é a grafia que a Amazon devolve mais vezes; `brand_raw` desempata alfabeticamente
  -- para o nome não oscilar quando duas grafias empatam
  (array_agg(g.brand_raw order by g.n desc, g.brand_raw))[1]  as marca,
  array_agg(g.brand_raw order by g.n desc, g.brand_raw)       as grafias,
  sum(g.n)::bigint                                            as produtos,
  sum(g.n_br)::bigint                                         as produtos_br,
  sum(g.aval)::bigint                                         as avaliacoes,
  sum(g.aval_br)::bigint                                      as avaliacoes_br,
  exists (
    select 1 from src_suppliers s
     where s.tenant_id = g.tenant_id
       and marca_chave(s.brand_name) = g.chave
       and s.status <> 'descartado'
  )                                                           as tem_fornecedor
from por_grafia g
group by g.tenant_id, g.chave
order by sum(g.aval) desc, sum(g.n) desc;

grant select on v_src_brands to authenticated, service_role;

comment on view v_src_brands is
  'Marcas, DERIVADAS de src_candidates. Substitui a tabela src_brands (0050) e a fila v_src_marcas_a_prospectar (0051). `produtos`/`avaliacoes` somam tudo; `produtos_br`/`avaliacoes_br` so EAN brasileiro (789/790) -- prospectar marca sem produto nacional nao leva a fornecedor. Ordem padrao: avaliacoes desc.';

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
where not b.tem_fornecedor
group by b.tenant_id, b.marca, b.chave, b.produtos, b.avaliacoes
order by b.produtos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;

comment on view v_src_marcas_que_ja_vendo is
  'Marcas que o dono JA COMPRA e que apareceram na varredura, ainda sem fornecedor cadastrado. O contato mais barato que existe. Casamento por marca_chave dos dois lados (0050).';
