-- ============================================================
-- 0042_marcas_a_prospectar.sql — a fila de prospecção, qualificada
--
-- `v_src_marcas_sem_fornecedor` (0034) ordena por `produtos_no_lote`, e com o lote grande isso
-- deixou de servir. O topo da fila em 15/09, com 8.720 candidatos:
--
--     AIRCUTE    156 produtos → 0 com EAN brasileiro
--     JOBST      136 produtos → 0
--     CHARMKING  117 produtos → 0
--     SOULWIT     77 produtos → 0
--     REELINDRY   73 produtos → 0
--
-- Seis das dez maiores marcas não tinham UM produto de fabricante nacional. Prospectar essas é
-- procurar fornecedor brasileiro de marca chinesa: não existe. De 2.781 marcas, só **330** têm ao
-- menos um produto com EAN brasileiro.
--
-- Esta view conta SÓ os produtos de EAN brasileiro — decisão do dono: qualificar depois de filtrar
-- o EAN, não antes. Com isso o topo vira Sigvaris (132), Kendall (110), Venosan (57), Hidrolight
-- (43), Mercur, Chantal — todas do nicho, todas com fabricante nacional real.
--
-- NÃO HÁ SCORE, de propósito. É a mesma decisão registrada na 0032: sem preço de custo não existe
-- margem, e ordenar por proxy dá falsa precisão. A ordenação é por FATO — primeiro as marcas com
-- venda confirmada pela Amazon (`monthly_sold`), depois por número de produtos nacionais. Quem lê
-- pondera o resto com as colunas à vista.
-- ============================================================

create or replace view v_src_marcas_a_prospectar as
with br as (
  -- só produto de fabricante nacional. `sem_ean` fica de fora: é desconhecido, não é brasileiro.
  -- `c.*` já traz `tenant_id`; listá-lo de novo duplicaria a coluna e tornaria toda referência
  -- posterior ambígua (`42702: column reference "tenant_id" is ambiguous`).
  select coalesce(b.name_display, c.brand_raw) as marca,
         c.*
    from src_candidates c
    left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
   where c.status <> 'descartado'
     and c.origem_ean = 'brasil'
     and c.brand_raw is not null
), agg as (
  select
    tenant_id, marca,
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
  group by tenant_id, marca
)
select a.tenant_id, a.marca,
       a.produtos_br, a.com_venda_confirmada, a.unidades_mes_confirmadas, a.gmv_mes_confirmado,
       a.preco_medio, a.teto_custo_20_medio, a.ofertas_media, a.amazon_domina, a.melhor_rank,
       a.categorias, a.asins_exemplo,
       -- quanto da marca ficou de fora por não ter EAN: se for muito, a contagem acima subestima
       (select count(*) from src_candidates c2
         left join src_brands b2 on b2.tenant_id = c2.tenant_id and b2.brand_id = c2.brand_id
        where c2.tenant_id = a.tenant_id
          and coalesce(b2.name_display, c2.brand_raw) = a.marca
          and c2.status <> 'descartado' and c2.origem_ean = 'sem_ean')  as produtos_sem_ean
  from agg a
 where not exists (
   select 1 from src_suppliers s
    where s.tenant_id = a.tenant_id and lower(s.brand_name) = lower(a.marca))
 -- fato antes de palpite: venda medida pela Amazon primeiro, depois tamanho do catálogo nacional
 order by a.com_venda_confirmada desc, a.produtos_br desc;

grant select on v_src_marcas_a_prospectar to authenticated, service_role;

comment on view v_src_marcas_a_prospectar is
  'Fila de prospeccao QUALIFICADA: so produtos de EAN brasileiro, agrupados por marca, sem fornecedor ainda. Sem score — ordena por venda confirmada e depois por catalogo nacional.';
