import { getRecentOrders } from "@/lib/queries";
import { Empty } from "@/components/Empty";
import { SortableTable } from "@/components/SortableTable";
import { money, dayFull } from "@/lib/format";
import { sortValue } from "@/lib/sort";

export default async function OrdersPage() {
  const rows = await getRecentOrders(200);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Pedidos recentes</h1>
      {rows.length === 0 ? <Empty title="Nenhum pedido sincronizado" /> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th>Pedido</th><th>Data</th><th>Status</th><th>Canal</th><th>UF</th><th className="r">Total</th></tr></thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.amazon_order_id}>
                  <td className="font-mono text-xs" data-sort={sortValue(o.amazon_order_id)}>{o.amazon_order_id}</td>
                  <td data-sort={sortValue(o.purchase_date)}>{dayFull(o.purchase_date)}</td>
                  <td data-sort={sortValue(o.status)}>{o.status}</td>
                  <td data-sort={sortValue(o.fulfillment_channel)}>{o.fulfillment_channel === "AFN" ? "FBA" : o.fulfillment_channel === "MFN" ? "FBM" : "—"}</td>
                  <td data-sort={sortValue(o.buyer_state)}>{o.buyer_state ?? "—"}</td>
                  <td className="r" data-sort={sortValue(o.total_amount)}>{money(o.total_amount, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </section>
      )}
    </div>
  );
}
