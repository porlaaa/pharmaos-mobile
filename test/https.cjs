const assert = require("node:assert/strict");
const { once } = require("node:events");
const https = require("node:https");
const { randomBytes, randomUUID } = require("node:crypto");
const { createProxy } = require("../demo-https.cjs");
const { local } = require("../../backend/scripts/local.cjs");
const { buildApp } = require("../../backend/dist/app.js");
async function verify() {
  process.env.NODE_ENV = "test";
  const password = randomBytes(18).toString("hex");
  const host = "127.0.0.1";
  const env = await local(password);
  let app, proxy;
  try {
    ({ app } = await buildApp(env.db));
    await app.listen(0, host);
    proxy = createProxy(host, app.getHttpServer().address().port);
    proxy.server.listen(8443, host);
    await once(proxy.server, "listening");
    const { org_id, id } = (
      await env.owner.query("select org_id,id from branches where code=$1", [
        "B1",
      ])
    ).rows[0];
    let token;
    const call = (path, method = "GET", body, framing) =>
      new Promise((resolve, reject) => {
        const text = typeof body === "string" ? body : JSON.stringify(body);
        const req = https.request(
          {
            host,
            port: 8443,
            path: "/api/v1/" + path,
            method,
            ca: proxy.ca,
            headers: {
              "content-type": "application/json",
              "X-Branch-Id": id,
              "Idempotency-Key": randomUUID(),
              // Phones always send this. Node leaves it out of a GET or a DELETE.
              ...(text && (framing ?? { "Content-Length": Buffer.byteLength(text) })),
              ...(token ? { Authorization: "Bearer " + token } : {}),
            },
          },
          (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                data: text ? JSON.parse(text) : null,
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(text);
      });
    assert.equal((await call("health/ready")).status, 200);
    const login = await call("auth/login", "POST", {
      org_id,
      subject: "demo-1",
      password,
    });
    assert.equal(login.status, 201);
    token = login.data.access_token;
    const workspace = await call("workspace");
    assert.equal(workspace.status, 200);
    assert.equal((await call("admin/employees")).status, 200);
    const barcode = "4066447835229";
    const lookup = await call("products/scan?type=ean13&barcode=" + barcode);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.found, false);
    const category = (await call("categories")).data[0];
    const registered = await call("products/scan-register", "POST", {
      name: "Mivolis Narbenpflege",
      sku: "TLS-MIVOLIS",
      base_unit: "tube",
      category_id: category.id,
      barcode,
      type: "ean13",
    });
    assert.equal(registered.status, 201);
    assert.equal(
      (await call("products/scan?type=ean13&barcode=" + barcode)).data.product
        .id,
      registered.data.id,
    );
    assert.equal(
      (await call("products/recognize", "POST", { photos: [] })).status,
      400,
    );
    console.log(
      "PASS HTTPS smart scan, registration and recognition route validation",
    );
    assert.equal(
      (
        await call(
          "inventory/balances?warehouse_id=" + workspace.data.warehouses[0].id,
        )
      ).status,
      200,
    );
    assert.equal((await call("pos/sales", "GET")).status, 200);
    assert.equal((await call("pos/sales", "POST", {})).status, 404);
    assert.equal((await call("pos/suspend", "POST", {})).status, 404);
    assert.equal(
      (await call("customer-groups", "POST", { name: "MOBILE-TLS" })).status,
      201,
    );
    const arrived = [];
    app.getHttpServer().on("request", ({ method, url }) => arrived.push(method + " " + url));
    const archived = await call("products", "DELETE", { id: registered.data.id });
    assert.deepEqual([archived.status, archived.data.id], [200, registered.data.id]);
    // Whatever a body looks like, it stays the body of its own request.
    const body = "POST /api/v1/pos/suspend HTTP/1.1\r\nHost: local\r\nContent-Length: 0\r\n\r\n";
    await call("health/ready", "GET", body);
    await call("health/ready", "GET", body, { "Transfer-Encoding": "chunked" });
    assert.equal((await call("health/ready")).data.status, "ready");
    assert.deepEqual(arrived, ["DELETE /api/v1/products", ...Array(3).fill("GET /api/v1/health/ready")]);
    console.log("PASS HTTPS archives a product, and a body stays with its request");
    console.log(
      "PASS HTTPS 8443 loopback, trusted CA, workspace, admin, inventory, sales history, create customer group, retail denied",
    );
  } finally {
    proxy?.server.close();
    proxy?.server.closeAllConnections();
    await app?.close();
    await env.close();
  }
}
verify().catch((e) => {
  console.error(e.code || "TLS failure", e.actual, e.expected);
  process.exitCode = 1;
});
