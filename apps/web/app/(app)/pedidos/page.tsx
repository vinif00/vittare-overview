import { getRecentOrders } from "@/lib/queries";
import { Empty } from "@/components/Empty";
import { money, dayFull } from "@/lib/format";

export default async function OrdersPage() {
  const rows = await getRecentOrders(200);
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Pedidos recentes</h1>
      {rows.length === 0 ? <Empty title="Nenhum pedido sincronizado" /> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <table className="data">
            <thead><tr><th>Pedido</th><th>Data</th><th>Status</th><th>Canal</th><th>UF</th><th className="r">Total</th></tr></thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.amazon_order_id}>
                  <td className="font-mono text-xs">{o.amazon_order_id}</td>
                  <td>{dayFull(o.purchase_date)}</td>
                  <td>{o.status}</td>
                  <td>{o.fulfillment_channel === "AFN" ? "FBA" : o.fulfillment_channel === "MFN" ? "FBM" : "—"}</td>
                  <td>{o.buyer_state ?? "—"}</td>
                  <td className="r">{money(o.total_amount, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
