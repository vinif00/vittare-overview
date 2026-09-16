-- ============================================================
-- 0050_marca_por_chave.sql — a marca deixa de ser texto e vira chave calculada
--
-- `src_brands` era um dicionário mantido PELO BOT: para cada marca nova, um upsert com
-- `brand_id` (a marca normalizada), `name_display` e `names_seen`. Medido em 16/09, ela é
-- **100% derivável**: as 2.736 linhas são exatamente os 2.736 `brand_id` distintos de
-- `src_candidates`, zero órfãs, e `site`/`cnpj`/`is_manufacturer` estão todas vazias — o que
-- elas guardariam já vive em `src_suppliers`. Ou seja: um cache manual de um `group by`, que
-- pode divergir e não responde nada que a fonte não responda.
--
-- Pior: a normalização do bot deixava `[A-Z0-9 ]`, mantendo o ESPAÇO e a PONTUAÇÃO. Resultado
-- medido nos dados de hoje:
--
--   37 marcas com mais de uma grafia sob a mesma chave   BIC. / BIC   ·   G.Tech / G-TECH / Gtech
--    3 marcas partidas em duas chaves diferentes         PA MED / PAMED   ·   TAKE CARE / TAKECARE
--                                                        GTECH / G TECH
--
-- A chave nova tira tudo que não é letra ou número. Conferido contra as 2.736: funde exatamente
-- essas 3 e NENHUMA marca distinta — 2.736 → 2.733. Marca partida é pior do que parece: ela
-- divide a contagem de produtos na fila de prospecção e faz a mesma marca aparecer duas vezes
-- para o dono procurar fornecedor.
--
-- `name_display` some por decisão do dono: o rótulo passa a ser o nome que a Amazon devolve, na
-- grafia MAIS FREQUENTE daquela marca, desempatando por ordem alfabética. É determinístico — o
-- nome não muda sozinho quando chega produto novo.
--
-- `src_brands` e `src_candidates.brand_id` SOMEM. Os dois eram escritos pelo bot, e tirá-los com
-- ele em operação quebraria a importação do dia — foi a pedra do `financial_events.raw` na 0047.
-- Aqui não há esse risco: em 16/09 o dono confirmou que o bot está parado e que ajusta o prompt
-- antes da próxima corrida. Então dá para fazer a limpeza inteira de uma vez, em vez de deixar
-- coluna e tabela órfãs esperando um segundo passo que ninguém lembraria de dar.
--
-- A coluna não vira gerada, some: `marca_chave(brand_raw)` responde a mesma coisa, e há um índice
-- por expressão para as consultas. Guardar o valor seria guardar uma cópia que pode divergir da
-- fonte — que é exatamente o defeito que esta migration está corrigindo.
-- ============================================================

-- ---------- derruba o que depende do que vai sair ----------
-- As views precisam cair ANTES da coluna: todas expandem `c.*` ou citam `brand_id`, e o Postgres
-- registra essa dependência na criação. Recriar vem depois, no fim do arquivo.
drop view if exists v_src_candidates;
drop view if exists v_src_fornecedores;
drop view if exists v_src_marcas_variantes;
drop view if exists v_src_marcas_que_ja_vendo;
drop view if exists v_src_marcas_a_prospectar;

