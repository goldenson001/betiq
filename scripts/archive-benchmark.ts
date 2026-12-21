import {readFileSync} from "node:fs";
import {archiveBenchmark} from "../src/lib/learning/archive-benchmark";
const paths=process.argv.slice(2);
if(!paths.length)throw Error("Usage: bun run scripts/archive-benchmark.ts <league-json> ...");
const inputs=paths.map(path=>({code:path.split(/[\\/]/).at(-1)!.replace(/\.json$/,""),data:JSON.parse(readFileSync(path,"utf8"))}));
console.log(JSON.stringify(archiveBenchmark(inputs),null,2));
