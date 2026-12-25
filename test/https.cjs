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
    const call = (path, method = "GET", body) =>
      new Promise((resolve, reject) => {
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
        req.end(JSON.stringify(body));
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
