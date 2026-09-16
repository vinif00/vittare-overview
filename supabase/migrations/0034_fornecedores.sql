-- ============================================================
-- 0034_fornecedores.sql — Fase 2 do docs/PLANO_SOURCING.md: marca → fornecedor
--
-- A Fase 1 (0032) parou em 595 candidatos de 135 marcas, e o gargalo virou outro: uma MARCA não é
-- alguém com quem se fala. Esta migration cria o lugar onde mora o contato comercial, e as regras
-- que impedem o contato ERRADO de entrar.
--
-- A validação à mão de 14/09 (6 marcas, `docs/sourcing/fornecedores.csv`) ensinou três coisas que
-- viram coluna aqui:
--
--   1. O 0800 é quase sempre o SAC do CONSUMIDOR, não o canal de revenda. Deca, Docol, Hidrolight e
--      Buddemeyer só publicam 0800. Guardar isso como "o telefone" faria a Fase 3 abordar o número
--      errado — por isso `whatsapp` tem CHECK que recusa 0800/0300/3003/4004, e o 0800 tem a sua
--      própria coluna (`telefone_comercial`), onde não engana ninguém.
--   2. WhatsApp de fabricante NÃO é sempre celular. A Bia Enxovais atende WhatsApp no fixo
--      (16) 3341-9090. Então o CHECK exige E.164 do Brasil, não celular — exigir o 9 na frente
--      descartaria o melhor fornecedor do lote.
--   3. Metade das marcas não publica número nenhum: o canal de revenda é um FORMULÁRIO
--      ("Seja um Revendedor"). Isso não é ausência de contato, é outro tipo de contato — daí
--      `requer_formulario` + `formulario_url` + `formulario_campos`, que existem para um agente
--      preencher depois sem ter de redescobrir a página.
--
-- LGPD (§10 item 10 do plano): todo contato é de PJ, obtido de fonte pública, e `source_urls` é
-- NOT NULL por isso — sem a origem registrada a linha não entra. `blocked` honra o opt-out para
-- sempre: quem pediu para não ser contatado não volta numa varredura futura.
-- ============================================================

create table if not exists src_suppliers (
  tenant_id            uuid not null references tenants(id),
  supplier_id          text not null,            -- slug: marca + sufixo quando há mais de um
  brand_id             text,                     -- casa com src_brands (0032)
  brand_name           text not null,            -- como a marca aparece em v_src_candidates

  -- quem é
  company_name         text,
  cnpj                 text,
  is_manufacturer      boolean,                  -- fabricante vs. distribuidor/atacadista

  -- onde
  site                 text,                     -- site institucional
  url_revenda          text,                     -- a PÁGINA de revenda: /quero-revender, /seja-um-revendedor

  -- como falar. Ver o cabeçalho: as três colunas não são redundantes, são canais diferentes
  whatsapp             text,                     -- E.164, canal COMERCIAL. Nunca 0800 (CHECK abaixo)
  whatsapp_evidencia   text,                     -- 'wa.me' | 'rotulado_no_site' | 'informado_por_telefone'
  telefone_comercial   text,                     -- o que sobra: 0800, televendas, fixo sem WhatsApp
  email                text,

  -- o caminho do formulário, para o agente preencher depois
  requer_formulario    boolean not null default false,
  formulario_url       text,
  formulario_campos    jsonb,                    -- [{"label":"CNPJ","tipo":"texto","obrigatorio":true}, ...]
  formulario_obs       text,                     -- captcha? login? confirma por e-mail?

  -- condição comercial que a página já declara — poupa a primeira pergunta
  canal_revenda        text,
  pedido_minimo_brl    numeric(12,2),
  condicoes            text,

  -- procedência e qualidade do achado
  contato_preferencial text not null default 'nenhum',
  confidence           numeric(3,2),             -- 0..1, quanto o achador confia no julgamento
  source_urls          text[] not null,          -- LGPD: de onde saiu cada dado
  notes                text,

  status               text not null default 'novo',
  -- novo | contato_ok | sem_contato | em_prospeccao | respondeu | descartado

  -- opt-out, perpétuo (§6.2 do plano)
  blocked              boolean not null default false,
  blocked_at           timestamptz,
  blocked_reason       text,

  searched_at          timestamptz,              -- quando a busca rodou (null = nunca procurado)
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  primary key (tenant_id, supplier_id),

  -- ---- as regras que impedem o contato errado de entrar ----

  -- E.164 do Brasil: +55 + DDD + 8 ou 9 dígitos. Fixo é aceito de propósito (Bia Enxovais).
  constraint src_suppliers_whatsapp_e164
    check (whatsapp is null or whatsapp ~ '^\+55[1-9][0-9][0-9]{8,9}$'),

  -- 0800/0300/0500 e os não-geográficos 3003/4003/4004 nunca são WhatsApp comercial
  constraint src_suppliers_whatsapp_sem_0800
    check (whatsapp is null or whatsapp !~ '^\+55(0(800|300|500)|3003|400[34])'),

  -- um WhatsApp sem dizer de onde veio é um chute; o plano manda julgar, não adivinhar
  constraint src_suppliers_whatsapp_com_evidencia
    check (whatsapp is null or whatsapp_evidencia is not null),

  -- marcar 'formulario' sem a URL deixa a Fase 3 sem o que fazer
  constraint src_suppliers_formulario_com_url
    check (not requer_formulario or formulario_url is not null),

  constraint src_suppliers_contato_preferencial
    check (contato_preferencial in ('whatsapp','email','formulario','telefone','nenhum')),

  constraint src_suppliers_status
    check (status in ('novo','contato_ok','sem_contato','em_prospeccao','respondeu','descartado'))
);

