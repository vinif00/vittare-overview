---
name: prospectar-fornecedores
description: Acha o canal de REVENDA das marcas de src_candidates — WhatsApp comercial, e-mail e a página/formulário de "seja um revendedor" — e grava em src_suppliers (migration 0034). Use quando o pedido for procurar contato/fornecedor/representante de marca, preencher a tabela de fornecedores, ou continuar a Fase 2 do docs/PLANO_SOURCING.md. Trabalha em lotes retomáveis; nunca negocia nem envia mensagem.
---

# Prospectar fornecedores

Transforma **marca** em **alguém com quem falar**. É a Fase 2 de `docs/PLANO_SOURCING.md`.

Leia `docs/PLANO_SOURCING.md` §9.2 ("Prospecção de fornecedor: o padrão de busca que funciona")
antes da primeira execução. O resto deste arquivo assume aquele contexto.

## O limite duro

Esta skill **procura e registra**. Ela nunca envia e-mail, nunca manda mensagem no WhatsApp e nunca
preenche formulário. Abordagem é Fase 3, tem aprovação humana por mensagem, e o §6.3 do plano é
explícito: **a IA não negocia**. Se o pedido incluir "já manda a mensagem", pare e diga isso.

## Quem vai abordar é uma IA — e isso decide o que "achar" significa

O contato não vai ser usado por uma pessoa ligando: uma IA vai mandar mensagem no WhatsApp ou
e-mail (decisão do dono em 16/09). Então o canal precisa ser **assíncrono e escrito**:

| canal | a IA usa? | prioridade |
|---|---|---|
| WhatsApp | sim, mensagem | 1ª |
| e-mail comercial | sim, e é o mais fácil de achar | 2ª |
| formulário | sim, com navegador (bot do dono) | 3ª |
| **televendas / fixo** | **não — voz exige humano** | registre, mas não fecha a marca |

**E-mail não é prêmio de consolação.** Hoje 30 dos 55 fornecedores têm e-mail contra 19 com
WhatsApp: é o canal mais abundante e o mais simples de automatizar. Procure-o com a mesma vontade
com que procura o WhatsApp — `comercial@`, `vendas@`, `revenda@`, `atacado@` são os padrões. Se a
página tiver só um formulário, olhe o rodapé e a página "quem somos" antes de desistir do e-mail.

**Fixo sozinho NÃO fecha a marca.** Grave em `telefone_comercial` — é informação boa, o dono pode
ligar —, mas `status` continua `sem_contato` e a marca segue na fila para se procurar um canal
escrito. Foi o que aconteceu com COPESPUMA e Dunlopillo: marcadas `contato_ok` com um fixo, e a IA
sem ter o que fazer com elas. A coluna `so_telefone` de `v_src_brands` mostra esses casos.

## O que se procura, e o que NÃO serve

O erro que torna todo o resto inútil é trazer o **SAC do consumidor** em vez do **canal comercial**.
São departamentos diferentes, com números diferentes, e o SAC não vende no atacado.

| Serve | Não serve |
|---|---|
| "Seja um revendedor", "Quero revender", "Seja um parceiro" | "Fale conosco", "Atendimento ao cliente" |
| "Televendas", "Departamento comercial", "Vendas atacado" | "SAC", "Trocas e devoluções", "Garantia" |
| "Representante comercial", "Distribuidor autorizado" | Formulário de reclamação, Reclame Aqui |

**Busque pelo canal, não por "contato".** Consultas que funcionaram nas 6 marcas validadas à mão:

```
"<marca>" seja um revendedor
"<marca>" quero revender atacado
"<marca>" televendas comercial
"<marca>" representante comercial distribuidor
site:<dominio-da-marca> revendedor OR revenda OR atacado
```

Se a marca for obscura, ache primeiro o **domínio oficial** (`"<marca>" fabricante Brasil`) e só
então faça as buscas com `site:`. Marca de 1 produto no lote não merece mais que 2 buscas.

**O B2B pode estar fora do domínio da marca.** A Camesa não tem página de revenda no site
institucional: o canal é um marketplace B2B próprio em **outro domínio**
(`shoppingcamesa.com.br`), que só aparece buscando o nome da marca sozinho. Quando as buscas por
"revendedor"/"representante" não acharem nada, faça **uma busca simples pelo nome da marca** e olhe
os primeiros resultados — é como esse tipo de canal se revela. Vale para cama/mesa/banho em geral.

## Regra do telefone: WhatsApp comercial, nunca 0800

O pedido do dono é literal — a coluna `telefone` é para um número que **atende no WhatsApp**.

