import crypto from 'crypto';

const GENERAL = 'Something went wrong on our server.';

// Errors that need their own words, found by err.code or err.type
const KNOWN = {
  P2000: [400, 'One of the texts is too long. Please make it shorter.'],
  P2002: [409, 'This URL slug or unique value is already taken. Please choose a different one.'],
  P2003: [400, 'This is linked to something that no longer exists, or is still in use.'],
  P2025: [404, 'This item no longer exists.'],
  LIMIT_FILE_SIZE: [413, 'This file is too large.'],
  'entity.too.large': [413, 'This is too large to send.'],
  'entity.parse.failed': [400, 'The request could not be read.'],
};

// An id no row can have, such as /blogs/abc (NaN) or /blogs/9999999999999999999. Prisma has no code for these,
// and any other query it refuses is our own mistake and stays a 500.
const NO_SUCH_ID = /where: \{\s*\+\s+id: Int\b|Unable to fit value \S+ into a 64-bit signed integer for field `id`/;

function answerFor(err) {
  const known = KNOWN[err.code] || KNOWN[err.type];
  if (known) return known;
  if (err.name === 'PrismaClientValidationError' && NO_SUCH_ID.test(err.message)) return [404, 'This was not found.'];
  if (err.name === 'MulterError') return [400, err.message];
  const status = [err.status, err.statusCode].find((s) => Number.isInteger(s) && s >= 400 && s <= 599);
  if (!status) return [500, GENERAL];
  // expose: false marks messages that must not go out (Express's file errors name server folders)
  if (err.expose !== false) return [status, err.message];
  if (status === 404) return [404, 'This was not found.'];
  return [status, status < 500 ? 'The request could not be handled.' : GENERAL];
}

const globalErrorHandler = (err, req, res, next) => {
  const [status, message] = answerFor(err);
  let ref;
  if (status < 500) {
    console.error(`${status} ${req.method} ${req.originalUrl}: ${err.message}`);
  } else {
    // The visitor gets only the ref; the details stay in the log next to it
    ref = crypto.randomBytes(3).toString('hex').toUpperCase();
    console.error(new Date().toISOString(), `[${ref}]`, req.method, req.originalUrl, err);
    req.app?.locals.onServerError?.(err, req, ref); // not awaited: the answer never waits for the database
  }
  // Half an answer is already out, so Express has to cut the connection
  if (res.headersSent) return next(err);

  return res.status(status).json({ status: 'error', code: status, message, ref });
};

export default globalErrorHandler;
