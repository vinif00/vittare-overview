/**
 * Envio de mensagens pelo Telegram.
 *
 * O worker já usava a API para avisar falha de job (syncRun.notifyFailure); isto centraliza,
 * cuida do limite de 4096 caracteres por mensagem e usa HTML, que é bem mais fácil de escapar
 * do que o MarkdownV2 (onde qualquer `.`, `-` ou `(` solto quebra a mensagem inteira).
 *
 * Tags aceitas pelo Telegram em parse_mode=HTML: <b> <i> <u> <s> <code> <pre> <a href>.
 */
import { env } from "./env.js";
import { log } from "./logger.js";
import { sleep } from "./util.js";

const LIMITE = 4000;   // o teto é 4096; a folga evita cortar no meio de uma tag

export function telegramConfigured(): boolean {
  const e = env();
  return !!(e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID);
}

/**
 * Destinos: `TELEGRAM_CHAT_ID` aceita vários separados por vírgula — conversa privada, grupo, ou
 * os dois. Id de grupo é negativo (ex.: -1001234567890); o de pessoa é positivo.
 */
function destinos(): string[] {
  return String(env().TELEGRAM_CHAT_ID ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Escapa texto que vai virar conteúdo (não use em trecho que já é HTML montado por nós). */
export function esc(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Quebra em pedaços de até 4000 caracteres, preferindo cortar em linha em branco ou quebra de linha. */
function fatiar(texto: string): string[] {
  if (texto.length <= LIMITE) return [texto];
  const partes: string[] = [];
  let resto = texto;
  while (resto.length > LIMITE) {
    const janela = resto.slice(0, LIMITE);
    let corte = janela.lastIndexOf("\n\n");
    if (corte < LIMITE * 0.5) corte = janela.lastIndexOf("\n");
    if (corte < LIMITE * 0.5) corte = LIMITE;
    partes.push(resto.slice(0, corte).trimEnd());
    resto = resto.slice(corte).trimStart();
  }
  if (resto) partes.push(resto);
  return partes;
}

export async function enviarTelegram(texto: string, opts: { silencioso?: boolean } = {}): Promise<boolean> {
  if (!telegramConfigured()) {
    log.warn("telegram: TELEGRAM_BOT_TOKEN/CHAT_ID não configurados — mensagem não enviada");
    return false;
  }
  const e = env();
  const partes = fatiar(texto);
  let algumFalhou = false;

  for (const chatId of destinos()) {
    for (const [i, parte] of partes.entries()) {
      for (let tentativa = 0; ; tentativa++) {
        const res = await fetch(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: parte,
            parse_mode: "HTML",
            disable_web_page_preview: true,
            disable_notification: opts.silencioso ?? false,
          }),
        });
        if (res.ok) break;
        const corpo = await res.text();
        // 429 = flood control; o Telegram devolve quantos segundos esperar
        if (res.status === 429 && tentativa < 3) {
          const espera = Number(JSON.parse(corpo)?.parameters?.retry_after ?? 3);
          await sleep((espera + 1) * 1000);
          continue;
        }
        log.error({ status: res.status, corpo: corpo.slice(0, 300), parte: i, chatId }, "telegram: falha no envio");
        algumFalhou = true;
        break;
      }
      if (partes.length > 1) await sleep(400);   // evita flood entre partes
    }
  }
  return !algumFalhou;
}
