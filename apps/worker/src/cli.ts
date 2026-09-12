/** Uso: npm run sync -- <job|all>   ex.: npm run sync -- orders */
import { JOBS, runFullSync, runJobSafe, type JobName } from "./jobs/index.js";
const arg = process.argv[2] ?? "all";
if (arg === "all") await runFullSync();
else if (arg in JOBS) await runJobSafe(arg as JobName);
else { console.error(`job inválido. opções: all, ${Object.keys(JOBS).join(", ")}`); process.exit(1); }
process.exit(0);
