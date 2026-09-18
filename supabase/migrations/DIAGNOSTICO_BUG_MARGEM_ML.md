# Contexto do Bug de Margem e Frete Provisório no Mercado Livre

Este documento reúne todo o contexto técnico, fórmulas, dados reais do banco PostgreSQL/Supabase e o motivo da divergência entre a **Margem Real** e a **Margem Unitária exibida no anúncio** no painel do Mercado Livre.

---

## 1. Visão Geral da Arquitetura de Margem no ML

No sistema, as regras de negócio de margem do Mercado Livre residem em views SQL no Supabase:
- `ml_orders` & `ml_order_items`: Pedidos brutos vindos da Orders API do Mercado Livre.
- `ml_billing_charges`: Extrato financeiro real (faturas) puxado da Billing API do ML.
- `v_ml_order_item_margin`: View que junta receita, impostos, custos das notas fiscais e taxas.
- `mv_ml_order_item_margin`: Materialized View que atua como cache de performance.
- `v_ml_product_summary_30d`: View agregadora dos últimos 30 dias por anúncio.

### Fórmula Oficial de Margem do Mercado Livre:
$$\text{Margem Líquida} = \text{Receita Líquida} + \text{Taxas ML (negativas)} - \text{Custo NF-e} - \text{Imposto}$$

Onde:
- **`net_revenue`**: Preço do produto + Frete pago pelo comprador (se houver) + Acréscimo de parcelamento (se houver).
- **`taxes`**: `preço_do_produto × tax_pct` (9,50%). O frete do comprador **não** entra na base de cálculo do imposto (é dinheiro de passagem).
- **`acquisition_cost`**: Custo médio ponderado do lote de estoque daquele produto (NF-e de compra).
- **`ml_fees`**: Cobranças do Mercado Livre (comissão de venda + processamento Mercado Pago + frete do Mercado Envios).

---

## 2. O Caso de Teste: Cadeira de Rodas D400 T44 (`MLB6574788182` / `D400-T44-VIT`)

### Dados Cadastrais e NF-e:
- **Preço de venda anunciado (`price`)**: `R$ 885,00`
- **Custo unitário de aquisição no estoque (`unit_cost`)**: `R$ 559,01`
- **Alíquota de imposto configurada (`tax_pct`)**: `9,50%` (`0.095`)
- **Imposto calculado**: $885,00 \times 9,5\% = \mathbf{R\$ 84,075}$

### Pedido Real Recente (`2000018500279984` em 16/09/2026):
O que aparece no app do vendedor e na API do Mercado Livre:
1. **Preço do produto**: `R$ 885,00`
2. **Frete cobrado do comprador (região distante)**: `+ R$ 66,99` (`shipping_cost_buyer`)
3. **Receita Bruta Total (`net_revenue`)**: $885,00 + 66,99 = \mathbf{R\$ 951,99}$
4. **Tarifa do Mercado Livre**:
   - Comissão de Venda ML (`CVVML`): `R$ 105,47`
   - Processamento MP (`CVVPRC`): `R$ 0,73`
   - Total tarifas ML: **`R$ 106,20`**
5. **Frete do Mercado Envios (Etiqueta transportadora)**:
   - Custo total da etiqueta: `R$ 174,94`
   - Parte paga pelo comprador: `R$ 66,99`
   - **Parte paga pelo vendedor (`shipping_cost_seller`)**: $174,94 - 66,99 = \mathbf{R\$ 107,95}$

---

## 3. O Bug: Faturamento Assíncrono do ML (Janela de 24h a 48h)

### Como as taxas caem no extrato do Mercado Livre:
1. No momento da venda: a **comissão do ML (`CVVML` de R$ 106,20)** cai no extrato quase imediatamente.
2. O **frete do Mercado Envios (`CXDE` de R$ 174,94)** só é faturado pela transportadora **1 a 2 dias depois**.

