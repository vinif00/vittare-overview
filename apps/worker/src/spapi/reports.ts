/**
 * Relatórios da SP-API são assíncronos:
 *   1. POST /reports/2021-06-30/reports            → reportId
 *   2. GET  /reports/2021-06-30/reports/{id}        → poll até DONE / CANCELLED / FATAL
 *   3. GET  /reports/2021-06-30/documents/{docId}   → url (S3) + compressionAlgorithm
 *   4. baixar url, descomprimir (GZIP) e parsear (TSV ou JSON conforme o relatório)
 */
import { gunzipSync } from "node:zlib";
import { spRequest, marketplaceId } from "./client.js";
import { sleep } from "../lib/util.js";
import { log } from "../lib/logger.js";

export type ReportType =
  | "GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL"
  | "GET_SALES_AND_TRAFFIC_REPORT"
  | "GET_MERCHANT_LISTINGS_ALL_DATA"
  | "GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA"
  | "GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA"
  | (string & {});

interface CreateReportResponse { reportId: string }
interface GetReportResponse {
  reportId: string;
  processingStatus: "IN_QUEUE" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "FATAL";
  reportDocumentId?: string;
}
interface GetReportDocumentResponse { url: string; compressionAlgorithm?: "GZIP" }

export async function createReport(reportType: ReportType, opts: { dataStartTime?: string; dataEndTime?: string; reportOptions?: Record<string, string> } = {}) {
  const res = await spRequest<CreateReportResponse>({
    op: "createReport",
    method: "POST",
    path: "/reports/2021-06-30/reports",
    body: { reportType, marketplaceIds: [marketplaceId()], ...opts },
  });
  return res.reportId;
}

export async function waitForReport(reportId: string, { intervalMs = 20_000, timeoutMs = 20 * 60_000 } = {}) {
  const start = Date.now();
  for (;;) {
    const r = await spRequest<GetReportResponse>({ op: "getReport", path: `/reports/2021-06-30/reports/${reportId}` });
    if (r.processingStatus === "DONE") return r.reportDocumentId!;
    if (r.processingStatus === "CANCELLED" || r.processingStatus === "FATAL") {
      throw new Error(`Report ${reportId} ${r.processingStatus} (CANCELLED geralmente = sem dados no período)`);
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Report ${reportId} timeout`);
    log.debug({ reportId, status: r.processingStatus }, "report pending");
    await sleep(intervalMs);
  }
}

export async function downloadReportDocument(reportDocumentId: string): Promise<string> {
  const doc = await spRequest<GetReportDocumentResponse>({ op: "getReportDocument", path: `/reports/2021-06-30/documents/${reportDocumentId}` });
  const res = await fetch(doc.url);
  if (!res.ok) throw new Error(`download report doc ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const raw = doc.compressionAlgorithm === "GZIP" ? gunzipSync(buf) : buf;
  // Relatórios flat-file da Amazon vêm em ISO-8859-1 em vários marketplaces; JSON vem em UTF-8.
  // Alguns relatórios (ex.: devoluções FBA) vêm em Latin-1; se a decodificação UTF-8 gerar U+FFFD, refaz em latin1.
  const utf8 = raw.toString("utf8");
  return utf8.includes("�") ? raw.toString("latin1") : utf8;
}

/** Fluxo completo. Retorna o conteúdo textual do relatório. */
export async function fetchReport(reportType: ReportType, opts: Parameters<typeof createReport>[1] = {}): Promise<string> {
  const id = await createReport(reportType, opts);
  log.info({ reportType, id, opts }, "report requested");
  const docId = await waitForReport(id);
  return downloadReportDocument(docId);
}

/** Parse de TSV (flat file) → array de objetos com as colunas do cabeçalho. */
export function parseTsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const header = lines[0].split("\t");
  return lines.slice(1).map((line) => {
    const cols = line.split("\t");
    const row: Record<string, string> = {};
    header.forEach((h, i) => (row[h.trim()] = (cols[i] ?? "").trim()));
    return row;
  });
}
