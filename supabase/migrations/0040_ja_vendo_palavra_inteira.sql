-- ============================================================
-- 0040_ja_vendo_palavra_inteira.sql — conserta `v_src_marcas_que_ja_vendo` (0039)
--
-- A view apontava 32 marcas como "o dono já compra desta". Conferindo uma a uma contra o `sku_map`,
-- só 2 eram verdade. O resto vinha de dois defeitos somados no casamento:
--
--   1. SUBSTRING em vez de palavra inteira. Os casos reais, e são engraçados de tão claros:
--        "Minha Estrelinha"  → MINHA  casou com ca-MINHA-da   ("Bengala Dobrável para Caminhada")
--        "MINI DINI..."      → MINI   casou com alu-MINI-o
--        "Mobil Saúde"       → MOBIL  casou com i-MOBIL-izadora
--   2. Só a PRIMEIRA PALAVRA da marca. "Fita UP" virava "FITA" e casava com qualquer fita —
--      inclusive as da Kelogel, que é outra marca.
--
-- Com marca inteira + fronteira de palavra, caiu de 32 para 7. Sobravam ainda `nova`, `Alta` e
-- `BELL`: marcas de 4 letras que também são palavras comuns do português ("Alta Peformace" no
-- título de um estetoscópio). Daí o mínimo de 5 caracteres.
--
-- O corte em 5 descarta marca curta de verdade (uma "BUBA" não apareceria aqui). É troca
-- consciente: esta view existe para SUGERIR o contato mais barato que existe, e sugestão que erra
-- 30 vezes em 32 não é usada. Marca curta se acha pelo `fornecedores.mjs fila`, como as outras.
-- ============================================================

create or replace view v_src_marcas_que_ja_vendo as
with marca as (
  select c.tenant_id,
         coalesce(b.name_display, c.brand_raw) as marca,
         count(*)                              as produtos_novos,
         round(avg(c.price), 2)                as preco_medio
    from src_candidates c
    left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
   where c.status <> 'descartado' and c.brand_raw is not null
     and not exists (
       select 1 from src_suppliers s
        where s.tenant_id = c.tenant_id
          and lower(s.brand_name) = lower(coalesce(b.name_display, c.brand_raw)))
   group by 1, 2
), alvo as (
  select m.*,
         -- a marca inteira vira padrão: espaço e pontuação viram "qualquer separador", e as bordas
         -- exigem começo/fim de palavra. É isto que impede ca-MINHA-da de casar com "Minha".
         '(^|[^A-Za-z0-9])'
         || regexp_replace(trim(regexp_replace(upper(unaccent_imutavel(m.marca)), '[^A-Z0-9 ]', ' ', 'g')),
                           '\s+', '[^A-Za-z0-9]+', 'g')
         || '([^A-Za-z0-9]|$)' as padrao
    from marca m
   -- 5 caracteres alfanuméricos: abaixo disso a marca colide com palavra comum
   where length(regexp_replace(upper(unaccent_imutavel(m.marca)), '[^A-Z0-9]', '', 'g')) >= 5
)
select a.tenant_id, a.marca, a.produtos_novos, a.preco_medio,
       count(k.seller_sku)                                  as skus_que_ja_vendo,
       (array_agg(k.seller_sku order by k.seller_sku))[1:5] as exemplos
  from alvo a
  join sku_map k
    on k.tenant_id = a.tenant_id
   and upper(unaccent_imutavel(k.seller_sku || ' ' || coalesce(k.title, ''))) ~ a.padrao
 group by a.tenant_id, a.marca, a.produtos_novos, a.preco_medio
 order by a.produtos_novos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;
