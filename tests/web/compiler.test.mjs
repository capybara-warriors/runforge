import assert from "node:assert/strict";
import { test } from "node:test";
import { CompileError, blob, compileFile, compileProgram } from "../../web/js/hub/compiler.js";

test("a program compiles to MPY v6 bytecode", async () => {
  const mpy = await compileFile("from pybricks.tools import wait\nwait(10)\nprint('hi')\n");
  assert.equal(mpy[0], "M".charCodeAt(0));
  assert.equal(mpy[1], 6);
});

test("a syntax error says which line", async () => {
  await assert.rejects(compileFile("x = (\n"), (e) => e instanceof CompileError && /line 1|line 2/.test(e.message));
});

test("compiling twice works (one fresh compiler per call)", async () => {
  const a = await compileFile("a = 1\n");
  const b = await compileFile("a = 1\n");
  assert.deepEqual(a, b);
});

test("the blob is size, name, bytes", async () => {
  const mpy = await compileFile("a = 1\n", "__main__.py");
  const out = await compileProgram("a = 1\n");
  assert.equal(new DataView(out.buffer).getUint32(0, true), mpy.length);
  assert.equal(new TextDecoder().decode(out.slice(4, 13)), "__main__\0");
  assert.deepEqual(out.slice(13), mpy);
  assert.equal(blob([["a", mpy], ["b", mpy]]).length, 2 * (4 + 2 + mpy.length));
});
