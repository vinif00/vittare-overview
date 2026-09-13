-- ============================================================
-- 0030_product_aliases.sql — Une dois cadastros que são o mesmo produto
--
-- O problema (achado em 13/09/2026 revisando o FIFO):
--   Produto não tem tabela própria — ele É a chave derivada da nota, via `nfe_product_key()`
--   (0007): EAN quando há 8–14 dígitos, senão `produto_id` (FORN:cnpj:codigo), senão
--   `codigo_produto`. Quando o MESMO produto chega com GTIN em umas notas e sem GTIN em outras,
--   ele vira DOIS product_id — e nada no modelo sabe que são a mesma coisa.
--
--   Caso real: ALMOFADA SHIATSU BASIC.
--     7898944749627             1 lote,  105 un (jul/2026)  ← tem o SKU ALMOFSHIATSU
--     FORN:14243761000189:550B  3 lotes, 285 un (out/25→jan/26)  ← sem SKU nenhum
--   Como a fila FIFO só enxerga os lotes do product_id vinculado ao anúncio, 204 das 309 vendas
--   ficaram SEM LASTRO e entraram na margem com custo zero. E as 285 unidades órfãs (R$ 25.365)
--   apareciam como "comprado e nunca vinculado a anúncio" na lista de capital parado — não era
--   capital parado, era contagem dupla.
--
-- A solução: uma tabela de equivalência. `product_aliases` diz "este product_id é na verdade
-- aquele", e a resolução acontece na origem — em `v_purchase_items` e `v_products`, que são a
-- base de TUDO (v_purchase_lots → v_product_stock → v_product_unit_cost → v_sale_cost/FIFO →
-- margens → P&L). Um ponto só; o resto herda sem precisar ser tocado.
--
-- Por que não as alternativas:
--   - corrigir o EAN em `itens_nfe`: as convenções proíbem escrever na tabela do usuário, e a nota
--     fiscal é documento — o cadastro errado é do fornecedor, não nosso;
--   - deixar o vínculo SKU → vários produtos: resolveria este caso mas não o de um produto órfão
--     sem SKU, e complicaria toda tela de vínculo. Alias é mais simples e mais geral.
-- ============================================================

-- ---------- A tabela ----------

create table if not exists product_aliases (
  tenant_id            uuid not null references tenants(id),
  alias_product_id     text not null,          -- o cadastro duplicado, que deixa de existir
  canonical_product_id text not null,          -- o que fica (por convenção, o que tem EAN)
  motivo               text,
  created_at           timestamptz not null default now(),
  primary key (tenant_id, alias_product_id),
  constraint alias_nao_aponta_pra_si check (alias_product_id <> canonical_product_id)
);
create index if not exists product_aliases_canon_idx on product_aliases(tenant_id, canonical_product_id);

alter table product_aliases enable row level security;
drop policy if exists product_aliases_tenant on product_aliases;
create policy product_aliases_tenant on product_aliases
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
grant select, insert, update, delete on product_aliases to authenticated, service_role;

-- ---------- A resolução ----------
-- STABLE (lê tabela), não IMMUTABLE — por isso não serve para índice funcional, só para views.
-- Resolve UM nível: quem cadastra por `add_product_alias()` já resolve o canônico antes de gravar,
-- então correntes (A→B→C) não se formam.
--
-- ⚠️ Os nomes são QUALIFICADOS com `public.` de propósito. Sem isso, a função funciona quando
-- chamada direto, mas quebra com `ERROR: 42P01: relation "product_aliases" does not exist` ao ser
-- inlined dentro das funções de refresh da 0026 — que são SECURITY DEFINER com
-- `set search_path = public` e resolvem os nomes do corpo inlined em outro contexto.
-- Aconteceu em 13/09: as views passaram a depender da tabela e TODO refresh parou, o que trava o
-- dashboard inteiro. Regra para as próximas: função consumida por view materializada qualifica
-- sempre o schema.

create or replace function public.resolve_product_id(pid text)
returns text
language sql stable
as $$
  select coalesce(
    (select a.canonical_product_id from public.product_aliases a
      where a.alias_product_id = pid and a.tenant_id = public.default_tenant_id()),
    pid
  )
$$;

-- ---------- As duas views de origem, agora resolvendo o alias ----------
-- Idênticas às da 0016 / 0007; a única mudança é envolver a chave em resolve_product_id().

