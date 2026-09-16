-- ============================================================
-- 0041_marca_do_sku.sql — a marca dos SKUs do dono vem da Amazon, não de adivinhação
--
-- `sku_map` nunca teve a marca. Por isso a view "marcas que eu já vendo" (0039) tentava deduzi-la
-- casando texto do `seller_sku` + `title` — e o resultado foi ruim de um jeito quase cômico:
--
--     "Minha Estrelinha" → MINHA  casou com ca-MINHA-da
--     "MINI DINI..."     → MINI   casou com alu-MINI-o
--     "Mobil Saúde"      → MOBIL  casou com i-MOBIL-izadora
--
-- De 32 marcas apontadas, 2 eram verdade. A 0040 apertou o casamento para palavra inteira e caiu
-- para 7, ainda com ruído, e ao custo de descartar marca curta legítima.
--
-- A observação do dono encerrou o assunto: a marca EXISTE na Amazon, é só pedir. O job `listings`
-- já chama `searchCatalogItems`; bastou acrescentar `summaries` ao `includedData` para vir o
-- `brand` na MESMA requisição, sem custo de rate limit. Com marca de verdade dos dois lados, o
-- cruzamento vira igualdade, não heurística — nenhuma variação, nenhum falso positivo.
--
-- Fica a lição: quando o casamento aproximado começa a precisar de regra sobre regra (palavra
-- inteira, mínimo de 5 letras, lista de exceções), o problema quase sempre é falta de chave, não
-- falta de esperteza.
-- ============================================================

alter table sku_map add column if not exists brand text;
comment on column sku_map.brand is
  'Marca segundo a Amazon (Catalog Items > summaries.brand). Preenchida pelo job `listings`. Nunca deduzir do titulo.';

create index if not exists sku_map_brand_idx on sku_map(tenant_id, lower(brand)) where brand is not null;

-- ---------- Marcas que o dono JÁ COMPRA — agora por igualdade ----------
-- Sem `unaccent`, sem fronteira de palavra, sem mínimo de caracteres: compara marca com marca.
-- `src_brands.names_seen` entra para pegar as grafias já fundidas pela normalização (a Sigvaris
-- aparece como `Sigvaris`, `SIGVARIS BASIC`, `SIGVARIS 782`… e todas apontam para a mesma).

create or replace view v_src_marcas_que_ja_vendo as
with minhas as (
  select distinct tenant_id, lower(trim(brand)) as marca_norm
    from sku_map
   where brand is not null and trim(brand) <> ''
), candidata as (
  select c.tenant_id,
         coalesce(b.name_display, c.brand_raw)       as marca,
         lower(trim(coalesce(b.name_display, c.brand_raw))) as marca_norm,
         b.names_seen,
         count(*)                                    as produtos_novos,
         round(avg(c.price), 2)                      as preco_medio
    from src_candidates c
    left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
   where c.status <> 'descartado' and c.brand_raw is not null
     and not exists (
       select 1 from src_suppliers s
        where s.tenant_id = c.tenant_id
          and lower(s.brand_name) = lower(coalesce(b.name_display, c.brand_raw)))
   group by 1, 2, 3, 4
)
select c.tenant_id, c.marca, c.produtos_novos, c.preco_medio,
       count(distinct k.seller_sku)                                  as skus_que_ja_vendo,
       (array_agg(distinct k.seller_sku))[1:5]                       as exemplos
  from candidata c
  join minhas m
    on m.tenant_id = c.tenant_id
   and (m.marca_norm = c.marca_norm
        -- grafias absorvidas pela normalização de marca contam como a mesma
        or exists (select 1 from unnest(coalesce(c.names_seen, '{}')) as n
                    where lower(trim(n)) = m.marca_norm))
  join sku_map k
    on k.tenant_id = c.tenant_id and lower(trim(k.brand)) = m.marca_norm
 group by c.tenant_id, c.marca, c.produtos_novos, c.preco_medio
 order by c.produtos_novos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;