**Rejeite sempre**, vão para `telefone_comercial`, nunca para `whatsapp`:
`0800`, `0300`, `0500`, `3003`, `4003`, `4004`. São não-geográficos; WhatsApp não funciona neles.
O CHECK da 0034 recusa, então gravar errado falha a escrita inteira — valide antes.

**Fixo comum PODE ser WhatsApp.** A Bia Enxovais atende no `(16) 3341-9090`. Não descarte um número
só por não ser celular, e não exija o 9 na frente.

**E celular no WhatsApp PODE ter só 8 dígitos.** O identificador do WhatsApp para números de DDD
acima de 30 costuma **não** levar o nono dígito, por herança de antes de 2012 — a Zagonel é
`+55 49 9137-5428` e funciona assim. Então 8 dígitos **não** é prova de número truncado: se a fonte
for o próprio WhatsApp, grave como veio e **não "corrija"** acrescentando o 9. Quando a fonte for
uma anotação à mão, aí sim desconfie (foi o caso da Dellamed, `(54) 9991-8421` → `99991-8421`).
A diferença está na procedência, não na contagem de dígitos.

**Só preencha `whatsapp` com evidência.** Preencha `whatsapp_evidencia` com uma destas:

| Evidência | Quando |
|---|---|
| `wa.me` | achou link `wa.me/55...` ou `api.whatsapp.com/send?phone=` na página |
| `rotulado_no_site` | a página escreve "WhatsApp" ao lado do número, ou usa o ícone |
| `informado_por_telefone` | só se o dono confirmou ligando |

**Resumo de busca não é evidência — ABRA A PÁGINA.** O resumo que a busca web devolve *inventa e
troca números*. Três casos numa única rodada de 15/09:

| marca | o resumo dizia | a página dizia |
|---|---|---|
| Flape | WhatsApp `(11) 2721-5888` | esse é o **fixo**; o WhatsApp é `(11) 98956-3908` |
| Via Aroma | WhatsApp `(51) 99712-6786` | **não há WhatsApp nenhum** na página |
| Mercado das Prateleiras | `(41) 98701-8137` | é o número da **Pontto Lavabo**, lida minutos antes |

Use a busca para achar a URL certa. O número vem de `WebFetch` na página, sempre.

**Diretório de terceiro não é evidência.** AppLocal, Zapia, Guia Fácil e afins escrevem "WhatsApp
disponível" ao lado de qualquer telefone que listam. O (11) 2431-5000 da Camesa aparece assim nos
dois primeiros e **não atende WhatsApp** — conferido pelo dono em 15/09. Esses sites servem para
achar telefone e endereço, nunca para classificar o canal.

Sem evidência, o número vai para `telefone_comercial` e `whatsapp` fica **nulo**. Um WhatsApp
chutado custa caro: a Fase 3 dispara para um número que não responde e queima reputação do sender.

Formato de gravação: **E.164**, `+55` + DDD + número, sem espaço ou pontuação — `+551633419090`.

## Regra do formulário

Metade das marcas não publica número: o canal de revenda é um formulário. Isso **não é "sem
contato"** — é outro tipo de contato, e o dono vai pedir a um agente para preencher depois.

Quando for esse o caso:
- `requer_formulario = true`
- `formulario_url` = a URL exata da página do formulário (o CHECK exige)
- `formulario_campos` = os campos, como JSON, para o agente não ter de redescobrir a página:
  ```json
  [{"label":"Razão social","tipo":"texto","obrigatorio":true},
   {"label":"CNPJ","tipo":"texto","obrigatorio":true},
   {"label":"Segmento","tipo":"select","obrigatorio":false,
    "opcoes":["Loja física","E-commerce","Distribuidor"]}]
  ```
  Abra a página e leia o HTML para isso; não invente os campos.
- `formulario_obs` = o que atrapalha um preenchimento automático: captcha, exige login,
  confirma por e-mail, só aceita CNPJ do estado X.
- `contato_preferencial = 'formulario'`

Um formulário e um WhatsApp podem coexistir. Preencha os dois e deixe `contato_preferencial` no
canal mais direto (`whatsapp` > `email` > `formulario` > `telefone`).

## Procedimento

### 0. Cruzar contra o que o dono JÁ VENDE — antes de qualquer busca

```sql
select marca, produtos_novos, avaliacoes, skus_que_ja_vendo, exemplos
  from v_src_marcas_que_ja_vendo
 order by produtos_novos desc;
```

Marca que ele já compra tem o canal **aberto**: não é prospecção, é pedir mais um item a um
fornecedor conhecido. É o ganho mais barato do funil e some na fila junto com as outras se ninguém
olhar. Em 16/09 são 7 marcas.

