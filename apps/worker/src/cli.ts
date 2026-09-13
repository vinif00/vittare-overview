/** Uso: npm run sync -- <job|all>   ex.: npm run sync -- orders */
import { JOBS, runFullSync, runJobSafe, type JobName } from "./jobs/index.js";
import { flushRefresh } from "./lib/syncRun.js";
const arg = process.argv[2] ?? "all";
if (arg === "all") await runFullSync();
else if (arg in JOBS) await runJobSafe(arg as JobName);
else { console.error(`job inválido. opções: all, ${Object.keys(JOBS).join(", ")}`); process.exit(1); }
// No worker o refresh é agregado por tempo e roda em background; aqui o processo morreria antes
// do timer disparar, então força agora e espera terminar.
await flushRefresh();
process.exit(0);
