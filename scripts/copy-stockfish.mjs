import { mkdir, copyFile } from "node:fs/promises";
import { join } from "node:path";
const source = join(process.cwd(), "node_modules", "stockfish", "bin");
const target = join(process.cwd(), "public", "engine");
await mkdir(target, { recursive: true });
for (const file of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
  await copyFile(join(source, file), join(target, file));
}
console.log("Copied Stockfish 19 lite single-threaded WASM engine.");
