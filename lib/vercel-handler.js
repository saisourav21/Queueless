const { Readable } = require("stream");
const { handler } = require("../server");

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
    return handler(incoming, res);
  }
  return handler(req, res);
};
