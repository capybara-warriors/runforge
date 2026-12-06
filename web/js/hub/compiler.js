// Compiles MicroPython source to the blob a Pybricks hub runs, with the same compiler
// Pybricks Code uses: mpy-cross (ABI v6) built to WebAssembly, vendored in
// web/vendor/mpy-cross-v6 (MIT, the Pybricks Authors). Works in the browser and in
// Node (the tests compile every generated program with it).

const VENDOR = new URL("../../vendor/mpy-cross-v6/", import.meta.url);
let factory = null; // the Emscripten module factory: one fresh instance per compile
let wasm = null; // the compiler itself, fetched once and handed to every instance

async function loadFactory() {
  if (factory) return factory;
  if (typeof document !== "undefined") {
    // A classic script: it defines a global MpyCross.
    await new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = new URL("mpy-cross-v6.js", VENDOR).href;
      tag.onload = resolve;
      tag.onerror = () => reject(new Error("could not load the compiler"));
      document.head.appendChild(tag);
    });
    factory = globalThis.MpyCross;
    const response = await fetch(new URL("mpy-cross-v6.wasm", VENDOR));
    if (!response.ok) throw new Error("could not load the compiler");
    wasm = new Uint8Array(await response.arrayBuffer());
  } else {
    const { createRequire } = await import("node:module");
    const { readFileSync } = await import("node:fs");
    factory = createRequire(import.meta.url)("../../vendor/mpy-cross-v6/mpy-cross-v6.js");
    wasm = new Uint8Array(readFileSync(new URL("mpy-cross-v6.wasm", VENDOR)));
  }
  return factory;
}

export class CompileError extends Error {
  constructor(lines) {
    super(lines.join("\n") || "the program did not compile");
    this.name = "CompileError";
    this.lines = lines; // mpy-cross's own messages, e.g. a traceback with the line number
  }
}

// One .py file -> .mpy bytes (Uint8Array). Throws CompileError.
export async function compileFile(source, fileName = "main.py") {
  const MpyCross = await loadFactory();
  const result = await new Promise((resolve, reject) => {
    try {
      MpyCross({
        arguments: [fileName],
        inputFileContents: source,
        callback: (status, mpy, out, err) => resolve({ status, mpy, out, err }),
        wasmBinary: wasm,
      });
    } catch (e) {
      reject(e);
    }
  });
  if (result.status !== 0 || !result.mpy) throw new CompileError(result.err || []);
  return new Uint8Array(result.mpy);
}

// The hub's multi-file format: for each module, its size (uint32 little endian), its
// name (zero-terminated) and its .mpy bytes. The first module is the one that runs;
// it is named __main__, as pybricksdev sends it.
export function blob(modules) {
  const encoder = new TextEncoder();
  const parts = [];
  for (const [name, mpy] of modules) {
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, mpy.length, true);
    parts.push(size, encoder.encode(name + "\0"), mpy);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// A one-file program, ready to upload. Throws CompileError.
export async function compileProgram(source) {
  return blob([["__main__", await compileFile(source, "__main__.py")]]);
}
