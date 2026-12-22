"use client";

import { useState } from "react";
import { money, pct } from "@/lib/format";

const tone = (v: number | null | undefined) =>
  v == null ? "text-muted" : v < 0 ? "text-neg" : v < 0.08 ? "text-warn" : "text-pos";

interface RecompraSimuladorProps {
  currentCost: number | null;
  myPrice: number | null;
  buyboxPrice?: number | null;
  commissionPct: number;
  fixedFee?: number;
  taxPct: number;
  label?: string;
}

export function RecompraSimulador({
  currentCost,
  myPrice,
  buyboxPrice,
  commissionPct,
  fixedFee = 0,
  taxPct,
  label,
}: RecompraSimuladorProps) {
  const [inputVal, setInputVal] = useState<string>("");

  // Se o usuário digitou, usa o novo custo; senão usa o custo atual de referência
  const parsedInput = inputVal.trim()
    ? Number(inputVal.replace(/\./g, "").replace(",", "."))
    : null;
  const cost = parsedInput != null && Number.isFinite(parsedInput) ? parsedInput : currentCost;

  const pBb = buyboxPrice ?? myPrice;
  const pMy = myPrice;

  // Margem na Buy Box: P_bb * (1 - comissao - imposto) - fixas - custo
  const marginBb =
    pBb != null && cost != null
      ? pBb * (1 - commissionPct - taxPct) - fixedFee - cost
      : null;
  const marginPctBb = pBb != null && marginBb != null && pBb > 0 ? marginBb / pBb : null;

  // Margem no Meu Preço: P_my * (1 - comissao - imposto) - fixas - custo
  const marginMy =
    pMy != null && cost != null
      ? pMy * (1 - commissionPct - taxPct) - fixedFee - cost
      : null;
  const marginPctMy = pMy != null && marginMy != null && pMy > 0 ? marginMy / pMy : null;

  const hasSimulacao = parsedInput != null;
  const precoDiferente =
    pBb != null && pMy != null && Math.abs(pBb - pMy) >= 0.05;

  return (
    <div className="flex flex-col gap-1 min-w-[10.5rem] py-0.5">
      {/* Campo de entrada de custo */}
      <div className="flex items-center gap-1">
        <span className="text-[11px] text-muted font-medium">R$</span>
        <input
          type="text"
          inputMode="decimal"
          placeholder={currentCost ? currentCost.toFixed(2).replace(".", ",") : "novo custo"}
          value={inputVal}
          onChange={(e) => setInputVal(e.target.value)}
          className={`w-20 rounded border px-1.5 py-0.5 text-right text-xs focus:outline-none ${
            hasSimulacao
              ? "border-accent bg-accent-soft/20 font-medium text-ink"
              : "border-line bg-bg text-muted focus:border-accent"
          }`}
          title="Digite um novo custo do fornecedor para simular a margem de recompra"
        />
        {hasSimulacao && (
          <button
            type="button"
            onClick={() => setInputVal("")}
            className="text-xs text-faint hover:text-ink px-1 rounded hover:bg-bg transition-colors"
            title="Limpar simulação e voltar ao custo atual"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>

      {/* Resultados da simulação */}
      {cost != null ? (
        <div className="text-[11px] leading-tight space-y-0.5">
          {/* Margem na Buy Box / No anúncio */}
          <div className="flex items-center justify-between gap-1">
            <span className="text-muted text-[10px]" title={pBb ? `No preço (${money(pBb, true)})` : ""}>
              {label ?? (buyboxPrice ? "Na Buy Box:" : "No anúncio:")}
            </span>
            <span className={`font-medium ${tone(marginPctBb)}`}>
              {money(marginBb, true)} ({pct(marginPctBb, 1)})
            </span>
          </div>

          {/* Margem no Meu Preço (se diferir da Buy Box) */}
          {precoDiferente && (
            <div className="flex items-center justify-between gap-1">
              <span className="text-muted text-[10px]" title={pMy ? `No seu preço atual (${money(pMy, true)})` : ""}>
                No meu preço:
              </span>
              <span className={`font-medium ${tone(marginPctMy)}`}>
                {money(marginMy, true)} ({pct(marginPctMy, 1)})
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="text-[10px] text-warn">Sem custo cadastrado</div>
      )}
    </div>
  );
}