O casamento é por `marca_chave()` dos dois lados — `sku_map.brand` contra `brand_raw` do candidato —
então acento e caixa não atrapalham mais. Ainda assim **confira os SKUs** que a view mostra: se o
`sku_map.brand` estiver errado na origem, o casamento herda o erro.

### 1. Pegar a fila

```sql
select marca, produtos_br, avaliacoes_br, produtos, avaliacoes, procurada_em, so_telefone
  from v_src_brands
 where produtos_br > 0            -- fabricante NACIONAL: sem isto, procura-se fornecedor brasileiro de marca chinesa
   and not tem_contato            -- sem canal que a IA consiga usar (whatsapp, e-mail ou formulário)
   and (procurada_em is null or procurada_em < now() - interval '180 days')
 order by avaliacoes_br desc      -- ou produtos_br desc, ver abaixo
 limit 20;
```

`so_telefone = true` na fila quer dizer: já se achou um fixo, falta o canal escrito. Comece por
essas — metade do caminho está feito, e o site já se mostrou legível.

**`produtos_br > 0` é o corte que mais decide.** Em 16/09, 86% dos candidatos não são de fabricante
nacional (3.063 EUA/Canadá, 3.799 sem EAN, 1.256 Brasil). Sem esse filtro o topo vira Mueller e
JOBST — marcas grandes que só importam.

**Os dois critérios dão listas diferentes, e as duas valem:**

- `avaliacoes_br desc` acha quem **vende**. Plenitud tem 1 produto e 1.494 avaliações; por catálogo
  ela nunca apareceria.
- `produtos_br desc` acha quem tem **linha**. salvape tem 30 produtos nacionais e 254 avaliações —
  catálogo grande, pouca venda. Pode ser oportunidade (ninguém empurrando) ou aviso (ninguém compra).

Avaliação é venda que já aconteceu; catálogo é intenção. Na dúvida, comece por `avaliacoes_br`.

`ja_procurada` e `tem_contato` respondem coisas diferentes: Kendall e Littmann têm 20.397 e 10.442
avaliações nacionais, foram procuradas, e **não têm canal** — vendem só por distribuidor autorizado.
Elas aparecem na fila de novo depois da janela de 180 dias, e isso é proposital: marca grande merece
uma segunda olhada um dia.

Se o usuário nomeou marcas específicas, pule a fila e trabalhe a lista dele.

### 2. Buscar, uma marca por vez

Para cada marca: 1–3 buscas com os padrões acima, depois abra a página de revenda (WebFetch) quando
houver uma. Não abra o site inteiro — a página de revenda e a de contato bastam.

**Julgue, não copie.** A parte difícil não é ler a página, é decidir se aquele número é o canal de
revenda ou o SAC. Na dúvida entre dois números, prefira o que está na página de revenda.

Preencha também o que a página já declara e pouparia a primeira pergunta ao fornecedor:
`pedido_minimo_brl`, `canal_revenda`, `condicoes`, `is_manufacturer`, `cnpj`.

**`source_urls` é obrigatório** (NOT NULL) — é a exigência de LGPD do §10: contato de PJ, de fonte
pública, com a origem registrada. Liste toda URL de onde saiu algum dado.

**`confidence`** (0–1) é seu julgamento, e vai ser lido: 0,9 quando a página de revenda dá o número
com o rótulo WhatsApp; 0,5 quando o número veio da página de contato genérica; 0,3 quando você
juntou pedaços de fontes diferentes.

### 3. Qualificar pelo CNPJ (opcional, de graça)

`https://brasilapi.com.br/api/cnpj/v1/<cnpj>` devolve razão social, CNAE e situação cadastral.
Serve para **qualificar** — a empresa existe? é fabricante ou varejista? está ativa?

**O telefone da BrasilAPI é o do cadastro fiscal** — administrativo ou do contador, não comercial.
Nunca use como `whatsapp`. Foi assim com a Dellamed: o telefone do CNPJ é administrativo, e o
WhatsApp de vendas era outro.

### 4. Gravar — PostgREST direto, sem script

Os scripts `fornecedores.mjs` e afins foram apagados em 15/09. A gravação é um POST:

```
POST {SUPABASE_URL}/rest/v1/src_suppliers?on_conflict=tenant_id,supplier_id
Headers: apikey / Authorization: Bearer <service_role> / Content-Type: application/json
         Prefer: resolution=merge-duplicates,return=minimal
```

Credenciais por `docs/sourcing/env.mjs` (`credenciaisSupabase()`), nunca `.env` lido à mão.