### Onde a view antiga (`0020` / `0022`) falhava:
A view usava um `COALESCE`:
```sql
coalesce(
  ch.real_fees,
  -(c.sale_fee * c.quantity) - (c.shipping_cost_seller + c.shipping_cost_buyer)
) as ml_fees
```
- Como a comissão de `R$ 106,20` já tinha caído na fatura `ml_billing_charges`, `ch.real_fees` existia (`-106.20`).
- O `COALESCE` escolhia `-106.20` e **descartava** o frete estimado do pedido (`shipping_cost_seller = 107.95`), porque achava que o faturamento já estava completo.
- **Resultado do bug**:
  - `net_revenue`: `R$ 951,99`
  - `ml_fees`: `- R$ 106,20` (sem frete!)
  - `acquisition_cost`: `- R$ 559,01`
  - `taxes`: `- R$ 84,08`
  - **Margem provisória inflada**: **`R$ 202,71 (22,9%)`** (faltando os R$ 174,94 do frete).

### A Margem Real Consolidada (com o Frete):
Quando consideramos o frete que o vendedor realmente paga (ou quando a transportadora fatura os R$ 174,94):
$$\text{Taxas Totais} = -106,20 \text{ (comissão)} - 174,94 \text{ (frete cheio)} = \mathbf{- R\$ 281,14}$$
$$\text{Margem Líquida} = 951,99 - 281,14 - 559,01 - 84,075 = \mathbf{R\$ 27,77}$$
Em percentual sobre o preço do produto:
$$\frac{R\$ 27,77}{R\$ 885,00} = \mathbf{3,14\%}$$

---

## 4. A Migration Corretiva (`0056_ml_frete_provisorio.sql`)

Para evitar essa margem inflada provisória, a migration `0056` alterou a view `v_ml_order_item_margin`:
```sql
case
  when ch.order_id is not null then
    (ch.real_fees - case when ch.shipping_charges is null
                         then (c.shipping_cost_seller + c.shipping_cost_buyer) else 0 end) * coalesce(c.weight, 1)
  else
    -(c.sale_fee * c.quantity)
      - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1)
end as ml_fees
```
*Efeito no banco*:
No banco de dados, a consulta agora retorna:
- `order_id`: `2000018500279984`
- `net_revenue`: `951.99`
- `ml_fees`: `-281.14`
- `gross_margin`: `27.765` (ou seja, **R$ 27,77**).

---

## 5. O Sintoma Atual na Interface Web (`apps/web/app/(ml)/ml/anuncios/page.tsx`)

Na interface do usuário, na tela `/ml/anuncios`, a coluna **"Preço Atual"** para a D400 exibiu:
```
Preço Atual: R$ 885,00
R$ 64,92 · 7,3%
eq. R$ 792,92
```

### De onde saíram exatamente esses números (R$ 64,92 e R$ 792,92)?
Eles vieram da fórmula antiga da página:
```ts
const histCommission = (r.revenue30 - r.gross_margin30 - cost * units) / r.revenue30 - taxPct;
const commissionPct = Math.max(0.08, Math.min(0.20, histCommission)); // TRAVA DE 20%!

const unitMargin = price * (1 - commissionPct - taxPct) - cost;
const breakeven = cost / (1 - commissionPct - taxPct);
```
Quando a fórmula aplica a trava máxima de **20%** de comissão (`commissionPct = 0.20`):
$$1 - 0,20 - 0,095 = 0,705$$
$$\text{unitMargin} = 885,00 \times 0,705 - 559,01 = \mathbf{R\$ 64,92}$$
$$\text{unitMarginPct} = \frac{64,92}{885,00} = \mathbf{7,33\%}$$
$$\text{breakeven} = \frac{559,01}{0,705} = \mathbf{R\$ 792,92}$$

### O que deveria ser exibido:
Como o item teve 1 venda recente com margem bruta realizada de `R$ 27,77`, a coluna deveria projetar:
- **Preço**: `R$ 885,00`
- **Margem Unitária Real**: `R$ 27,77 · 3,1%`
- **Taxa efetiva por unidade**: $885 \times (1 - 0,095) - 559,01 - 27,77 = \mathbf{R\$ 214,14}$ (comissão + frete do vendedor)
- **Breakeven Real**: $\frac{559,01 + 214,14}{1 - 0,095} = \mathbf{R\$ 854,32}$
