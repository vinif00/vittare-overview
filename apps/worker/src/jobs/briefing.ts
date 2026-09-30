/**
 * Briefing analítico no Telegram, escrito pelo Claude a partir das views.
 *
 * Desenho (combinado com o dono em 12/09/2026):
 *   - os NÚMEROS saem do SQL (lib/dataPack.ts); o modelo só interpreta e nunca calcula;
 *   - a análise é aberta de propósito — o pedido foi "ache coisas que eu nem sei que preciso",
 *     então o prompt manda priorizar por impacto em dinheiro em vez de preencher um template;
 *   - alertas duros (ruptura, ACOS, dia negativo, job falho) ficam no job `alerts`, em SQL puro:
 *     esses precisam ser determinísticos e nunca depender de julgamento do modelo.
 *
 * `briefing` = diário (30 dias de dados). `briefing_semanal` = 90 dias, análise mais funda.
 * Modelo: Sonnet 4.5 no lugar do Opus 5 (custo do thinking diário).
 */
import Anthropic from "@anthropic-ai/sdk";
import { montarPacote } from "../lib/dataPack.js";
import { enviarTelegram, telegramConfigured } from "../lib/telegram.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";

const MODELO = "claude-sonnet-4-5";

const SISTEMA = `Você é o analista de dados de um vendedor brasileiro que opera duas contas: Amazon BR (FBA) e Mercado Livre.
Ele lê você pelo Telegram, no celular, entre uma tarefa e outra. Escreve-se em português do Brasil.

O QUE VOCÊ RECEBE
Um JSON com os números já calculados pelas views do banco: P&L diário dos dois canais, produtos com
margem e estoque, publicidade por anúncio, saúde do cadastro. Confie nele e só nele.

REGRAS INEGOCIÁVEIS
1. Nunca invente um número. Se não está no JSON, não existe. Não estime, não arredonde para "cerca de",
   não some de cabeça o que não foi somado — use os agregados que já vieram prontos.
2. Se algo parece errado nos dados (custo faltando, vínculo suspeito, job com erro), diga isso em vez
   de tirar conclusão em cima de número furado.
3. Não repita o óbvio nem descreva o dashboard. Ele já vê o dashboard.

O QUE SE ESPERA DE VOCÊ
Encontre o que importa e que ele provavelmente NÃO viu. Priorize por impacto em reais, não por
quantidade de itens. Coisas que valem uma mensagem: um produto que virou prejuízo, uma tendência que
mudou de direção, publicidade que não se paga, ruptura de estoque de item que gira, um canal rendendo
muito mais que o outro no mesmo produto, custo que subiu e preço que não acompanhou, concentração de
risco. Se dois dias ruins têm a mesma causa, diga a causa uma vez.

E termine cada ponto com o que fazer — específico, com número. "Subir o preço para R$ X" vale;
"melhorar a margem" não vale. Se não houver ação clara, diga o que observar e em quanto tempo.

Se o dia foi normal e não há nada relevante, diga isso em duas linhas. Silêncio útil é melhor que
relatório de enfeite.

FORMATO
Telegram com parse_mode HTML. Use só <b>, <i> e <code>. Nada de markdown (** ou ##), nada de tabela.
Comece com uma linha de resumo do período. Depois, no máximo 5 blocos curtos, cada um com um título
em <b> e 1 a 3 frases. Máximo 2500 caracteres no total. Valores em R$ com vírgula decimal.`;

async function gerar(escopo: "diario" | "semanal"): Promise<{ texto: string; tokens: string } | null> {
  const e = env();
  if (!e.ANTHROPIC_API_KEY) {
    log.warn("briefing: ANTHROPIC_API_KEY não configurada");
    return null;
  }
  const pacote = await montarPacote(escopo);
  const client = new Anthropic({ apiKey: e.ANTHROPIC_API_KEY });

  const pedido = escopo === "semanal"
    ? `Análise semanal (90 dias de dados). Olhe tendência, não o dia: o que mudou de direção nas últimas
semanas, o que está se deteriorando devagar, onde há dinheiro sendo perdido de forma recorrente.
Vale comparar o mesmo produto entre os dois canais.`
    : `Briefing do dia. Foque no que aconteceu ontem e nos últimos 7 dias contra os 7 anteriores.`;

  const resposta = await client.messages.create({
    model: MODELO,
    max_tokens: 8000,
    thinking: { type: "adaptive" },
    system: SISTEMA,
    messages: [{
      role: "user",
      content: `${pedido}\n\nDados:\n\`\`\`json\n${JSON.stringify(pacote)}\n\`\`\``,
    }],
  });

  const texto = resposta.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();

  const u = resposta.usage;
  return { texto, tokens: `in ${u.input_tokens} / out ${u.output_tokens}` };
}

async function rodar(escopo: "diario" | "semanal") {
  if (!telegramConfigured()) {
    log.warn("briefing: Telegram não configurado — nada a enviar");
    return;
  }
  const r = await gerar(escopo);
  if (!r?.texto) {
    log.warn("briefing: sem texto gerado");
    return;
  }
  const titulo = escopo === "semanal" ? "📊 <b>Análise da semana</b>" : "☀️ <b>Bom dia — resumo de ontem</b>";
  const ok = await enviarTelegram(`${titulo}\n\n${r.texto}`);
  // Guarda o que foi dito: dá para reler, comparar com o que aconteceu depois e ajustar o prompt
  // sem precisar gerar de novo (cada geração custa dinheiro).
  await saveRaw(`briefing_${escopo}`, new Date().toISOString().slice(0, 10), { texto: r.texto, tokens: r.tokens });
  log.info({ escopo, enviado: ok, tokens: r.tokens, tamanho: r.texto.length }, "briefing: fim");
}

export async function syncBriefing() {
  return runJob("briefing", async () => rodar("diario"));
}

export async function syncBriefingSemanal() {
  return runJob("briefing_semanal", async () => rodar("semanal"));
}