create or replace view v_purchase_items as
with base as (
  select
    default_tenant_id()                                                    as tenant_id,
    resolve_product_id(nfe_product_key(ean, produto_id, codigo_produto))   as product_id,
    sum(quantidade)::numeric                                               as quantity,
    (sum(coalesce(preco_unitario_final,
                  case when quantidade > 0 then custo_total_final / quantidade end,
                  valor_unitario_informado) * quantidade)
       / nullif(sum(quantidade), 0))::numeric                              as unit_cost,
    max(data_emissao)                                                      as purchased_at,
    max(fornecedor)                                                        as supplier,
    max(numero_nota)                                                       as invoice_number,
    chave_nfe                                                              as invoice_key,
    min(id)                                                                as itens_nfe_id
  from itens_nfe
  where coalesce(nota_cancelada, false) = false
    and coalesce(considerar_estoque, true) = true
    and lower(coalesce(tipo_movimento, 'compra')) in ('compra', 'bonificacao', 'bonificação')
    and coalesce(status_nfe::text, '100') = '100'
    and coalesce(quantidade, 0) > 0
  group by chave_nfe, resolve_product_id(nfe_product_key(ean, produto_id, codigo_produto))
),
paid as (select * from base where coalesce(unit_cost, 0) > 0),
free as (select * from base where coalesce(unit_cost, 0) = 0),
attached as (
  -- cada lote grátis procura o lote pago mais próximo (mesmo produto e fornecedor, ±30 dias)
  select f.tenant_id, f.product_id, f.quantity, f.purchased_at, f.supplier, f.invoice_number, f.itens_nfe_id,
         coalesce(p.invoice_key, f.invoice_key) as invoice_key
  from free f
  left join lateral (
    select p.invoice_key
    from paid p
    where p.tenant_id = f.tenant_id and p.product_id = f.product_id
      and p.supplier is not distinct from f.supplier
      and abs(p.purchased_at - f.purchased_at) <= 30
    order by abs(p.purchased_at - f.purchased_at), p.purchased_at desc
    limit 1
  ) p on true
),
merged as (
  select tenant_id, product_id, quantity, unit_cost, purchased_at, supplier, invoice_number, invoice_key, itens_nfe_id from paid
  union all
  select tenant_id, product_id, quantity, 0::numeric, purchased_at, supplier, invoice_number, invoice_key, itens_nfe_id from attached
)
select
  tenant_id,
  product_id,
  sum(quantity)::numeric                                                as quantity,
  (sum(quantity * unit_cost) / nullif(sum(quantity), 0))::numeric        as unit_cost,
  coalesce(max(purchased_at) filter (where unit_cost > 0), max(purchased_at)) as purchased_at,
  max(supplier)                                                         as supplier,
  coalesce(max(invoice_number) filter (where unit_cost > 0), max(invoice_number)) as invoice_number,
  invoice_key,
  min(itens_nfe_id)                                                     as itens_nfe_id
from merged
group by tenant_id, product_id, invoice_key;

-- O produto alias some da lista: `distinct on` agrega os dois e fica o nome da nota mais recente.
create or replace view v_products as
  select distinct on (product_id)
    tenant_id, product_id,
    case when product_id ~ '^[0-9]{8,14}$' then product_id else null end   as ean,
    name, true as active
  from (
    select default_tenant_id() as tenant_id,
           resolve_product_id(nfe_product_key(ean, produto_id, codigo_produto)) as product_id,
           nome_item as name, data_emissao
    from itens_nfe
    where coalesce(nota_cancelada, false) = false
  ) t
  where product_id is not null
  order by product_id, data_emissao desc;

-- ---------- Cadastrar um alias ----------
-- Faz as duas coisas que precisam andar juntas: grava a equivalência e conserta os SKUs que
-- apontavam para o cadastro duplicado (senão o vínculo fica órfão, porque o alias some de
-- v_products). Resolve o canônico antes de gravar, para não formar corrente A→B→C.

create or replace function public.add_product_alias(
  p_alias text, p_canonical text, p_motivo text default null
) returns text
language plpgsql
as $$
declare
  t uuid := default_tenant_id();
  canon text;
  skus int;
begin
  canon := resolve_product_id(p_canonical);           -- se o canônico já for alias, usa o destino final
  if canon = p_alias then
    raise exception 'alias circular: % já é o canônico de %', p_alias, p_canonical;
  end if;
  if exists (select 1 from product_aliases where tenant_id = t and canonical_product_id = p_alias) then
    raise exception '% é canônico de outros aliases; inverta a direção', p_alias;
  end if;

  insert into product_aliases (tenant_id, alias_product_id, canonical_product_id, motivo)
  values (t, p_alias, canon, p_motivo)
  on conflict (tenant_id, alias_product_id)
    do update set canonical_product_id = excluded.canonical_product_id, motivo = excluded.motivo;

  update sku_map set product_id = canon, updated_at = now()
   where tenant_id = t and product_id = p_alias;
  get diagnostics skus = row_count;

  return format('%s -> %s (%s SKU(s) reapontado(s)). Rode select refresh_dashboard();', p_alias, canon, skus);
end $$;

revoke execute on function add_product_alias(text, text, text) from public, anon;
grant  execute on function add_product_alias(text, text, text) to authenticated, service_role;

