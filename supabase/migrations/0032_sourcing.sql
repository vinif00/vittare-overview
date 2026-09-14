-- ============================================================
-- 0032_sourcing.sql — Buscador de produtos (Fase 1 do docs/PLANO_SOURCING.md)
--
-- Primeira migration da frente de sourcing. Guarda o que o Keepa devolve sobre produtos que o dono
-- AINDA NÃO vende, para depois virar prospecção de fornecedor (Fase 2) e cálculo de margem (Fase 3).
--
-- Os campos abaixo não vêm do esboço do plano: são exatamente os que a API devolveu nos testes de
-- 13/09/2026 contra a conta real (`domain 12`). Três deles mudam o jogo e justificam a tabela:
--   referral_fee_pct   comissão da Amazon naquela categoria — vem por 1 token
--   fba_fee            taxa de fulfillment — idem
--   ean                casa com `itens_nfe` e com `product_aliases` (0030)
-- Com preço + comissão + FBA + `settings.tax_pct` dá para calcular o TETO DE CUSTO (quanto se pode
-- pagar ao fornecedor e ainda ter margem) sem saber o custo — que é o ponto da Fase 1.
--
-- Por que NÃO há score nem ordenação: decisão do dono em 13/09. Sem o preço de custo não existe
-- margem, e ordenar por qualquer proxy dá falsa precisão. A lista sai sem ordem; a ordenação nasce
-- na Fase 3, quando o catálogo do fornecedor chegar.
-- ============================================================

-- ---------- Marcas ----------
-- Mesmo papel do `product_aliases` (0030): agrupar grafias do mesmo fabricante. O Keepa devolve
-- marca mais limpa que o JoomPulse ("Dellamed", "BUBA"), mas ainda aparece "BIC." com ponto, e o
-- ML trouxe "DELLAMEDD800PARAPORTATIL". `name_normalized` é a chave de agrupamento.

create table if not exists src_brands (
  tenant_id        uuid not null references tenants(id),
  brand_id         text not null,              -- slug normalizado
  name_display     text not null,              -- como mostrar
  names_seen       text[] not null default '{}',
  cnpj             text,
  site             text,
  is_manufacturer  boolean,
  notes            text,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, brand_id)
);

-- ---------- Candidatos ----------

create table if not exists src_candidates (
  tenant_id        uuid not null references tenants(id),
  source           text not null,              -- 'keepa' | 'joompulse'
  marketplace      text not null,              -- 'amazon' | 'meli' | 'shopee'
  external_id      text not null,              -- ASIN (amazon) | MLB (meli)
  title            text,
  brand_raw        text,                       -- como veio da fonte
  brand_id         text,                       -- resolvido em src_brands
  category_id      text,
  category_name    text,

  -- preço e taxas: o suficiente para o teto de custo
  price            numeric(12,2),
  referral_fee_pct numeric(5,2),               -- comissão % da Amazon (Keepa)
  fba_fee          numeric(12,2),              -- pick & pack (Keepa)
  ean              text,
  weight_g         integer,

  -- demanda. monthly_sold é dado REAL da Amazon quando existe; o resto é proxy
  monthly_sold     integer,
  rank_drops_30    integer,
  reviews_count    integer,
  reviews_delta_30 integer,                    -- variação do histórico de avaliações (csv[17])
  reviews_delta_90 integer,
  rating           numeric(3,1),

  -- concorrência
  offer_count      integer,
  amazon_sells     boolean,                    -- a própria Amazon vende → quase sempre inviável

  status           text not null default 'novo',
  -- novo | qualificado | descartado | em_prospeccao | comprado
  discarded_reason text,
  raw              jsonb,                      -- ver retenção abaixo
  first_seen_at    timestamptz not null default now(),
  synced_at        timestamptz not null default now(),
  primary key (tenant_id, source, external_id)
);

create index if not exists src_candidates_status_idx on src_candidates(tenant_id, status);
create index if not exists src_candidates_brand_idx  on src_candidates(tenant_id, brand_id);
create index if not exists src_candidates_ean_idx    on src_candidates(tenant_id, ean) where ean is not null;

