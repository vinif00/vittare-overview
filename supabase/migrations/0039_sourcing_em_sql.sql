-- ============================================================
-- 0039_sourcing_em_sql.sql — o que era script vira coluna e view
--
-- Três scripts de `docs/sourcing/` faziam em JS o que o banco faz melhor. Passam para cá pelo mesmo
-- motivo que a margem vive em SQL (CLAUDE.md): uma fonte da verdade, e o site/bot só faz SELECT.
--
--   filtrar-importados.mjs   classificava o EAN e GRAVAVA `status='descartado'`
--   normalizar-marcas.mjs    detectava variantes de marca lendo tudo e comparando em memória
--   fornecedores.mjs         `fila`, `ja-vende` e `listar` são consultas
--
-- O ganho maior é no primeiro: a origem do EAN é FUNÇÃO PURA do EAN, e gravar `descartado` a
-- transformava em estado. Estado que fica errado sozinho — quando o Keepa preenche um EAN que
-- faltava, o produto continua descartado com um motivo que nunca foi verdade. Hoje são 3.780 dos
-- 8.720 candidatos SEM EAN, e o script os marcava com "EAN não brasileiro — produto importado",
-- afirmação que não se sustenta: não se sabe a origem deles, só que o código não veio.
-- Como coluna gerada, a classificação se corrige sozinha no próximo import.
-- ============================================================

-- ---------- Tirar acento sem depender de extensão ----------
-- `unaccent()` vem de uma extensão que pode não estar instalada e, pior, é STABLE e não IMMUTABLE,
-- então não serve em coluna gerada nem em índice. `translate` resolve o alfabeto português inteiro
-- e é imutável por natureza.

create or replace function unaccent_imutavel(t text)
returns text language sql immutable strict parallel safe as $$
  select translate(t,
    'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
    'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')
$$;

-- ---------- Origem pelo prefixo GS1, calculada, nunca gravada ----------
-- O prefixo diz quem REGISTROU o código (o fabricante). O vendedor da buy box diz quem está
-- ganhando hoje, e isso muda toda semana — por isso o corte é pelo EAN. Aferição de 14/09: dos 260
-- produtos vendidos por "Amazon Global", 227 tinham EAN dos EUA e nenhum do Brasil.

alter table src_candidates
  add column if not exists origem_ean text
  generated always as (
    case
      when ean is null or length(regexp_replace(ean, '\D', '', 'g')) < 8 then 'sem_ean'
      when substring(regexp_replace(ean, '\D', '', 'g') from 1 for 3)::int between 789 and 790 then 'brasil'
      when substring(regexp_replace(ean, '\D', '', 'g') from 1 for 1) = '0'
        or substring(regexp_replace(ean, '\D', '', 'g') from 1 for 2)::int <= 13 then 'eua_canada'
      when substring(regexp_replace(ean, '\D', '', 'g') from 1 for 3)::int between 690 and 699 then 'china'
      when substring(regexp_replace(ean, '\D', '', 'g') from 1 for 3)::int between 400 and 440 then 'alemanha'
      when substring(regexp_replace(ean, '\D', '', 'g') from 1 for 3)::int between 978 and 979 then 'livro_isbn'
      else 'outro_pais'
    end
  ) stored;

comment on column src_candidates.origem_ean is
  'Pais que registrou o GTIN, pelo prefixo GS1. CALCULADA — nunca gravar. `sem_ean` e desconhecido, NAO e importado.';

create index if not exists src_candidates_origem_idx on src_candidates(tenant_id, origem_ean);

-- ---------- Variantes de marca: a detecção vira consulta ----------
-- Dois padrões, os mesmos que o script achava: ordem trocada ("Tapetes Oasis" / "Oasis Tapetes") e
-- marca + modelo ("Venosan" / "VENOSAN 6000"). Só SUGERE — a fusão continua sendo decisão humana,
-- porque o detector erra: "Love for Home" e "Love Saúde" dividem uma palavra e não têm relação.
-- Pares que já compartilham `brand_id` saem: é o que diz que a fusão já foi feita.

create or replace view v_src_marcas_variantes as
with marcas as (
  select tenant_id, brand_raw, brand_id, count(*) as produtos,
         string_to_array(
           regexp_replace(upper(unaccent_imutavel(brand_raw)), '[^A-Z0-9 ]', ' ', 'g'), ' ') as palavras
    from src_candidates
   where brand_raw is not null and status <> 'descartado'
   group by tenant_id, brand_raw, brand_id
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
   and coalesce(a.brand_id,'') <> coalesce(b.brand_id,'')      -- já fundidas não voltam
   and (
        -- mesmas palavras, ordem diferente
        (array_remove(a.palavras,'') <@ array_remove(b.palavras,'')
         and array_remove(b.palavras,'') <@ array_remove(a.palavras,''))
        -- mesma primeira palavra, com 4+ letras, e comprimentos diferentes
        or (a.palavras[1] = b.palavras[1] and length(a.palavras[1]) >= 4
            and cardinality(a.palavras) <> cardinality(b.palavras))
       )
 order by a.produtos + b.produtos desc;

grant select on v_src_marcas_variantes to authenticated, service_role;

-- ---------- Marcas que o dono JÁ COMPRA ----------
-- O contato mais barato que existe, e fica escondido entre milhares de marcas desconhecidas se
-- ninguém cruzar. É o item 11 do §10 do plano. O casamento é por prefixo da primeira palavra e
-- ERRA ("Roma" bate com "Romance" no título de uma toalha) — por isso a view devolve os SKUs
-- junto: quem lê decide.

create or replace view v_src_marcas_que_ja_vendo as
with marca as (
  select c.tenant_id, coalesce(b.name_display, c.brand_raw) as marca,
         count(*) as produtos_novos, round(avg(c.price), 2) as preco_medio
    from src_candidates c
    left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
   where c.status <> 'descartado' and c.brand_raw is not null
     and not exists (select 1 from src_suppliers s
                      where s.tenant_id = c.tenant_id and lower(s.brand_name) = lower(coalesce(b.name_display, c.brand_raw)))
   group by 1, 2
)
select m.tenant_id, m.marca, m.produtos_novos, m.preco_medio,
       count(k.seller_sku)                        as skus_que_ja_vendo,
       (array_agg(k.seller_sku order by k.seller_sku))[1:5] as exemplos
  from marca m
  join sku_map k
    on k.tenant_id = m.tenant_id
   and upper(unaccent_imutavel(k.seller_sku || ' ' || coalesce(k.title,'')))
       like '%' || upper(unaccent_imutavel(split_part(m.marca, ' ', 1))) || '%'
 where length(split_part(m.marca, ' ', 1)) >= 4
 group by m.tenant_id, m.marca, m.produtos_novos, m.preco_medio
 order by m.produtos_novos desc;

grant select on v_src_marcas_que_ja_vendo to authenticated, service_role;