Campos obrigatórios em toda linha: `tenant_id`, `supplier_id` (slug da marca, minúsculo com hífen —
`laco-bebe`, `pa-med`), `brand_name`, `source_urls`, `searched_at`.

**A ÚNICA saída aceitável de uma marca trabalhada é uma linha gravada.** Se você não gravar nada, a
marca volta na fila amanhã, depois, e para sempre — o loop infinito que a 0052 existe para evitar.

| o que achou | `status` | além disso |
|---|---|---|
| WhatsApp, e-mail ou formulário | `contato_ok` | o canal preenchido, `contato_preferencial` no mais direto |
| **só fixo** | `sem_contato` | `telefone_comercial` preenchido, e o porquê em `notes` |
| nada | `sem_contato` | o motivo em `notes` — técnico (403, só JS) ou real (não existe canal) |
| marca genérica | `descartado` | motivo em `notes`; não gaste busca |

**Fixo sozinho é `sem_contato`, não `contato_ok`.** O dado é bom e vai para `telefone_comercial` —
o dono pode ligar —, mas a IA não fala ao telefone, então a marca continua precisando de procura.
Ela volta na fila com `so_telefone = true`, que é a dica de por onde recomeçar.

**Os CHECKs recusam antes de gravar errado**, e a mensagem vem feia (`violates check constraint`).
Valide na sua cabeça primeiro:

| CHECK | regra |
|---|---|
| `whatsapp ~ '^\+55[1-9][0-9][0-9]{8,9}$'` | E.164, sem espaço nem pontuação |
| `whatsapp !~ '^\+55(0(800\|300\|500)\|3003\|400[34])'` | 0800/0300/0500/3003/4003/4004 nunca em `whatsapp` |
| `whatsapp is null or whatsapp_evidencia is not null` | número sem evidência não entra |
| `not requer_formulario or formulario_url is not null` | formulário exige a URL |
| `contato_preferencial in (...)` | `whatsapp`, `email`, `formulario`, `telefone`, `nenhum` |
| `status in (...)` | `novo`, `contato_ok`, `sem_contato`, `em_prospeccao`, `respondeu`, `descartado` |

**`brand_name` não precisa mais ser copiado com acento exato.** Isso MUDOU na 0050: o casamento
fornecedor↔marca passou a ser por `marca_chave()` — maiúscula, sem acento, só letras e números —
dos dois lados. "Laço Bebê", "laco bebe" e "LAÇO-BEBÊ" viram a mesma chave. A armadilha de 15/09
(3 marcas e 24 produtos que sumiram porque o nome foi digitado sem acento) **não existe mais**.
Copiar da fila continua sendo o hábito melhor, mas agora é estética, não correção.

### 4b. Contato que o dono já tem — inserção manual

Acontece com frequência: ele conhece a empresa, ou pegou o número no WhatsApp dele. Quatro dos 55
fornecedores de hoje vieram assim (Camesa, Laço Bebê, Zagonel, BIC). Modelo para colar no SQL
Editor, já com o `on conflict` para poder repetir sem duplicar:

```sql
insert into src_suppliers (
  tenant_id, supplier_id, brand_name,
  whatsapp, whatsapp_evidencia,          -- só juntos: o CHECK recusa número sem evidência
  email, telefone_comercial,
  url_revenda, requer_formulario, formulario_url,
  contato_preferencial, company_name, cnpj, is_manufacturer,
  source_urls, confidence, notes, status, searched_at
) values
  (default_tenant_id(), 'camesa', 'Camesa',
   '+5511996272423', 'informado_por_telefone',
   null, null,
   'https://shoppingcamesa.com.br', false, null,
   'whatsapp', null, null, true,
   array['informado pelo dono'], 1.0,
   'Numero confirmado pelo dono em 15/09.', 'contato_ok', now())
on conflict (tenant_id, supplier_id) do update set
  whatsapp = excluded.whatsapp, whatsapp_evidencia = excluded.whatsapp_evidencia,
  email = excluded.email, telefone_comercial = excluded.telefone_comercial,
  url_revenda = excluded.url_revenda, contato_preferencial = excluded.contato_preferencial,
  source_urls = excluded.source_urls, notes = excluded.notes,
  status = excluded.status, searched_at = excluded.searched_at, updated_at = now();
```

O que muda em relação à gravação automática:

- **`whatsapp_evidencia = 'informado_por_telefone'`** é o valor para número que o dono confirmou.
  Ele vale tanto quanto `wa.me` — na verdade mais, porque alguém testou.
