-- ============================================================
-- 0078_price_cycle.sql — Experimento "baixa até o preço competitivo, ganha a Buy Box, sobe de novo"
--
-- Job `price_cycle` (worker, a cada 10 min). Para cada linha ATIVA de price_cycles:
--   fase low  : preço = preço competitivo da Amazon. Ganhou a Buy Box → sobe para high_price (fase high).
--   fase high : perdeu a Buy Box → registra quanto tempo durou e volta ao competitivo (fase low).
--               Manteve por hold_minutes → registra "manteve" (o que o experimento quer provar) e fica.
-- Travas: nunca abaixo de floor_price; no máx. max_lowers_per_day baixas por dia; para sozinho
-- se o anúncio sumir ou se o preço for mudado por fora (botão Igualar, Seller Central).
-- Desligar: update price_cycles set enabled = false where seller_sku = '...';
-- ============================================================

create table if not exists price_cycles (
  tenant_id           uuid not null references tenants(id),
  seller_sku          text not null,
  asin                text not null,
  enabled             boolean not null default false,
  high_price          numeric(12,2) not null,            -- preço "cheio" para onde sobe
  floor_price         numeric(12,2) not null,            -- nunca baixa abaixo disto
  hold_minutes        int not null default 60,           -- tempo no preço alto para contar como "manteve"
  settle_minutes      int not null default 15,           -- espera depois de mudar o preço antes de julgar
  max_lowers_per_day  int not null default 6,
  ends_at             timestamptz,                       -- fim do experimento (null = sem fim)
  phase               text not null default 'idle',      -- idle | low | high | paused | done
  phase_started_at    timestamptz,
  last_set_price      numeric(12,2),
  last_set_at         timestamptz,
  kept_logged         boolean not null default false,    -- já registrou "manteve" nesta fase high
  paused_reason       text,
  updated_at          timestamptz not null default now(),
  primary key (tenant_id, seller_sku)
);

create table if not exists price_cycle_events (
  id                 bigserial primary key,
  tenant_id          uuid not null references tenants(id),
  seller_sku         text not null,
  at                 timestamptz not null default now(),
  event              text not null,      -- check | raise | lower | relower | lost | kept | limit | pause | done | skip
  phase              text,               -- fase DEPOIS do evento
  my_price           numeric(12,2),
  my_is_buybox       boolean,
  buybox_exists      boolean,
  buybox_seller_id   text,
  competitive_price  numeric(12,2),
  foep_price         numeric(12,2),
  set_price          numeric(12,2),      -- preço enviado à Amazon neste evento (raise/lower)
  minutes_in_phase   numeric(10,1),
  note               text
);
create index if not exists price_cycle_events_idx on price_cycle_events (tenant_id, seller_sku, at desc);

do $$
declare t text;
begin
  foreach t in array array['price_cycles', 'price_cycle_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_tenant_select on %I', t, t);
    execute format('create policy %I_tenant_select on %I for select using (tenant_id = current_tenant_id())', t, t);
  end loop;
end $$;

-- Cada trecho de preço (entre um raise/lower e o próximo), com duração, Buy Box e unidades vendidas.
create or replace view v_price_cycle_phases
with (security_invoker = true) as
with mudancas as (
  select e.tenant_id, e.seller_sku, e.at as inicio, e.event, e.set_price,
         lead(e.at) over (partition by e.tenant_id, e.seller_sku order by e.at) as fim
  from price_cycle_events e
  where e.event in ('raise', 'lower', 'relower')
)
select m.tenant_id, m.seller_sku, m.event, m.set_price, m.inicio, m.fim,
       round(extract(epoch from (coalesce(m.fim, now()) - m.inicio)) / 60.0, 1) as minutos,
       (select count(*) from price_cycle_events c
         where c.tenant_id = m.tenant_id and c.seller_sku = m.seller_sku
           and c.at > m.inicio and (m.fim is null or c.at < m.fim) and c.my_is_buybox is not null) as checagens,
       (select count(*) from price_cycle_events c
         where c.tenant_id = m.tenant_id and c.seller_sku = m.seller_sku
           and c.at > m.inicio and (m.fim is null or c.at < m.fim) and c.my_is_buybox) as checagens_com_buybox,
       (select coalesce(sum(oi.quantity), 0) from amazon_order_items oi
          join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
         where oi.tenant_id = m.tenant_id and oi.seller_sku = m.seller_sku and o.status <> 'Canceled'
           and o.purchase_date >= m.inicio and (m.fim is null or o.purchase_date < m.fim)) as unidades
from mudancas m;
