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

### 0. Cruzar a fila contra o que o dono JÁ VENDE — antes de qualquer busca

```bash
node docs/sourcing/fornecedores.mjs ja-vende
```

Marca que ele já compra tem o canal **aberto**: não é prospecção, é pedir mais um item a um
fornecedor conhecido. É o ganho mais barato do funil e some na fila junto com as outras se ninguém
olhar. Em 15/09 eram 4 marcas — BUBA (8 SKUs dele), SUPERMEDY (11), PERFETTO (5), Take Care (1) —
cada uma com um produto novo no lote.

Confira os SKUs que o comando mostra antes de aceitar: o casamento é por substring e erra. "Roma"
bateu com "Romance" no título de uma toalha Döhler; "Brasil Cortinas" com o título do Shiafoot.

### 1. Pegar a fila

Use **`v_src_marcas_a_prospectar`** (0042) — a fila QUALIFICADA. Ela conta só produtos de **EAN
brasileiro** e ordena por venda confirmada pela Amazon, depois por catálogo nacional.

A fila antiga (`v_src_marcas_sem_fornecedor`, 0034) foi **removida na 0043** justamente por isso:
ordenava por contagem bruta, e com lote grande o topo virava marca importada. Em 15/09, seis das
dez maiores não tinham **um** produto de fabricante nacional — prospectar aquilo é procurar
fornecedor brasileiro de marca chinesa.

As colunas que decidem: `com_venda_confirmada` e `gmv_mes_confirmado` (venda medida pela Amazon,
não estimativa), `produtos_br` (catálogo nacional), `teto_custo_20_medio` (quanto dá para pagar),
`ofertas_media` (concorrência) e `produtos_sem_ean` — se esta última for alta, `produtos_br`
subestima a marca e vale olhar mesmo com posição baixa.

```bash
node docs/sourcing/fornecedores.mjs fila --limite 20
```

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

### 4. Gravar

```bash
node docs/sourcing/fornecedores.mjs upsert lote.json          # simulação, valida e mostra
node docs/sourcing/fornecedores.mjs upsert lote.json --aplicar
```

O script valida as mesmas regras do CHECK antes de tocar o banco, então um erro seu aparece como
mensagem legível em vez de `violates check constraint`.

Marcas sem nenhum canal: grave mesmo assim com `status = 'sem_contato'` e `searched_at` preenchido —
senão o próximo lote procura as mesmas de novo.

**Copie `brand_name` EXATAMENTE como a fila devolve, acentos incluídos.** É a chave que liga
fornecedor a candidato: o join das views é por nome, não por id. "Laço Bebê" gravado como
"Laco Bebe" não dá erro nenhum — a linha entra, e a marca continua aparecendo como pendente para
ser prospectada de novo. Aconteceu com 3 marcas e 24 produtos em 15/09. O script agora recusa o
lote e sugere a grafia certa, mas o jeito de não cair nisso é copiar da fila, não redigitar.

### 5. Ler o resultado

```bash
node docs/sourcing/fornecedores.mjs listar
```

`v_src_fornecedores` mostra `marca | telefone | email | url_revenda | precisa_formulario`, com
`como_abordar` resumindo o canal. Ordena os sem WhatsApp primeiro, para o dono ver o que falta.

## Lote, não maratona

São ~129 marcas sem contato. **20 por execução** é o teto sensato: cada marca custa 1–3 buscas mais
uma leitura de página, e um lote maior estoura a sessão sem terminar — foi o que o plano previu
(§9.2) ao dizer que isto deve virar o job `srcSupplier.ts` com o server tool `web_search`.

É retomável: `searched_at` e a view de pendentes garantem que o lote seguinte começa onde o
anterior parou. Diga ao dono quantas faltam ao terminar cada lote.

Quando `srcSupplier.ts` existir, ele deve seguir exatamente este procedimento — esta skill é a
especificação executável dele, não um caminho paralelo.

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
- **`401 Invalid API key` de um script daqui quase nunca é a chave.** Foi o leitor de `.env` caseiro
  engolindo o comentário inline da linha (`SUPABASE_SERVICE_ROLE_KEY=eyJ... # só no worker`). Todos
  os scripts usam `docs/sourcing/env.mjs`, que já trata isso e recusa um JWT partido com mensagem
  clara. Se voltar a acontecer, confira o parser antes de mexer no painel do Supabase.
