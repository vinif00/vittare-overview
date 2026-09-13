-- ============================================================
-- 0031_ads_rateio.sql — Publicidade da Amazon: rateia a cobrança e corta o fallback explicitamente
--
-- O problema (achado em 13/09/2026 investigando "dias muito negativos"):
--   `v_ads_spend_daily` (0002) fazia `coalesce(a.spend, f.spend)` entre a Ads API (`ads_daily`) e as
--   Finances. O fallback das Finances NÃO é gasto diário: é a COBRANÇA do cartão, que a Amazon faz
--   quando a conta acumula ~R$ 2.500. Resultado medido:
--
--     ads_api    92 dias  R$ 18.315  (R$ 199/dia)  13/06/2026 → hoje
--     finances   26 dias  R$ 42.996  (R$ 1.654/dia!) 21/09/2025 → 08/06/2026
--
--   Ou seja: nove meses de publicidade espremidos em 26 dias, em blocos de ~R$ 2.500 (2.500,86 /
--   2.501,67 / 2.502,81 / 2.503,29 … o valor travado denuncia o limite de cobrança). Os outros ~250
--   dias do período ficaram com ads = 0.
--
--   Efeito no P&L: os 8 dias mais negativos do ano inteiro eram TODOS dia de cobrança. Em 24/04/2026
--   os itens vendidos somam margem POSITIVA de R$ 190 e o dia aparecia com −R$ 2.162. E, simetricamente,
--   todos os outros dias anteriores a 13/06 estavam otimistas demais.
--
--   O histórico diário desse período não é recuperável: a Ads API não devolve relatório além de ~95
--   dias, e é por isso que `ads_daily` começa em 13/06 (o primeiro backfill correu em 11/09/2026 e
--   `jobs/ads.ts` limita a janela a `min(BACKFILL_DAYS, 90)`).
--
-- Duas correções:
--
--   1. RATEIO. Cada cobrança passa a ser distribuída pelos dias desde a cobrança anterior, que é o
--      período que ela de fato cobre. Os R$ 2.524 de 24/04 cobrem 18/04→24/04 (7 dias) → ~R$ 360/dia.
--      O total do período continua exato: só a distribuição muda. É estimativa, e é assumidamente
--      melhor que concentrar tudo num dia — a coluna `source` marca esses dias como 'finances_rateado'
--      para o dado nunca se passar por medição.
--
--   2. CORTE EXPLÍCITO. O fallback passa a valer só ANTES do primeiro dia com dado da Ads API, em vez
--      de depender de "existe linha nesse dia?". Hoje a proteção é acidental: a Amazon continua
--      cobrando ~R$ 2.500 a cada ~10 dias (8 cobranças entre 17/06 e 02/09), e elas só não entram
--      porque por acaso há veiculação em todos esses dias. Se as campanhas forem pausadas e uma
--      cobrança cair num dia sem veiculação, hoje entrariam R$ 2.500 fantasma no P&L.
--
-- Conferência que dá confiança no dado novo: no período com as duas fontes, as cobranças somam
-- R$ 17.580 (17/06→02/09) contra R$ 18.315 da Ads API (13/06→12/09). Batem.
--
-- O Mercado Livre NÃO precisa disto: a cobrança de publicidade do ML é diária (entra um dia depois
-- do gasto), então o fallback do faturamento em `v_ml_daily_pnl` já é diário — medido: R$ 2,68/dia de
-- média, sem blocos. Lá o padrão `coalesce(-a.ads_cost, o.ads_spend, 0)` está adequado.
-- ============================================================

create or replace view v_ads_spend_daily
with (security_invoker = true) as
with
-- Primeiro dia em que a Ads API tem dado. A partir daqui a fonte é ela, ponto final.
inicio_api as (
  select tenant_id, min(date) as desde
  from ads_daily
  group by tenant_id
),
-- Gasto diário real, por dia, somando campanhas e ASINs.
from_ads as (
  select tenant_id, date, sum(spend) as spend
  from ads_daily
  group by 1, 2
),
-- As cobranças do cartão, uma linha por dia em que a Amazon cobrou.
cobrancas as (
  select
    tenant_id,
    (posted_date at time zone 'America/Sao_Paulo')::date as pago_em,
    -sum(amount)                                         as valor
  from financial_events
  where fee_type ilike '%Advertising%' or event_group = 'ProductAdsPayment'
  group by 1, 2
  having -sum(amount) > 0                      -- estorno/crédito não se rateia
),
-- Cada cobrança cobre o intervalo desde a cobrança anterior.
janelas as (
  select
    tenant_id,
    pago_em,
    valor,
    lag(pago_em) over (partition by tenant_id order by pago_em) as cobranca_anterior
  from cobrancas
),
intervalos as (
  select
    tenant_id,
    pago_em,
    valor,
    -- Sem cobrança anterior (a primeira do histórico) não há intervalo conhecido: assume 7 dias,
    -- que é a ordem de grandeza dos intervalos observados. Afeta uma única cobrança.
    coalesce(cobranca_anterior + 1, pago_em - 6) as primeiro_dia,
    greatest(coalesce(pago_em - cobranca_anterior, 7), 1) as dias
  from janelas
),
rateado as (
  select
    i.tenant_id,
    g.dia::date                    as date,
    (i.valor / i.dias)::numeric    as spend
  from intervalos i
  cross join lateral generate_series(i.primeiro_dia, i.pago_em, interval '1 day') g(dia)
)
-- Os dois períodos são disjuntos por construção, então `union all` (sem risco de duplicar a data,
-- o que quebraria o índice único de mv_ads_spend_daily).
select a.tenant_id, a.date, a.spend, 'ads_api'::text as source
from from_ads a
union all
select r.tenant_id, r.date, sum(r.spend) as spend, 'finances_rateado'::text as source
from rateado r
left join inicio_api i on i.tenant_id = r.tenant_id
where i.desde is null or r.date < i.desde
group by r.tenant_id, r.date;

-- A matview é `select * from v_ads_spend_daily` (0014) — o refresh abaixo a recalcula.
-- Rode SEPARADO se o SQL Editor reclamar; ver a nota no fim da 0030.
select refresh_dashboard();
