import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { sendHubspotSubmission } from '../utils/server/formSubmissions.mjs';

const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: 'red' } }).png().toBuffer();
const photo = new File([bytes], 'private-customer-filename.png', { type: 'image/png' });
const payload = {
  portalID: '123456', hubspotFormID: '12345678-abcd-1234-abcd-123456789abc',
  hubspotFileField: 'junk_photo',
  hubspotFormObject: [{ name: 'email', value: 'private-customer@example.com' }],
};
const signedUrl = 'https://example.hubspotusercontent.com/private.png?signature=secret-signature';
const resized = await sharp(bytes).resize(2, 2).png().toBuffer();
const jpeg = await sharp(bytes).jpeg().toBuffer();

const cases = [
  { name: 'HTTP rejection', response: () => new Response('private response', { status: 403, headers: { 'content-type': 'text/html' } }), reason: 'download_http_error', stage: 'download', status: 403 },
  { name: 'HTML instead of photo', response: () => new Response('private response', { headers: { 'content-type': 'text/html' } }), reason: 'content_type_mismatch', stage: 'download', status: 200 },
  { name: 'changed dimensions', response: () => new Response(resized, { headers: { 'content-type': 'image/png' } }), reason: 'dimensions_mismatch', stage: 'compare_metadata', status: 200 },
  { name: 'changed format', response: () => new Response(jpeg, { headers: { 'content-type': 'image/png' } }), reason: 'format_mismatch', stage: 'compare_metadata', status: 200 },
  { name: 'corrupt photo', response: () => new Response('private response', { headers: { 'content-type': 'image/png' } }), reason: 'stage_failed', stage: 'downloaded_metadata', status: 200 },
  { name: 'network failure', response: () => { throw new Error(`network error ${signedUrl}`); }, reason: 'stage_failed', stage: 'download' },
  { name: 'incomplete response body', response: () => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), arrayBuffer: async () => { throw new Error(`body error ${signedUrl}`); } }), reason: 'stage_failed', stage: 'download_body', status: 200 },
];

for (const scenario of cases) {
  test(`photo diagnostics identify ${scenario.name} without leaking customer data`, async t => {
    process.env.HUBSPOT_API_KEY = 'private-test-token';
    const logger = t.mock.method(console, 'error', () => {});
    let calls = 0;
    await assert.rejects(sendHubspotSubmission(payload, photo, async () => {
      calls++;
      if (calls === 1) return Response.json({ id: '112233' }, { status: 201 });
      if (calls === 2) return Response.json({ url: signedUrl });
      return scenario.response();
    }), error => error.status === 502 && error.message === 'Your photo could not be attached. Please try again.');
    assert.equal(calls, 3, 'do not submit the quote after failed verification');
    assert.equal(logger.mock.calls.length, 1);
    const [label, json] = logger.mock.calls[0].arguments;
    assert.equal(label, '[hubspot-photo-verification]');
    const diagnostic = JSON.parse(json);
    assert.equal(diagnostic.reason, scenario.reason);
    assert.equal(diagnostic.stage, scenario.stage);
    assert.equal(diagnostic.downloadStatus, scenario.status);
    assert.equal(diagnostic.uploadStatus, 201);
    assert.equal(diagnostic.signedUrlStatus, 200);
    assert.match(diagnostic.diagnosticId, /^[a-f\d-]{36}$/);
    if (scenario.reason === 'dimensions_mismatch') {
      assert.deepEqual(diagnostic.original, { format: 'png', width: 4, height: 3, orientation: null });
      assert.deepEqual(diagnostic.downloaded, { format: 'png', width: 2, height: 2, orientation: null });
    }
    for (const secret of ['private-', 'secret-signature', '112233', '123456', 'https://', 'network error', 'body error']) {
      assert.ok(!json.includes(secret), `diagnostic must not contain ${secret}`);
    }
  });
}

test('successful verification submits normally without diagnostic errors', async t => {
  process.env.HUBSPOT_API_KEY = 'private-test-token';
  const logger = t.mock.method(console, 'error', () => {});
  let calls = 0;
  await sendHubspotSubmission(payload, photo, async () => {
    calls++;
    if (calls === 1) return Response.json({ id: '112233' }, { status: 201 });
    if (calls === 2) return Response.json({ url: signedUrl });
    if (calls === 3) return new Response(bytes, { headers: { 'content-type': 'image/png' } });
    return Response.json({});
  });
  assert.equal(calls, 4);
  assert.equal(logger.mock.calls.length, 0);
});

for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`HubSpot can normalise JPEG EXIF orientation ${orientation} before attachment`, async t => {
    process.env.HUBSPOT_API_KEY = 'private-test-token';
    const logger = t.mock.method(console, 'error', () => {});
    const original = await sharp(bytes).withMetadata({ orientation }).jpeg().toBuffer();
    const normalised = await sharp(original).autoOrient().withMetadata({ orientation: 1 }).jpeg().toBuffer();
    const metadata = await sharp(normalised).metadata();
    assert.equal(metadata.width, orientation >= 5 ? 3 : 4);
    assert.equal(metadata.height, orientation >= 5 ? 4 : 3);
    const input = new File([original], 'phone.jpg', { type: 'image/jpeg' });
    let calls = 0;
    await sendHubspotSubmission(payload, input, async (_url, options) => {
      calls++;
      if (calls === 1) return Response.json({ id: '112233' }, { status: 201 });
      if (calls === 2) return Response.json({ url: signedUrl });
      if (calls === 3) return new Response(normalised, { headers: { 'content-type': 'image/jpeg' } });
      assert.equal(JSON.parse(options.body).fields.find(field => field.name === 'junk_photo').value, signedUrl);
      return Response.json({});
    });
    assert.equal(calls, 4);
    assert.equal(logger.mock.calls.length, 0);
  });
}

for (const scenario of ['resized after rotation', 'swapped dimensions without EXIF rotation']) {
  test(`verification still rejects a JPEG ${scenario}`, async t => {
    process.env.HUBSPOT_API_KEY = 'private-test-token';
    const logger = t.mock.method(console, 'error', () => {});
    const original = await sharp(bytes).withMetadata({ orientation: scenario === 'resized after rotation' ? 6 : 1 }).jpeg().toBuffer();
    const changed = await sharp(original).autoOrient().resize(3, 4).jpeg().toBuffer();
    // For orientation 6, make the display size genuinely different.
    const downloaded = scenario === 'resized after rotation' ? await sharp(changed).resize(2, 3).jpeg().toBuffer() : changed;
    let calls = 0;
    await assert.rejects(sendHubspotSubmission(payload, new File([original], 'phone.jpg', { type: 'image/jpeg' }), async () => {
      calls++;
      if (calls === 1) return Response.json({ id: '112233' }, { status: 201 });
      if (calls === 2) return Response.json({ url: signedUrl });
      return new Response(downloaded, { headers: { 'content-type': 'image/jpeg' } });
    }), error => error.status === 502);
    assert.equal(calls, 3);
    const diagnostic = JSON.parse(logger.mock.calls[0].arguments[1]);
    assert.equal(diagnostic.reason, 'dimensions_mismatch');
    assert.notDeepEqual(diagnostic.originalDisplaySize, diagnostic.downloadedDisplaySize);
  });
}