-- ---------- Achar os próximos casos ----------
-- Heurística deliberadamente estreita, porque o estrago de unir dois produtos diferentes é pior
-- que o de deixar um duplicado: só aponta pares em que UM tem EAN e o outro NÃO, que é a assinatura
-- exata do bug (a mesma compra chegando com e sem GTIN). Mesmo assim é SUGESTÃO — confira o nome e
-- o fornecedor antes de chamar add_product_alias().
--
-- Validada contra os 137 produtos reais antes de escrever esta migration. Apontou exatamente os
-- dois pares verdadeiros (Almofada Shiatsu e Fita de Silicone Kelogel, ambos tratados no fim deste
-- arquivo) e o filtro do EAN barrou 11 grupos de falso positivo — todos variações legítimas que
-- compartilham os primeiros 20 caracteres do nome e têm EAN nas duas pontas:
--   CORRETOR POSTURAL BOOST M/G/GG/XGG, TIPOIA VELPEAU BASIC P/M/G/GG, MY BABY AZUL/BRANCA/ROSA,
--   CADEIRA DE RODAS D400 T44/T48, KINESIO BEGE/PRETO, TAPETE BABY ARCO IRIS/DINO, toalhas Romance…
-- É por isso que o filtro do EAN não é detalhe: sem ele, a view proporia fundir tamanhos e cores.

create or replace view v_product_alias_candidatos
with (security_invoker = true) as
with p as (
  select v.tenant_id, v.product_id, v.name,
         left(regexp_replace(
                upper(translate(v.name, 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'AAAAAEEEEIIIIOOOOOUUUUC')),
                '[^A-Z0-9]+', ' ', 'g'), 20) as chave
  from v_products v
),
compras as (
  select tenant_id, product_id, sum(quantity) as compradas, max(purchased_at) as ultima_compra
  from v_purchase_items group by 1, 2
)
select
  a.tenant_id,
  a.product_id            as alias_sugerido,      -- o sem EAN
  a.name                  as nome_alias,
  coalesce(ca.compradas, 0)   as un_no_alias,
  ca.ultima_compra        as ultima_compra_alias,
  b.product_id            as canonico_sugerido,   -- o com EAN
  b.name                  as nome_canonico,
  coalesce(cb.compradas, 0)   as un_no_canonico,
  (select count(*) from sku_map s
    where s.tenant_id = b.tenant_id and s.product_id = b.product_id) as skus_no_canonico
from p a
join p b
  on b.tenant_id = a.tenant_id
 and b.chave = a.chave
 and b.product_id <> a.product_id
left join compras ca on ca.tenant_id = a.tenant_id and ca.product_id = a.product_id
left join compras cb on cb.tenant_id = b.tenant_id and cb.product_id = b.product_id
where a.product_id !~ '^[0-9]{8,14}$'      -- alias = o que NÃO tem EAN
  and b.product_id ~  '^[0-9]{8,14}$'      -- canônico = o que tem EAN
order by coalesce(ca.compradas, 0) desc;

grant select on v_product_alias_candidatos to authenticated, service_role;

-- ---------- Os dois casos existentes ----------
-- Ambos confirmados um a um antes de entrar aqui: mesmo nome, mesmo fornecedor, e o cadastro órfão
-- sem SKU nenhum. Se discordar de algum, apague a chamada ANTES de aplicar a migration — depois,
-- para desfazer: delete from product_aliases where alias_product_id = '...'; select refresh_dashboard();

-- ALMOFADA SHIATSU BASIC: 285 unidades (R$ 25.365) presas no cadastro sem GTIN.
-- Era a causa de 204 das 309 vendas ficarem sem lastro na fila FIFO.
select add_product_alias(
  'FORN:14243761000189:550B',
  '7898944749627',
  'Mesma almofada Shiatsu Basic: parte das notas do fornecedor veio sem GTIN (13/09/2026)'
);

-- FITA DE SILICONE KELOGEL: "20X3" contra "20X3CM". 15 unidades órfãs contra 520 no cadastro com EAN.
select add_product_alias(
  'FORN:17809349000171:13201',
  '7891112221208',
  'Mesma fita Kelogel 20x3: uma nota veio sem GTIN e sem o "CM" no nome (13/09/2026)'
);

-- ============================================================
-- ⚠️ O REFRESH FICA DE FORA, e é obrigatório rodá-lo DEPOIS, numa execução separada:
--
--     select refresh_dashboard();
--
-- Por quê: o SQL Editor do Supabase roda o arquivo inteiro numa transação só. `refresh_dashboard()`
-- recalcula `mv_product_unit_cost`, que a partir desta migration depende de `product_aliases`
-- através de `resolve_product_id()` — e o refresh não enxerga a tabela criada na MESMA transação
-- ainda não commitada. Resultado: `ERROR: 42P01: relation "product_aliases" does not exist` durante
-- o inlining, e a transação inteira reverte: a migration parece ter rodado e NADA fica gravado.
-- (Aconteceu de verdade em 13/09 na primeira tentativa.)
--
-- As migrations anteriores podiam terminar com `select refresh_dashboard()` porque nenhuma delas
-- criava uma TABELA que as views passavam a consultar — só redefiniam views sobre tabelas que já
-- existiam. Esta é a primeira em que a ordem importa.
--
-- Depois do refresh, conferir:
--     select * from v_product_alias_candidatos;                        -- deve voltar vazio
--     select * from v_product_link_health where situacao <> 'ok';      -- sem Shiatsu e sem Kelogel
-- ============================================================
