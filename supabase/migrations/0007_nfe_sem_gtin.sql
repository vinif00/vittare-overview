-- ============================================================
-- 0007_nfe_sem_gtin.sql — Itens de NF-e sem EAN ("SEM GTIN")
--
-- Em itens_nfe, produtos sem código de barras chegam com ean = 'SEM GTIN' (texto). As views-ponte da
-- 0001 tratavam qualquer texto não vazio como EAN, então 6 produtos distintos (Shiafoot, Almofada
-- Shiatsu, Colacril, ...) viravam um único product_id 'SEM GTIN' e não apareciam para vincular.
--
-- Regra: só é EAN o que tem 8 a 14 dígitos; senão a chave do produto é produto_id (FORN:cnpj:codigo)
-- e, por último, codigo_produto. Mesmas colunas das views originais.
-- ============================================================

create or replace function public.nfe_product_key(ean text, produto_id text, codigo_produto text)
returns text
language sql immutable
as $$
  select coalesce(
    case when regexp_replace(coalesce(ean, ''), '\D', '', 'g') ~ '^[0-9]{8,14}$'
         then regexp_replace(ean, '\D', '', 'g') end,
    nullif(btrim(produto_id), ''),
    nullif(btrim(codigo_produto), '')
  )
$$;

create or replace view v_purchase_items as
  select
    default_tenant_id()                                                    as tenant_id,
    nfe_product_key(ean, produto_id, codigo_produto)                       as product_id,
    quantidade::numeric                                                    as quantity,
    coalesce(preco_unitario_final,
             case when quantidade > 0 then custo_total_final / quantidade end,
             valor_unitario_informado)::numeric                            as unit_cost,
    data_emissao                                                           as purchased_at,
    fornecedor                                                             as supplier,
    numero_nota                                                            as invoice_number,
    chave_nfe                                                              as invoice_key,
    id                                                                     as itens_nfe_id
  from itens_nfe
  where coalesce(nota_cancelada, false) = false
    and coalesce(considerar_estoque, true) = true
    and coalesce(tipo_movimento, 'compra') = 'compra'
    and coalesce(status_nfe::text, '100') = '100'
    and coalesce(quantidade, 0) > 0;

create or replace view v_products as
  select distinct on (product_id)
    tenant_id, product_id,
    case when product_id ~ '^[0-9]{8,14}$' then product_id else null end       as ean,
    name, true as active
  from (
    select default_tenant_id() as tenant_id,
           nfe_product_key(ean, produto_id, codigo_produto) as product_id,
           nome_item as name, data_emissao
    from itens_nfe
    where coalesce(nota_cancelada, false) = false
  ) t
  where product_id is not null
  order by product_id, data_emissao desc;

-- Recalcula custo e margem materializados (0005/0006)
select refresh_dashboard();