-- ---------- RLS ----------

alter table src_brands     enable row level security;
alter table src_candidates enable row level security;
drop policy if exists src_brands_tenant on src_brands;
create policy src_brands_tenant on src_brands
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
drop policy if exists src_candidates_tenant on src_candidates;
create policy src_candidates_tenant on src_candidates
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
grant select, insert, update, delete on src_brands, src_candidates to authenticated, service_role;

-- ---------- Retenção do `raw` DESDE O INÍCIO ----------
-- Em 13/09 o banco estourou o free tier porque `financial_events.raw` cresceu 9 meses sem política
-- (0027). Não repetir: o payload bruto do Keepa entra na poda no mesmo dia em que a tabela nasce.
-- 45 dias é o bastante para reprocessar um lote recente sem gastar token de novo.

insert into raw_retention (source, keep_days, reason) values
  ('keepa:product', 45, 'payload bruto do Keepa; reprocessar lote recente sem gastar token')
on conflict (source) do update set keep_days = excluded.keep_days, reason = excluded.reason;

create or replace function prune_src_raw()
returns bigint
language plpgsql security definer
set search_path = public
set statement_timeout = '5min'
as $$
declare n bigint;
begin
  update src_candidates set raw = null
   where raw is not null
     and synced_at < now() - (select make_interval(days => keep_days)
                              from raw_retention where source = 'keepa:product');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function prune_src_raw() from public, anon, authenticated;
grant  execute on function prune_src_raw() to service_role;

-- ---------- Visão de trabalho ----------
-- Sem ordenação de propósito (ver cabeçalho). `teto_custo_20` e `teto_custo_30` respondem à única
-- pergunta que dá para responder sem o custo: quanto posso pagar por isto?
--
--   sobra = preço − comissão − FBA − imposto
--   teto  = sobra − (margem_alvo × preço)
--
-- O imposto sai de `settings.tax_pct`, o mesmo número que o P&L usa — não uma estimativa nova.

create or replace view v_src_candidates as
select
  c.tenant_id, c.source, c.marketplace, c.external_id, c.title,
  coalesce(b.name_display, c.brand_raw) as marca,
  c.brand_id, c.category_name, c.price, c.ean,
  c.rating, c.reviews_count, c.reviews_delta_30, c.reviews_delta_90,
  c.monthly_sold, c.rank_drops_30, c.offer_count, c.amazon_sells,
  c.referral_fee_pct, c.fba_fee, c.weight_g,
  -- quanto sobra do preço depois do que a Amazon e o governo levam
  round(c.price
        - coalesce(c.price * c.referral_fee_pct / 100, 0)
        - coalesce(c.fba_fee, 0)
        - c.price * coalesce(s.tax_pct, 0), 2)                       as sobra_unidade,
  round(c.price
        - coalesce(c.price * c.referral_fee_pct / 100, 0)
        - coalesce(c.fba_fee, 0)
        - c.price * coalesce(s.tax_pct, 0)
        - c.price * 0.20, 2)                                         as teto_custo_20,
  round(c.price
        - coalesce(c.price * c.referral_fee_pct / 100, 0)
        - coalesce(c.fba_fee, 0)
        - c.price * coalesce(s.tax_pct, 0)
        - c.price * 0.30, 2)                                         as teto_custo_30,
  -- sinal de venda: o real quando existe, senão o proxy das avaliações
  case when c.monthly_sold is not null then 'amazon'
       when c.reviews_delta_30 is not null then 'proxy_avaliacoes'
       else 'sem_sinal' end                                          as origem_demanda,
  c.status, c.discarded_reason, c.first_seen_at, c.synced_at
from src_candidates c
left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
left join settings  s on s.tenant_id = c.tenant_id
where c.status <> 'descartado';

grant select on v_src_candidates to authenticated, service_role;

-- Nada de refresh aqui: não há matview, e a lição da 0030 é não misturar DDL com refresh
-- na mesma transação do SQL Editor.
