const assert=require("node:assert/strict");
const {createScanGate,symbology}=require("../scanGate.ts");
const gate=createScanGate();
assert.equal(gate.accept("4066447835229",100),true);
assert.equal(gate.accept("4066447835229",150),false);
assert.equal(gate.accept("012345678905",160),true);
assert.equal(gate.accept("4066447835229",170),false);
assert.equal(gate.accept("4066447835229",2200),true);
assert.equal(gate.accept("4066447835229",5000),false);
gate.reset();
assert.equal(gate.accept("4066447835229",5001),true);
// A failed lookup lets the same label be tried again, but not on every frame.
gate.release(5500);
assert.equal(gate.accept("4066447835229",5600),false);
assert.equal(gate.accept("4066447835229",7500),true);
assert.equal(symbology("012345678905","ean13"),"upc_a");
assert.equal(symbology("4066447835229","ean13"),"ean13");
assert.equal(symbology("012345678905","code128"),"code128");
console.log("PASS camera event gate: identical and alternating duplicate suppression, reset, retry after failure and iOS UPC-A type");
