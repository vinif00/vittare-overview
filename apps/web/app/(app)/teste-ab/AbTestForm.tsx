"use client";
import { useMemo, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { criarTesteAb } from "./actions";

export interface AbFormSku {
  seller_sku: string;
  title: string | null;
  my_price: number | null;
}

const input = "mt-1 w-full rounded-full border border-line px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/40";

function br(v: number | null) {
  return v == null ? "" : v.toFixed(2).replace(".", ",");
}

export function AbTestForm({ skus, workerConfigured }: { skus: AbFormSku[]; workerConfigured: boolean }) {
  const [sku, setSku] = useState(skus[0]?.seller_sku ?? "");
  const atual = useMemo(() => skus.find((s) => s.seller_sku === sku)?.my_price ?? null, [skus, sku]);
  const [priceA, setPriceA] = useState(br(skus[0]?.my_price ?? null));

  return (
    <form action={criarTesteAb} className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
      <label className="text-sm lg:col-span-2">
        Produto
        <select
          name="seller_sku"
          required
          value={sku}
          onChange={(e) => {
            const next = e.target.value;
            setSku(next);
            setPriceA(br(skus.find((s) => s.seller_sku === next)?.my_price ?? null));
          }}
          className={`${input} rounded-full`}
        >
          {skus.map((s) => (
            <option key={s.seller_sku} value={s.seller_sku}>
              {s.seller_sku}{s.title ? ` · ${s.title.length > 42 ? `${s.title.slice(0, 42)}…` : s.title}` : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        Duração (dias)
        <input name="duration_days" type="number" min={2} max={60} defaultValue={4} required className={input} />
      </label>
      <label className="text-sm">
        Preço A
        <input name="price_a" inputMode="decimal" required value={priceA} onChange={(e) => setPriceA(e.target.value)} className={input} />
      </label>
      <label className="text-sm">
        Preço B
        <input name="price_b" inputMode="decimal" required placeholder={atual != null ? br(atual) : "0,00"} className={input} />
      </label>
      <label className="text-sm md:col-span-2 lg:col-span-4">
        Nota (opcional)
        <input name="note" maxLength={200} placeholder="Ex.: 10% abaixo vs preço atual" className={input} />
      </label>
      <div className="flex items-end">
        <SubmitButton
          disabled={!workerConfigured || skus.length === 0}
          pendingText="Criando…"
          doneText="criado"
          className="w-full rounded-full bg-ink text-bg px-4 py-2 text-sm font-medium"
        >
          Criar teste
        </SubmitButton>
      </div>
    </form>
  );
}