-- ---------- a chave ----------
-- IMMUTABLE porque precisa servir a um índice por expressão. `unaccent_imutavel()` nasceu na 0039
-- pelo mesmo motivo: o `unaccent` do Postgres é STABLE, não IMMUTABLE, e índice não aceita isso.
create or replace function marca_chave(txt text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(regexp_replace(upper(unaccent_imutavel(coalesce(txt, ''))), '[^A-Z0-9]', '', 'g'), '')
$$;

comment on function marca_chave(text) is
  'Chave canonica de marca: maiuscula, sem acento, so letras e numeros. Funde BIC./BIC, G.Tech/G-TECH, PA MED/PAMED. Conferida em 16/09 contra 2.736 marcas: funde 3 pares corretos e nenhuma marca distinta.';

create index if not exists src_candidates_marca_chave_idx
  on src_candidates (tenant_id, marca_chave(brand_raw));

-- ---------- o dicionário, agora derivado ----------
-- `marca` é a grafia mais frequente. `count(*) desc, brand_raw` desempata por ordem alfabética,
-- para o rótulo não oscilar quando duas grafias empatam.
create or replace view v_src_brands as
select
  tenant_id,
  marca_chave(brand_raw)                                      as chave,
  (array_agg(brand_raw order by n desc, brand_raw))[1]        as marca,
  array_agg(brand_raw order by n desc, brand_raw)             as grafias,
  sum(n)::bigint                                              as produtos
from (
  select tenant_id, brand_raw, count(*) as n
    from src_candidates
   where brand_raw is not null and status <> 'descartado'
   group by tenant_id, brand_raw
) g
group by tenant_id, marca_chave(brand_raw);

grant select on v_src_brands to authenticated, service_role;

comment on view v_src_brands is
  'Dicionario de marcas, DERIVADO de src_candidates — substitui a tabela src_brands, que era um cache manual do bot. `marca` e a grafia mais frequente; `grafias` lista todas as vistas.';

-- ---------- `src_suppliers` passa a guardar a chave nova ----------
-- Os 55 fornecedores tinham `brand_id` no formato antigo (com espaco: 'PA MED'). Sem isto, o
-- fornecedor da PA MED deixaria de casar com a marca PAMED e a marca voltaria para a fila de
-- prospecção como se ninguém a tivesse procurado.
update src_suppliers
   set brand_id = marca_chave(coalesce(brand_id, brand_name))
 where brand_id is distinct from marca_chave(coalesce(brand_id, brand_name));

-- ---------- e agora o que ficou sem uso ----------
-- `brand_id` em `src_candidates` era a normalização feita pelo bot — que já errou: 4 linhas
-- ficaram com `brand_raw` preenchido e `brand_id` nulo. `marca_chave(brand_raw)` não erra porque
-- não depende de ninguém lembrar de calcular.
alter table src_candidates drop column if exists brand_id;

-- A tabela some junto. Era um cache manual de um `group by` que `v_src_brands` agora faz sobre a
-- fonte. Nada aponta para ela: `src_suppliers.brand_id` é só texto, sem FK.
drop table if exists src_brands;

-- ============================================================
-- As cinco views que liam `src_brands`, agora pela chave.
-- ============================================================

-- ---------- 1. v_src_candidates ----------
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

-- ---------- 2. v_src_fornecedores ----------
-- O casamento com a contagem de produtos passa a ser pela chave, não por `lower(texto)`. É o que
-- faz o fornecedor da "PA MED" enxergar os 69 produtos que estavam partidos entre PA MED e PAMED.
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
  m.produtos                                        as produtos_no_lote
from src_suppliers s
left join v_src_brands m
  on m.tenant_id = s.tenant_id
 and m.chave = marca_chave(s.brand_name)
where s.status <> 'descartado'
order by s.whatsapp is null, m.produtos desc nulls last;

grant select on v_src_fornecedores to authenticated, service_role;

-- ---------- 3. v_src_marcas_variantes ----------
-- Continua sugerindo ordem trocada ("Tapetes Oasis" / "Oasis Tapetes") e marca+modelo
-- ("Venosan" / "VENOSAN 6000"), que a chave NÃO resolve — ela só junta grafia, não semântica.
-- O que muda é o "já fundidas não voltam": agora compara a chave nova, então os pares que a
-- 0050 acabou de unir somem da lista em vez de continuarem sendo sugeridos.
create view v_src_marcas_variantes as
with marcas as (
  select tenant_id, brand_raw, marca_chave(brand_raw) as chave, count(*) as produtos,
         string_to_array(
           regexp_replace(upper(unaccent_imutavel(brand_raw)), '[^A-Z0-9 ]', ' ', 'g'), ' ') as palavras
    from src_candidates
   where brand_raw is not null and status <> 'descartado'
   group by tenant_id, brand_raw
)
select a.tenant_id,
       a.brand_raw as marca_a, a.produtos as produtos_a,
       b.brand_raw as marca_b, b.produtos as produtos_b,
       case when cardinality(array_remove(a.palavras,'')) = cardinality(array_remove(b.palavras,''))
            then 'ordem trocada' else 'marca + modelo' end as motivo
  from marcas a
  join marcas b
    on a.tenant_id = b.tenant_id
   and a.brand_raw < b.brand_raw
   and a.chave is distinct from b.chave                    -- já fundidas pela chave não voltam
   and (
        (array_remove(a.palavras,'') <@ array_remove(b.palavras,'')
         and array_remove(b.palavras,'') <@ array_remove(a.palavras,''))
        or (a.palavras[1] = b.palavras[1] and length(a.palavras[1]) >= 4
            and cardinality(a.palavras) <> cardinality(b.palavras))
       )
 order by a.produtos + b.produtos desc;

grant select on v_src_marcas_variantes to authenticated, service_role;

-- ---------- 4. v_src_marcas_que_ja_vendo ----------
-- Some o truque do `names_seen`. Ele existia para pegar as grafias que a normalização tinha
-- fundido; com a chave, a comparação É a normalização, dos dois lados. Menos código e mais
-- forte: `Laço Bebê` no `sku_map` casa com `LACO BEBE` no candidato sem ninguém manter lista.
create view v_src_marcas_que_ja_vendo as
with minhas as (
  select distinct tenant_id, marca_chave(brand) as chave, brand
    from sku_map
   where brand is not null and trim(brand) <> ''
), candidata as (
  select c.tenant_id,
         b.marca                                     as marca,
         b.chave                                     as chave,
         count(*)                                    as produtos_novos,
         round(avg(c.price), 2)                      as preco_medio
    from src_candidates c
    join v_src_brands b on b.tenant_id = c.tenant_id and b.chave = marca_chave(c.brand_raw)
   where c.status <> 'descartado' and c.brand_raw is not null
     and not exists (
       select 1 from src_suppliers s
        where s.tenant_id = c.tenant_id
          and marca_chave(s.brand_name) = marca_chave(c.brand_raw))
   group by 1, 2, 3
)
select c.tenant_id, c.marca, c.produtos_novos, c.preco_medio,
       count(distinct k.seller_sku)                                  as skus_que_ja_vendo,
       (array_agg(distinct k.seller_sku))[1:5]                       as exemplos
  from candidata c
  join minhas m on m.tenant_id = c.tenant_id and m.chave = c.chave
  join sku_map k on k.tenant_id = c.tenant_id and marca_chave(k.brand) = c.chave
 group by c.tenant_id, c.marca, c.produtos_novos, c.preco_medio
 order by c.produtos_novos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;

-- ---------- 5. v_src_marcas_a_prospectar ----------
-- Agrupa por CHAVE em vez de por texto. É a correção que mais muda resultado: PA MED e PAMED
-- eram duas linhas nesta fila, cada uma com parte dos produtos, e o dono procuraria fornecedor
-- duas vezes para a mesma empresa.
create view v_src_marcas_a_prospectar as
with br as (
  -- só produto de fabricante nacional. `sem_ean` fica de fora: é desconhecido, não é brasileiro.
  select marca_chave(c.brand_raw) as chave, c.*
    from src_candidates c
   where c.status <> 'descartado'
     and c.origem_ean = 'brasil'
     and c.brand_raw is not null
), agg as (
  select
    tenant_id, chave,
    count(*)                                              as produtos_br,
    count(*) filter (where monthly_sold is not null)      as com_venda_confirmada,
    sum(monthly_sold)                                     as unidades_mes_confirmadas,
    count(*) filter (where amazon_sells)                  as amazon_domina,
    round(avg(price), 2)                                  as preco_medio,
    round(avg(teto20), 2)                                 as teto_custo_20_medio,
    -- o tamanho do negócio, não o tamanho do catálogo: receita/mês só do que tem venda medida
    round(sum(price * coalesce(monthly_sold, 0)), 2)      as gmv_mes_confirmado,
    round(avg(offer_count), 1)                            as ofertas_media,
    min(sales_rank_90d)                                   as melhor_rank,
    (array_agg(distinct category_name) filter (where category_name is not null))[1:3] as categorias,
    (array_agg(external_id order by coalesce(monthly_sold,0) desc, price desc))[1:3]  as asins_exemplo
  from (
    select b.*,
           b.price - b.price * coalesce(s.src_referral_pct, 0.1350)
                   - case when b.price >= coalesce(s.src_frete_flat_min, 79) then coalesce(s.src_frete_flat, 6)
                          else coalesce(b.fba_fee, 0) end
                   - b.price * coalesce(s.tax_pct, 0)
                   - b.price * coalesce(s.src_ads_pct, 0.04)
                   - b.price * 0.20                                     as teto20
      from br b left join settings s on s.tenant_id = b.tenant_id
  ) x
  group by tenant_id, chave
)
select a.tenant_id,
       d.marca,
       a.produtos_br, a.com_venda_confirmada, a.unidades_mes_confirmadas, a.gmv_mes_confirmado,
       a.preco_medio, a.teto_custo_20_medio, a.ofertas_media, a.amazon_domina, a.melhor_rank,
       a.categorias, a.asins_exemplo,
       -- quanto da marca ficou de fora por não ter EAN: se for muito, a contagem acima subestima
       (select count(*) from src_candidates c2
         where c2.tenant_id = a.tenant_id
           and marca_chave(c2.brand_raw) = a.chave
           and c2.status <> 'descartado' and c2.origem_ean = 'sem_ean')  as produtos_sem_ean
  from agg a
  join v_src_brands d on d.tenant_id = a.tenant_id and d.chave = a.chave
 where not exists (
   select 1 from src_suppliers s
    where s.tenant_id = a.tenant_id and marca_chave(s.brand_name) = a.chave)
 -- fato antes de palpite: venda medida pela Amazon primeiro, depois tamanho do catálogo nacional
 order by a.com_venda_confirmada desc, a.produtos_br desc;

grant select on v_src_marcas_a_prospectar to authenticated, service_role;

comment on view v_src_marcas_a_prospectar is
  'Fila de prospeccao QUALIFICADA: so produtos de EAN brasileiro, agrupados pela CHAVE da marca (0050), sem fornecedor ainda. Sem score — ordena por venda confirmada e depois por catalogo nacional.';
