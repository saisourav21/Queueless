const { Readable } = require("stream");

module.exports = (req, res) => {
  if (req.body !== undefined) {
    const body = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    const incoming = Readable.from([body]);
    Object.assign(incoming, {
      headers: req.headers,
      method: req.method,
      url: req.url,
      socket: req.socket,
    });
    return require("../server").handler(incoming, res);
  }
  return require("../server").handler(req, res);
};
