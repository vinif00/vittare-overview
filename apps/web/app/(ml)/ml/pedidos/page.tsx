import { getMlOrders } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { SortableTable } from "@/components/SortableTable";
import { money, n, dayFull } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const statusLabel: Record<string, string> = {
  paid: "Pago", confirmed: "Confirmado", cancelled: "Cancelado", payment_required: "Aguardando pagamento",
  payment_in_process: "Pagamento em análise", invalid: "Inválido",
};

export default async function MlOrdersPage() {
  const rows = await getMlOrders(150);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Pedidos · Mercado Livre</h1>
      {rows.length === 0 ? <Empty title="Nenhum pedido sincronizado" /> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr>
              <th>Data</th><th>Pedido</th><th>Comprador</th><th>Status</th>
              <th className="r">Total</th><th className="r">Frete comprador</th><th className="r">Frete vendedor</th><th>Tags</th>
            </tr></thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.order_id}>
                  <td data-sort={sortValue(o.date_created)}>{dayFull(o.date_created)}</td>
                  <td className="text-muted" data-sort={sortValue(o.order_id)}>
                    <a href={`https://www.mercadolivre.com.br/vendas/${o.order_id}/detalhe`} target="_blank" rel="noreferrer" className="hover:underline">
                      {o.order_id}
                    </a>
                    {o.pack_id && <span className="text-faint" title="carrinho"> · pack</span>}
                  </td>
                  <td className="text-muted" data-sort={sortValue(o.buyer_nickname)}>{o.buyer_nickname ?? "—"}</td>
                  <td className={o.status === "cancelled" ? "text-neg" : ""} data-sort={sortValue(statusLabel[o.status] ?? o.status)}>{statusLabel[o.status] ?? o.status}</td>
                  <td className="r" data-sort={sortValue(o.paid_amount ?? o.total_amount)}>{money(o.paid_amount ?? o.total_amount, true)}</td>
                  <td className="r text-muted" data-sort={sortValue(o.shipping_cost_buyer)}>{money(o.shipping_cost_buyer, true)}</td>
                  <td className="r text-muted" data-sort={sortValue(o.shipping_cost_seller)}>{money(o.shipping_cost_seller, true)}</td>
                  <td className="text-faint text-xs max-w-[24ch] truncate" data-sort={sortValue((o.tags ?? []).join(", "))}>{(o.tags ?? []).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </section>
      )}
      <p className="text-xs text-faint">{n(rows.length)} pedidos mais recentes. Frete do vendedor vem de /shipments/&#123;id&#125;/costs e, em carrinho, é rateado entre os pedidos do mesmo envio.</p>
    </div>
  );
}