- **`source_urls` não pode ser nulo** (LGPD). Sem URL, use `array['informado pelo dono']`.
- **`searched_at = now()`** é o que tira a marca da fila. Sem ele, ela volta como não procurada.
- **`brand_name` não precisa de acento exato** (ver 0050), mas tem de ser a marca **como aparece na
  Amazon**, não a razão social — é ela que casa com `brand_raw` do candidato.

Se o dono só tiver um fixo: `telefone_comercial` preenchido e `status = 'sem_contato'`. A marca
continua na fila, agora com `so_telefone = true`, porque a IA não fala ao telefone.

### 5. Ler o resultado

```sql
select marca, como_abordar, telefone, email, url_revenda,
       precisa_formulario, produtos_no_lote, produtos_br, avaliacoes
  from v_src_fornecedores
 order by telefone is null, produtos_no_lote desc nulls last;
```

`como_abordar` resume o canal e respeita `contato_preferencial`. A ordem põe os sem WhatsApp
primeiro, para o dono ver o que falta.

## Lote, não maratona

São **277 marcas** nacionais sem contato (16/09). **20 por execução** é o teto sensato: cada marca
custa 1–3 buscas mais uma leitura de página, e um lote maior estoura a sessão sem terminar.

É retomável por construção: `searched_at` alimenta `procurada_em` na fila, então o lote seguinte
começa onde o anterior parou — desde que a regra do passo 4 seja respeitada e toda marca trabalhada
vire linha.

Diga ao dono quantas faltam ao terminar cada lote.

## Armadilhas já pagas

- **0800 não é WhatsApp.** Deca, Docol, Hidrolight e Buddemeyer só publicam 0800. Todas as quatro
  têm canal de revenda — por formulário ou televendas separado. Procure mais antes de desistir.
- **E-mail protegido por Cloudflare.** A Buddemeyer esconde o e-mail; o HTML traz
  `data-cfemail` em vez do endereço. Nesse caso `requer_formulario = true` e siga.
- **Duas marcas do lote o dono já compra** (Hidrolight, Dellamed). Não é erro, é aferição: o método
  encontra os fornecedores certos. Anote em `notes`.
- **Canal de transmissão do WhatsApp NÃO é contato.** Um link `whatsapp.com/channel/...` é difusão
  de mensagens, não conversa — não existe número por trás dele. A OU publica um assim. Só
  `wa.me/55...` e `api.whatsapp.com/send?phone=55...` carregam número.
- **O WhatsApp publicado nem sempre é o do canal certo.** A Mebuki separa `vendas@` (comercial) de
  `sac@` (consumidor) e o WhatsApp que publica é o do SAC; a Döhler põe o dela na própria página de
  lojista. Grave o número nos dois casos, mas ponha `contato_preferencial` no canal que é comercial
  de verdade — é essa coluna que a Fase 3 vai ler.
- **Marca genérica não tem fornecedor.** Se a "marca" for `Generic`/`Importado`/sem marca, não gaste
  busca: `status = 'descartado'`, motivo em `notes`.
- **Marca sem rastro na web tem EAN.** Quando a busca não acha site, CNPJ nem rede social (Dilepé,
  Artmovelar, Laço Bebê, Copespuma), pare de buscar por nome: o prefixo GS1 do EAN em
  `src_candidates` aponta quem registrou o código. Anote `status = 'sem_contato'` com esse caminho
  em `notes` em vez de gastar uma terceira busca.
- **Site que exige JavaScript ou bloqueia leitura não é marca sem contato.** Deca (403), Docol (404
  na URL antiga), Camesa (502), Zagonel (só JS) têm canal — a leitura é que falhou. Registre
  `sem_contato` com o motivo TÉCNICO no `notes`, para a repescagem saber que é caso de navegador.
- **`401 Invalid API key` quase nunca é a chave.** Foi o leitor de `.env` caseiro engolindo o
  comentário inline da linha (`SUPABASE_SERVICE_ROLE_KEY=eyJ... # só no worker`). Use sempre
  `docs/sourcing/env.mjs` (`credenciaisSupabase()`), que trata isso e recusa um JWT partido com
  mensagem clara. Se voltar a acontecer, confira o parser antes de mexer no painel do Supabase.
- **A marca pode estar partida em várias grafias no Keepa** — PA MED apareceu como `PA MED`,
  `P.A. MED`, `PAMED`, `P.A.MED` e `Pamed`; G.Tech, em seis formas. A `marca_chave()` (0050) funde
  tudo, então a fila já mostra a marca inteira com os produtos somados. Não trate as grafias como
  empresas diferentes, e use `grafias` de `v_src_brands` quando precisar buscar pelo nome exato que
  aparece no site.
