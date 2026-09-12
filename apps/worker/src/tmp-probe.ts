// TEMPORÁRIO: shape das linhas de venda no faturamento. Apagar depois.
import "dotenv/config";
import { mlRequest } from "./meli/client.js";
import { sleep } from "./lib/util.js";

interface Detail { charge_info: Record<string, unknown>; sales_info: unknown; items_info: unknown; shipping_info: unknown; document_info: unknown; marketplace_info: unknown }

async function main() {
  const seen = new Set<string>();
  let comSales = 0;
  for (let offset = 0; offset < 600; offset += 150) {
    const page = await mlRequest<{ results: Detail[]; total: number }>({
      path: "/billing/integration/periods/key/2026-08-01/group/ML/details",
      query: { document_type: "BILL", limit: 150, offset },
    });
    for (const d of page.results ?? []) {
      const sub = String((d.charge_info as { detail_sub_type?: string }).detail_sub_type);
      if (!seen.has(sub)) {
        seen.add(sub);
        console.log(`\n--- ${sub} | ${(d.charge_info as { transaction_detail?: string }).transaction_detail} | ${(d.charge_info as { detail_amount?: number }).detail_amount} | tipo=${(d.charge_info as { detail_type?: string }).detail_type}`);
        console.log("   sales:", JSON.stringify(d.sales_info), "\n   items:", JSON.stringify(d.items_info)?.slice(0, 400), "\n   ship:", JSON.stringify(d.shipping_info)?.slice(0, 300));
      }
      if (d.sales_info) comSales++;
    }
    await sleep(1200);
  }
  console.log(`\nsub_types: ${[...seen].join(", ")} | linhas com sales_info: ${comSales}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
