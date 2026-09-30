/**
 * Telegram de manhã: o que vendeu ontem (fuso do tenant), com estoque que ainda dá para vender.
 *
 * O dashboard de faturamento usa `v_order_item_margin` e ignora Pending sem preço (0009).
 * Aqui a fonte é `v_daily_units_ops` (0075): pedido pendente conta, porque o FBA já congelou
 * a unidade. Canceled não conta. Se o pagamento não cair, o pedido some no dia seguinte
 * (status Canceled) e não volta a aparecer — a mensagem de ontem não se reescreve.
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { enviarTelegram, telegramConfigured, esc } from "../lib/telegram.js";
import { log } from "../lib/logger.js";

type Linha = {
  seller_sku: string | null;
  title: string | null;
  units: number;
  units_pending: number | null;
  units_ok: number | null;
  orders: number;
  fulfillable_qty: number | null;
  reserved_qty: number | null;
};

function hojeEm(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function ontemEm(tz: string): string {
  const [y, m, d] = hojeEm(tz).split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function dataPt(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function n0(v: unknown): string {
  return String(Math.round(Number(v ?? 0)));
}

function montar(ontem: string, rows: Linha[]): string {
  const totalUn = rows.reduce((s, r) => s + Number(r.units ?? 0), 0);
  const totalPed = rows.reduce((s, r) => s + Number(r.units_pending ?? 0), 0);
  const cabeca = [
    `<b>Vendas de ${dataPt(ontem)}</b>`,
    `${n0(totalUn)} un em ${rows.length} SKU` + (totalPed > 0 ? ` · ${n0(totalPed)} ainda pendente de pagamento` : ""),
  ].join("\n");

  if (!rows.length) {
    return `${cabeca}\n\nNenhuma unidade (Canceled não entra; Pending entra).`;
  }

  const linhas = rows.map((r) => {
    const pend = Number(r.units_pending ?? 0);
    const un = n0(r.units);
    const qtd = pend > 0 ? `${un} un (${n0(pend)} pendente)` : `${un} un`;
    const disp = r.fulfillable_qty;
    const res = Number(r.reserved_qty ?? 0);
    const estoque = disp == null
      ? "sem snapshot de estoque"
      : `${n0(disp)} disponível` + (res > 0 ? `, ${n0(res)} reservado` : "");
    const sku = esc(r.seller_sku?.trim() || "?");
    const rawTitulo = (r.title ?? "").replace(/\s+/g, " ").trim();
    const curto = rawTitulo.length > 42 ? `${rawTitulo.slice(0, 40)}…` : rawTitulo;
    const nome = curto ? ` <i>${esc(curto)}</i>` : "";
    return `• <b>${sku}</b>${nome}\n  ${qtd} · ${estoque}`;
  });

  return `${cabeca}\n\n${linhas.join("\n")}\n\n<i>Pendente conta aqui (estoque já congelado). No faturamento do site só entra depois do pagamento.</i>`;
}

export async function syncVendasOntem() {
  return runJob("vendas_ontem", async () => {
    if (!telegramConfigured()) {
      log.warn("vendas_ontem: Telegram não configurado");
      return;
    }
    const tenantId = env().TENANT_ID;
    const tz = env().TZ || "America/Sao_Paulo";
    const ontem = ontemEm(tz);

    const { data: vendas, error: errV } = await db()
      .from("v_daily_units_ops")
      .select("seller_sku, title, units, units_pending, units_ok, orders")
      .eq("tenant_id", tenantId)
      .eq("sale_date", ontem)
      .order("units", { ascending: false });
    if (errV) throw new Error(`v_daily_units_ops: ${errV.message}`);

    const skus = [...new Set((vendas ?? []).map((v) => v.seller_sku).filter(Boolean))] as string[];
    const invBySku = new Map<string, { fulfillable_qty: number | null; reserved_qty: number | null }>();
    if (skus.length) {
      const { data: inv, error: errI } = await db()
        .from("v_inventory_latest")
        .select("seller_sku, fulfillable_qty, reserved_qty")
        .eq("tenant_id", tenantId)
        .in("seller_sku", skus);
      if (errI) throw new Error(`v_inventory_latest: ${errI.message}`);
      for (const i of inv ?? []) {
        invBySku.set(i.seller_sku, { fulfillable_qty: i.fulfillable_qty, reserved_qty: i.reserved_qty });
      }
    }

    const rows: Linha[] = (vendas ?? []).map((v) => {
      const inv = v.seller_sku ? invBySku.get(v.seller_sku) : undefined;
      return {
        seller_sku: v.seller_sku,
        title: v.title,
        units: Number(v.units ?? 0),
        units_pending: v.units_pending == null ? 0 : Number(v.units_pending),
        units_ok: v.units_ok == null ? 0 : Number(v.units_ok),
        orders: Number(v.orders ?? 0),
        fulfillable_qty: inv?.fulfillable_qty ?? null,
        reserved_qty: inv?.reserved_qty ?? null,
      };
    });

    const texto = montar(ontem, rows);
    const ok = await enviarTelegram(texto, { silencioso: false });
    log.info({ ontem, skus: rows.length, un: rows.reduce((s, r) => s + r.units, 0), enviado: ok }, "vendas_ontem: fim");
    return { sale_date: ontem, skus: rows.length };
  });
}
