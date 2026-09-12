-- ============================================================
-- 0016_bonificacao_vinculada.sql — Nota só de bonificação se junta à compra mais próxima
--
-- Com a 0015, uma NF que só tem bonificação virava um lote a custo zero. Se esse for o lote mais recente e o
-- estoque couber nele, o custo unitário vai a zero (ex.: colar cervical: 12 bonificadas em 26/05, compra de 20 em 25/05,
-- estoque 1 → custo 0). A bonificação é contrapartida da compra, então deve entrar no mesmo lote.
--
-- Regra: lote a custo zero (só bonificação) é anexado ao lote pago do MESMO produto e MESMO fornecedor mais próximo
-- no tempo, até 30 dias de distância. Custo do lote combinado = total pago ÷ (compradas + bonificadas).
-- Sem lote pago próximo (ex.: 45 aparelhos PaMed só bonificados), continua lote grátis — é o que os dados dizem.
-- Mesmas colunas de v_purchase_items.
-- ============================================================

create or replace view v_purchase_items as
with base as (
  select
    default_tenant_id()                                                    as tenant_id,
    nfe_product_key(ean, produto_id, codigo_produto)                       as product_id,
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
  group by chave_nfe, nfe_product_key(ean, produto_id, codigo_produto)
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
  -- data do lote = data da compra paga (se houver), senão a da bonificação
  coalesce(max(purchased_at) filter (where unit_cost > 0), max(purchased_at)) as purchased_at,
  max(supplier)                                                         as supplier,
  coalesce(max(invoice_number) filter (where unit_cost > 0), max(invoice_number)) as invoice_number,
  invoice_key,
  min(itens_nfe_id)                                                     as itens_nfe_id
from merged
group by tenant_id, product_id, invoice_key;

select refresh_dashboard();
