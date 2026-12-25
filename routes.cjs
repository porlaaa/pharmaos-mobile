// Reviewed method/path pairs only. New server operations need explicit opt-in.
const { paths } = require("../backend/openapi.json");
const routes = new Set();
for (const [method, names] of Object.entries(require("./routes.json"))) {
  for (const name of names) {
    if (!paths["/api/v1/" + name]?.[method.toLowerCase()])
      throw Error("Unknown API operation " + method + " " + name);
    routes.add(method + " " + name);
  }
}
module.exports = routes;
