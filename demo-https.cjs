// Temporary TLS termination for an already running local demo. No persistent keys.
const forge = require("node-forge");
const { pki } = forge;
const http = require("node:http");
const https = require("node:https");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
function validateHost(host) {
  if (
    !require("node:net").isIPv4(host) ||
    !/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(host)
  )
    throw Error("Supply a private LAN IPv4 address");
}
const duration = 4 * 60 * 60 * 1000;
function issue(ip, issuer) {
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01" + crypto.randomBytes(15).toString("hex");
  cert.validity.notBefore = new Date(Date.now() - 300000);
  cert.validity.notAfter = new Date(Date.now() + duration);
  cert.setSubject([
    {
      name: "commonName",
      value: ip || "PharmaOS Demo " + cert.serialNumber.slice(-8),
    },
  ]);
  cert.setIssuer((issuer?.cert ?? cert).subject.attributes);
  cert.setExtensions(
    ip
      ? [
          { name: "basicConstraints", cA: false },
          { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
          { name: "extKeyUsage", serverAuth: true },
          { name: "subjectAltName", altNames: [{ type: 7, ip }] },
          { name: "subjectKeyIdentifier" },
        ]
      : [
          {
            name: "basicConstraints",
            critical: true,
            cA: true,
            pathLenConstraint: 0,
          },
          {
            name: "keyUsage",
            critical: true,
            keyCertSign: true,
            cRLSign: true,
          },
          { name: "subjectKeyIdentifier" },
        ],
  );
  cert.sign(issuer?.key ?? keys.privateKey, forge.md.sha256.create());
  return { cert, key: keys.privateKey };
}
function credentials(host) {
  const root = issue();
  const leaf = issue(host, root);
  return {
    ca: pki.certificateToPem(root.cert),
    cert: pki.certificateToPem(leaf.cert),
    key: pki.privateKeyToPem(leaf.key),
  };
}
const allowed = require("./routes.cjs");
function forward(host, port, req, res) {
  const route = req.url.split("?")[0];
  if (
    req.headers.host !== host + ":8443" ||
    !route.startsWith("/api/v1/") ||
    !allowed.has(req.method + " " + route.slice(8))
  ) {
    res.writeHead(404).end();
    return;
  }
  const headers = {};
  for (const name of [
    "authorization",
    "content-type",
    // These two tell where the body ends. Node adds neither to a GET or a DELETE.
    "content-length",
    "transfer-encoding",
    "x-branch-id",
    "idempotency-key",
  ])
    if (req.headers[name]) headers[name] = req.headers[name];
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port,
      path: req.url,
      method: req.method,
      headers,
      agent: false, // No request shares its connection with another.
      timeout: 18000,
    },
    (reply) => {
      res.writeHead(reply.statusCode, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      reply.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}
function createProxy(host, port = 3000) {
  validateHost(host);
  const { key, cert, ca } = credentials(host);
  const server = https.createServer(
    { key, cert, minVersion: "TLSv1.2" },
    (req, res) => forward(host, port, req, res),
  );
  return { server, ca };
}
module.exports = { createProxy };
async function main() {
  const host = process.argv[2];
  validateHost(host);
  const status = await fetch("http://127.0.0.1:3000/api/v1/health/ready");
  if ((await status.json()).status !== "ready")
    throw Error("Local demo unavailable");
  const { server, ca } = createProxy(host);
  const root = new crypto.X509Certificate(ca);
  server.listen(8443, host, () => {
    const folder = fs.mkdtempSync(
      path.join(require("node:os").tmpdir(), "pharma-demo-"),
    );
    const file = path.join(folder, "PharmaOS-Demo.cer");
    fs.writeFileSync(file, root.raw, { flag: "wx" });
    console.log(file, root.subject, root.fingerprint256, root.validTo);
    setTimeout(() => {
      server.close();
      server.closeAllConnections();
    }, duration);
  });
}
if (require.main === module)
  main().catch(() => {
    console.error("Check local demo on port 3000");
    process.exitCode = 1;
  });
