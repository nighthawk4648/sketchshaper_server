import { describe, it, beforeEach, afterEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { format } from 'node:util';
import express from 'express';
import multer from 'multer';
import catchError from './catchError.mjs';
import globalErrorHandler from './globalErrorHandler.mjs';
import { prisma } from '../../db/prisma.mjs';

const GENERAL = 'Something went wrong on our server.';

// Runs the handler once against a stand-in response
const run = (props, { headersSent = false } = {}) => {
  const err = props instanceof Error ? props : Object.assign(new Error('raw details'), props);
  const out = { err };
  const res = {
    headersSent,
    status(code) {
      out.status = code;
      return this;
    },
    json(data) {
      out.body = data;
      return this;
    },
  };
  globalErrorHandler(err, { method: 'POST', originalUrl: '/api/x' }, res, (e) => (out.next = e));
  return out;
};

describe('globalErrorHandler', () => {
  let logged;
  beforeEach(() => (logged = mock.method(console, 'error', () => {})));
  afterEach(() => mock.restoreAll());
  after(() => prisma.$disconnect());

  it('says it plainly when a text is longer than its column (P2000)', () => {
    const { status, body } = run({ code: 'P2000' });
    assert.equal(status, 400);
    assert.match(body.message, /too long/);
  });

  it('handles Prisma unique constraint collision (P2002) with 409 status', () => {
    let capturedStatus = null;
    let capturedJson = null;

    const res = {
      status(code) {
        capturedStatus = code;
        return this;
      },
      json(data) {
        capturedJson = data;
        return this;
      },
    };

    const prismaError = new Error('Unique constraint failed on the fields: (`slug`)');
    prismaError.code = 'P2002';

    globalErrorHandler(prismaError, {}, res, () => {});

    assert.equal(capturedStatus, 409);
    assert.equal(capturedJson.status, 'error');
    assert.equal(capturedJson.code, 409);
    assert.equal(
      capturedJson.message,
      'This URL slug or unique value is already taken. Please choose a different one.'
    );
  });

  it('handles standard 400 Bad Request error correctly', () => {
    let capturedStatus = null;
    let capturedJson = null;

    const res = {
      status(code) {
        capturedStatus = code;
        return this;
      },
      json(data) {
        capturedJson = data;
        return this;
      },
    };

    const badRequest = new Error('A valid URL slug with at least one letter or number is required.');
    badRequest.status = 400;

    globalErrorHandler(badRequest, {}, res, () => {});

    assert.equal(capturedStatus, 400);
    assert.equal(capturedJson.code, 400);
    assert.equal(
      capturedJson.message,
      'A valid URL slug with at least one letter or number is required.'
    );
  });

  it('defaults unhandled errors to 500 status', () => {
    let capturedStatus = null;
    let capturedJson = null;

    const res = {
      status(code) {
        capturedStatus = code;
        return this;
      },
      json(data) {
        capturedJson = data;
        return this;
      },
    };

    const randomError = new Error('Unexpected database failure');

    globalErrorHandler(randomError, {}, res, () => {});

    assert.equal(capturedStatus, 500);
    assert.equal(capturedJson.code, 500);
    assert.equal(capturedJson.message, GENERAL);
    assert.match(capturedJson.ref, /^[0-9A-F]{6}$/);
  });

  it('gives known errors their own words, also when they carry a status', () => {
    const cases = [
      [{ code: 'P2003' }, 400, 'This is linked to something that no longer exists, or is still in use.'],
      [{ code: 'P2025' }, 404, 'This item no longer exists.'],
      [{ code: 'LIMIT_FILE_SIZE', name: 'MulterError' }, 413, 'This file is too large.'],
      [{ type: 'entity.too.large', status: 413, expose: true }, 413, 'This is too large to send.'],
      [{ type: 'entity.parse.failed', status: 400, expose: true }, 400, 'The request could not be read.'],
    ];
    for (const [props, status, message] of cases) {
      const out = run(props);
      assert.deepEqual([out.status, out.body.code, out.body.message], [status, status, message]);
    }
  });

  it('answers 404 for an id no row can have, and 500 for any other query Prisma refuses', async () => {
    // Prisma's own errors, so a change in their wording is noticed. None of these queries reaches the database.
    const answerTo = async (query) => {
      const out = run(await query().then(() => assert.fail('the query should be refused'), (err) => err));
      return [out.status, out.body.message];
    };
    for (const query of [
      () => prisma.blog.findUnique({ where: { id: parseInt('9999999999999999999') } }),
      () => prisma.blog.findUnique({ where: { id: parseInt('abc') } }),
      () => prisma.category.delete({ where: { id: NaN } }),
      () => prisma.page.update({ where: { id: NaN }, data: {} }),
    ]) {
      assert.deepEqual(await answerTo(query), [404, 'This was not found.'], String(query));
    }
    for (const query of [
      () => prisma.blog.findMany({ where: { nope: 1 } }),
      () => prisma.blog.findUnique({ where: { id: undefined } }),
      () => prisma.blog.findUnique({ where: { id: 'abc' } }),
      () => prisma.blog.findMany({ skip: NaN }),
      () => prisma.blog.create({ data: {} }),
      () => prisma.subCategory.create({ data: { name: 'x', short_description: 'x', category_id: 1e19 } }),
    ]) {
      assert.deepEqual(await answerTo(query), [500, GENERAL], String(query));
    }
  });

  it('keeps the words of other upload errors, with a 400', () => {
    const err = new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'photo');
    const out = run(err);
    assert.deepEqual([out.status, out.body.message], [400, err.message]);
  });

  it('uses a status from 400 to 599 with its message, from status or statusCode', () => {
    for (const [props, status] of [[{ status: 403 }, 403], [{ statusCode: 404 }, 404], [{ status: 502 }, 502], [{ status: 599 }, 599]]) {
      const out = run(props);
      assert.deepEqual([out.status, out.body.message], [status, 'raw details']);
      assert.equal(Boolean(out.body.ref), status >= 500, `ref for ${status}`);
    }
  });

  it('hides messages that are marked as not for the visitor', () => {
    const cases = [[404, 'This was not found.'], [403, 'The request could not be handled.'], [500, GENERAL]];
    for (const [status, message] of cases) {
      const out = run({ status, expose: false });
      assert.deepEqual([out.status, out.body.message], [status, message]);
    }
  });

  it('treats any other status as a server error', () => {
    for (const status of [200, 399, 600, '400', 400.5]) {
      const out = run({ status });
      assert.deepEqual([out.status, out.body.message], [500, GENERAL]);
    }
  });

  it('logs one line below 500, and the whole error with time and ref from 500 up', () => {
    run({ status: 400 });
    assert.deepEqual(logged.mock.calls[0].arguments, ['400 POST /api/x: raw details']);

    const out = run({});
    assert.equal(logged.mock.callCount(), 2);
    const [time, ...rest] = logged.mock.calls[1].arguments;
    assert.equal(new Date(time).toISOString(), time);
    assert.deepEqual(rest, [`[${out.body.ref}]`, 'POST', '/api/x', out.err]);
  });

  it('leaves an answer that has already started to Express', () => {
    const out = run({}, { headersSent: true });
    assert.equal(out.next, out.err);
    assert.equal(out.status, undefined);
    assert.equal(logged.mock.callCount(), 1);
  });

  it('in a real app: nothing technical is answered, and the log has it next to the same ref', async () => {
    const app = express();
    app.use(express.json({ limit: '100b' }));
    app.get('/boom', catchError(async () => {
      throw new Error('connect ECONNREFUSED /var/lib/mysql.sock');
    }));
    app.get('/file', (req, res) => res.sendFile('/nowhere/private/picture.png'));
    app.post('/body', (req, res) => res.json(req.body));
    app.use(globalErrorHandler);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const send = (body) => fetch(`${base}/body`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    try {
      const res = await fetch(`${base}/boom`);
      const text = await res.text();
      assert.equal(res.status, 500);
      assert.ok(!text.includes('ECONNREFUSED') && !text.includes('mysql'));
      const { ref, message } = JSON.parse(text);
      assert.equal(message, GENERAL);
      assert.equal(logged.mock.callCount(), 1, 'logged once, not also by catchError');
      const line = format(...logged.mock.calls[0].arguments);
      assert.ok(line.includes(`[${ref}]`) && line.includes('GET /boom') && line.includes('ECONNREFUSED'), line);

      const file = await fetch(`${base}/file`);
      assert.equal(file.status, 404);
      assert.deepEqual(await file.json(), { status: 'error', code: 404, message: 'This was not found.' });

      assert.deepEqual(await (await send('{ broken')).json(), { status: 'error', code: 400, message: 'The request could not be read.' });
      const big = await send(JSON.stringify({ a: 'x'.repeat(200) }));
      assert.deepEqual(await big.json(), { status: 'error', code: 413, message: 'This is too large to send.' });
    } finally {
      server.close();
    }
  });
});

