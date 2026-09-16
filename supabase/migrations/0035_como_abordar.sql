-- ============================================================
-- 0035_como_abordar.sql — corrige `v_src_fornecedores.como_abordar` (0034)
--
-- A 0034 re-derivava o canal na própria view, com a ordem fixa
-- whatsapp → formulário → e-mail. Isso ignorava `contato_preferencial`, que é onde mora o
-- JULGAMENTO de quem prospectou — e as duas discordavam no primeiro lote real:
--
--   MOR       e-mail `empresas@mor.com.br` (canal B2B declarado) + portal com cadastro
--             → a view mandava preencher o cadastro, sendo que há um e-mail comercial direto
--   Fibrasca  `atendimento@` genérico + formulário
--             → aqui o formulário é mesmo o melhor caminho
--
-- Ou seja: não existe ordem universal. Um fornecedor com e-mail `comercial@`/`empresas@` se aborda
-- por e-mail; um com `atendimento@` genérico se aborda pelo formulário de revenda. Só quem leu a
-- página sabe, e é isso que `contato_preferencial` guarda. A view passa a refletir essa coluna em
-- vez de adivinhar de novo — e a ordem antiga fica só como fallback para linha que não foi julgada.
-- ============================================================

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
    when s.blocked then 'bloqueado (opt-out)'
    -- o julgamento de quem prospectou vem primeiro
    when s.contato_preferencial = 'whatsapp'   and s.whatsapp is not null           then 'WhatsApp'
    when s.contato_preferencial = 'email'      and s.email is not null              then 'e-mail'
    when s.contato_preferencial = 'formulario' and s.formulario_url is not null     then 'formulario'
    when s.contato_preferencial = 'telefone'   and s.telefone_comercial is not null
      then 'telefone (' || s.telefone_comercial || ')'
    -- fallback: linha ainda não julgada, ou julgada para um canal que ficou vazio
    when s.whatsapp is not null           then 'WhatsApp'
    when s.email is not null              then 'e-mail'
    when s.requer_formulario              then 'formulario'
    when s.telefone_comercial is not null then 'telefone (' || s.telefone_comercial || ')'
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
