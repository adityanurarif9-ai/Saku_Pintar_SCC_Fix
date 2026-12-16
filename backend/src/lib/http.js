export const ok = (res, data = null, message = 'Request berhasil', status = 200) =>
  res.status(status).json({ success: true, message, data });
export const fail = (res, message, status = 400, errors = []) =>
  res.status(status).json({ success: false, message, errors });
export const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);