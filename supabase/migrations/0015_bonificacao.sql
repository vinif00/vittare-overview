-- ============================================================
-- 0015_bonificacao.sql — Bonificações entram no custo
--
-- v_purchase_items (0001/0007) só aceitava tipo_movimento = 'compra'. Linhas de bonificação (tipo_movimento =
-- 'bonificacao', preco_unitario_final = 0) eram descartadas → o custo unitário ignorava as unidades grátis.
-- Ex.: NF 184421 Hidrolight: 150 joelheiras a 46,99 + 15 bonificadas → custo real 7.048,50 ÷ 165 = 42,72 (não 46,99).
--
-- Regra: um lote = (nota, produto). Quantidade = soma das linhas (compra + bonificação);
-- custo unitário = custo total das linhas ÷ quantidade total. Nota só com bonificação vira lote a custo zero.
-- Mesmas colunas da view original; itens_nfe_id = menor id do grupo (desempate na ordenação dos lotes).
-- ============================================================

create or replace view v_purchase_items as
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
  group by chave_nfe, nfe_product_key(ean, produto_id, codigo_produto);

select refresh_dashboard();