create index if not exists src_suppliers_brand_idx  on src_suppliers(tenant_id, brand_id);
create index if not exists src_suppliers_status_idx on src_suppliers(tenant_id, status);
create unique index if not exists src_suppliers_brand_name_idx
  on src_suppliers(tenant_id, lower(brand_name), coalesce(company_name, ''));

-- ---------- RLS ----------

alter table src_suppliers enable row level security;
drop policy if exists src_suppliers_tenant on src_suppliers;
create policy src_suppliers_tenant on src_suppliers
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
grant select, insert, update, delete on src_suppliers to authenticated, service_role;

-- ---------- A fila de trabalho: marca sem fornecedor ----------
-- Responde "quem falta procurar", que é a pergunta do job. Ordena pelo tamanho da aposta:
-- marca com 62 produtos no lote merece a busca antes da que tem 1.

create or replace view v_src_marcas_sem_fornecedor as
select
  c.tenant_id,
  coalesce(b.name_display, c.brand_raw) as marca,
  c.brand_id,
  count(*)                              as produtos_no_lote,
  round(avg(c.price), 2)                as preco_medio,
  (array_agg(distinct c.category_name)
     filter (where c.category_name is not null))[1:3] as categorias,
  (array_agg(c.external_id order by c.price desc nulls last))[1:3] as asins_exemplo
from src_candidates c
left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
where c.status <> 'descartado'
  and coalesce(b.name_display, c.brand_raw) is not null
  and not exists (
    select 1 from src_suppliers s
     where s.tenant_id = c.tenant_id
       and lower(s.brand_name) = lower(coalesce(b.name_display, c.brand_raw))
  )
group by c.tenant_id, coalesce(b.name_display, c.brand_raw), c.brand_id
order by count(*) desc;

grant select on v_src_marcas_sem_fornecedor to authenticated, service_role;

-- ---------- A tabela como o dono pede para ler: telefone e e-mail, lado a lado ----------
-- `telefone` aqui é SEMPRE o WhatsApp comercial. Quando não há, a coluna vem vazia e
-- `precisa_formulario` diz o porquê — em vez de preencher com um 0800 que ninguém deve chamar.

create or replace view v_src_fornecedores as
select
  s.tenant_id,
  s.brand_name                                      as marca,
  s.company_name                                    as empresa,
  s.whatsapp                                        as telefone,
  s.email,
  s.url_revenda,
  s.requer_formulario                               as precisa_formulario,
  s.formulario_url,
  s.formulario_campos,
  s.contato_preferencial,
  case
    when s.blocked                        then 'bloqueado (opt-out)'
    when s.whatsapp is not null           then 'WhatsApp'
    when s.requer_formulario              then 'formulario'
    when s.email is not null              then 'e-mail'
    when s.telefone_comercial is not null then 'so telefone (' || s.telefone_comercial || ')'
    else 'sem contato'
  end                                               as como_abordar,
  s.telefone_comercial,
  s.cnpj, s.site, s.is_manufacturer,
  s.canal_revenda, s.pedido_minimo_brl, s.condicoes,
  s.confidence, s.source_urls, s.notes,
  s.status, s.blocked, s.searched_at,
  m.produtos_no_lote
from src_suppliers s
left join (
  select c.tenant_id, coalesce(b.name_display, c.brand_raw) as marca, count(*) as produtos_no_lote
  from src_candidates c
  left join src_brands b on b.tenant_id = c.tenant_id and b.brand_id = c.brand_id
  where c.status <> 'descartado'
  group by 1, 2
) m on m.tenant_id = s.tenant_id and lower(m.marca) = lower(s.brand_name)
where s.status <> 'descartado'
order by s.whatsapp is null, m.produtos_no_lote desc nulls last;

grant select on v_src_fornecedores to authenticated, service_role;

-- `updated_at` automático: a busca reprocessa marcas e é útil saber o que mudou de verdade
create or replace function src_suppliers_touch() returns trigger
language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists src_suppliers_touch_trg on src_suppliers;
create trigger src_suppliers_touch_trg before update on src_suppliers
  for each row execute function src_suppliers_touch();

-- Sem refresh e sem matview aqui: são poucas centenas de linhas e a leitura é sob demanda.
-- (E a lição da 0030 continua: não misturar DDL com refresh na mesma transação do SQL Editor.)
