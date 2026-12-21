import {readFileSync} from "node:fs";
import {archiveBenchmark} from "../src/lib/learning/archive-benchmark";
const args=process.argv.slice(2);
const start=args.find(a=>a.startsWith("--start="))?.slice(8)??"2024-07-01";
const end=args.find(a=>a.startsWith("--end="))?.slice(6)??"2025-07-01";
const paths=args.filter(a=>!a.startsWith("--"));
if(!paths.length)throw Error("Usage: bun run scripts/archive-benchmark.ts [--start=YYYY-MM-DD --end=YYYY-MM-DD] <league-json> ...");
const inputs=paths.map(path=>({code:path.split(/[\\/]/).at(-1)!.replace(/\.json$/,""),data:JSON.parse(readFileSync(path,"utf8"))}));
console.log(JSON.stringify(archiveBenchmark(inputs,start,end),null,2));
