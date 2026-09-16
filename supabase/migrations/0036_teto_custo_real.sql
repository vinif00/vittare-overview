-- ============================================================
-- 0036_teto_custo_real.sql — o teto de custo passa a usar a conta que o dono realmente faz
--
-- A 0032 montou `v_src_candidates.teto_custo_*` com o que o Keepa devolvia: comissão da categoria,
-- `fba_fee` cru e `settings.tax_pct`. Estava errado em três pontos, corrigidos aqui (15/09):
--
--   1. COMISSÃO — a view usava `referral_fee_pct` do Keepa (12% nos itens Camesa). A conta do dono
--      é 13,5%, que é o que a conta dele de fato paga. O número do Keepa vira coluna informativa
--      (`referral_fee_pct_keepa`), porque divergência grande ali é sinal de categoria mal
--      classificada — vale ver, não vale mandar no cálculo.
--   2. LOGÍSTICA — o `fba_fee` do Keepa só vale para item barato. Acima de R$ 79 a conta é um
--      valor fixo de R$ 6 (Programa de Frete Grátis). Usar o fee cru inflava o custo em ~R$ 10 por
--      unidade nos itens caros, que são a maioria do lote.
--   3. ADS — não existia na fórmula. 4% do preço é custo real de toda venda e estava sendo
--      esquecido.
--
-- Efeito medido nos 6 produtos da Camesa: o teto SOBE entre R$ 2,52 e R$ 5,04 por unidade. A
-- economia do frete fixo supera a comissão maior mais os 4% de ads. Ou seja, a versão anterior era
-- conservadora demais e teria feito recusar fornecedor viável.
--
-- Os quatro números moram em `settings`, não no corpo da view: mudam por decisão comercial
-- (renegociação de comissão, mudança do programa de frete, meta de ads), e é o mesmo padrão que
-- `tax_pct` já seguia. Quem mudar ali muda o cálculo inteiro sem nova migration.
-- ============================================================

alter table settings
  add column if not exists src_referral_pct        numeric(6,4) not null default 0.1350,
  add column if not exists src_ads_pct             numeric(6,4) not null default 0.0400,
  add column if not exists src_frete_flat          numeric(12,2) not null default 6.00,
  add column if not exists src_frete_flat_min      numeric(12,2) not null default 79.00;

comment on column settings.src_referral_pct   is 'Comissao da Amazon usada no teto de custo do sourcing. 0.135 = 13,5%.';
comment on column settings.src_ads_pct        is 'Ads como fracao do preco, embutido no teto de custo. 0.04 = 4%.';
comment on column settings.src_frete_flat     is 'Logistica fixa (R$) para item acima de src_frete_flat_min.';
comment on column settings.src_frete_flat_min is 'Preco a partir do qual vale a logistica fixa; abaixo disso usa o fba_fee do Keepa.';

-- `create or replace view` NÃO serve aqui: o Postgres só deixa ACRESCENTAR coluna no fim, nunca
-- reordenar ou renomear. Esta versão insere `logistica` e as três parcelas em reais no meio da
-- lista e renomeia `referral_fee_pct` → `referral_fee_pct_keepa`, então o replace falha com
-- `42P16: cannot change name of view column`. Drop e recria.
--
-- É seguro: nenhum objeto depende desta view — `v_src_marcas_sem_fornecedor` e `v_src_fornecedores`
-- (0034/0035) leem a TABELA `src_candidates`, não ela. Sem `cascade`, de propósito: se um dia algo
-- passar a depender, o drop falha e avisa, em vez de derrubar junto.
drop view if exists v_src_candidates;

create view v_src_candidates as
with base as (
  select
    c.*,
    coalesce(b.name_display, c.brand_raw) as marca_resolvida,
    coalesce(s.tax_pct, 0)                as tax_pct,
    coalesce(s.src_referral_pct, 0.1350)  as referral_pct,
    coalesce(s.src_ads_pct, 0.0400)       as ads_pct,
    -- a regra do frete: fixo acima do corte, fee do Keepa abaixo dele
    case
      when c.price >= coalesce(s.src_frete_flat_min, 79.00) then coalesce(s.src_frete_flat, 6.00)
      else coalesce(c.fba_fee, 0)
    end                                   as logistica
  from src_candidates c
  left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
  left join settings   s on s.tenant_id = c.tenant_id
  where c.status <> 'descartado'
)
select
  tenant_id, source, marketplace, external_id, title,
  marca_resolvida as marca,
  brand_id, category_name, price, ean,
  rating, reviews_count, reviews_delta_30, reviews_delta_90,
  monthly_sold, rank_drops_30, offer_count, amazon_sells,
  weight_g,

  -- o que sai do preço antes de sobrar alguma coisa
  logistica,
  round(price * referral_pct, 2)                          as comissao_brl,
  round(price * tax_pct, 2)                               as imposto_brl,
  round(price * ads_pct, 2)                               as ads_brl,

  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct, 2)     as sobra_unidade,

  -- quanto dá para pagar ao fornecedor e ainda fechar a margem alvo
  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct
              - price * 0.20, 2)                          as teto_custo_20,
  round(price - price * referral_pct - logistica
              - price * tax_pct - price * ads_pct
              - price * 0.30, 2)                          as teto_custo_30,

  -- informativas: o que o Keepa achou da categoria. Divergência grande contra `referral_pct`
  -- costuma ser categoria mal classificada no Keepa, não comissão diferente de verdade.
  referral_fee_pct                                        as referral_fee_pct_keepa,
  fba_fee                                                 as fba_fee_keepa,

  case when monthly_sold is not null then 'amazon'
       when reviews_delta_30 is not null then 'proxy_avaliacoes'
       else 'sem_sinal' end                               as origem_demanda,
  status, discarded_reason, first_seen_at, synced_at
from base;

grant select on v_src_candidates to authenticated, service_role;
