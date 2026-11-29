import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { MAX_QUOTE_IMAGES_BYTES } from '../utils/quoteImage.mjs';
import { prepareQuoteImages } from '../utils/prepareQuoteImage.mjs';
import { submitQuote } from '../utils/submitQuote.mjs';
import { readSubmission, sendAdminEmail, sendHubspotSubmission } from '../utils/server/formSubmissions.mjs';

const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toBuffer();
const photos = Array.from({ length: 10 }, (_, i) => new File([png], `photo-${i + 1}.png`, { type: 'image/png' }));
const payload = {
  portalID: '123456', hubspotFormID: '12345678-abcd-1234-abcd-123456789abc',
  email: 'customer@example.com', formName: 'Test quote', message: 'Items for removal',
  hubspotFileField: 'junk_photo', hubspotFormObject: [{ name: 'email', value: 'customer@example.com' }, { name: 'phone', value: '0271234567' }, { name: 'hs_google_click_id', value: 'test-gclid' }],
};
const request = (images, count = images.length) => {
  const body = new FormData();
  body.append('payload', JSON.stringify({ ...payload, hasImage: count > 0, imageCount: count }));
  for (const image of images) body.append('image', image);
  return new Request('https://example.com/api/sendmail', { method: 'POST', body });
};

test('zero, one, two and ten photos survive browser transport and server validation for both destinations', async () => {
  for (const count of [0, 1, 2, 10]) {
    for (const endpoint of ['/api/sendmail', '/api/submit-hubspot-form']) {
      await submitQuote(endpoint, payload, photos.slice(0, count), async (url, options) => {
        const result = await readSubmission(new Request(`https://example.com${url}`, options));
        assert.equal(result.images.length, count);
        assert.equal(result.payload.imageCount, count);
        for (const image of result.images) assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
        assert.equal(new Set(result.images.map(image => image.name)).size, count);
        return Response.json({ success: true, imageReceived: count > 0, imageCount: count });
      });
    }
  }
});

test('server rejects excess photos, a missing photo, a corrupt later photo and oversized combined uploads', async () => {
  await assert.rejects(readSubmission(request([...photos, photos[0]])), /up to 10 photos/);
  await assert.rejects(readSubmission(request(photos.slice(0, 9), 10)), /Not all selected photos/);
  await assert.rejects(readSubmission(request([photos[0], new File(['broken'], 'broken.png', { type: 'image/png' })])), /could not be read/);
  const large = new File([new Uint8Array(MAX_QUOTE_IMAGES_BYTES / 2 + 1)], 'large.png', { type: 'image/png' });
  await assert.rejects(readSubmission(request([large, large])), /too large together/);
});

test('partial or absent receipt counts never report successful multi-photo delivery', async () => {
  for (const count of [undefined, 1, 9, 11]) {
    await assert.rejects(submitQuote('/api/sendmail', payload, photos, async () => Response.json({ success: true, imageReceived: true, imageCount: count })), /Not all your photos/);
  }
});

test('Mailgun receives all ten attachments in one admin email', async () => {
  process.env.MAILGUN_DOMAIN = 'mg.example.com';
  process.env.MAILGUN_API_KEY = 'fake-token';
  process.env.EMAIL_ADDRESS = 'admin@example.com';
  let calls = 0;
  await sendAdminEmail(payload, photos, async (url, options) => {
    calls++;
    assert.match(url, /mailgun/);
    const attachments = options.body.getAll('attachment');
    assert.deepEqual(attachments.map(file => file.name), photos.map(file => file.name));
    for (const image of attachments) assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.match(options.body.get('text'), /10 photos of the items are attached/);
    return new Response('{}');
  });
  assert.equal(calls, 1);
});

const uploadGuid = '12345678-1234-1234-1234-123456789abc';
const definition = { form: { lastUpdatedAt: 12345, modules: [{ type: 'step', modules: [{ type: 'file', propertyReference: '0-1/junk_photo', allowMultipleFiles: true }] }] }, settings: { locale: 'EN' } };

test('HubSpot receives ten files together and submits their confirmed upload GUID with the quote', async () => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  for (const [html, hublet] of [[false, 'ap1'], [true, 'ap1'], [false, 'eu1'], [false, 'na1']]) {
    let calls = 0;
    await sendHubspotSubmission(payload, photos, async (url, options) => {
      calls++;
      if (calls === 1) {
        assert.match(url, /embed\/v4\/render-definition/);
        return Response.json(definition, { headers: { "x-origin-hublet": hublet } });
      }
      assert.equal(new URL(url).origin, hublet === "na1" ? "https://forms.hsforms.com" : `https://forms-${hublet}.hsforms.com`);
      assert.equal(options.headers, undefined);
      if (calls === 2) {
        assert.match(url, /submissions-files\/v1\/upload\/files/);
        const attachments = options.body.getAll('0-1/junk_photo');
        assert.equal(attachments.length, 10);
        for (const image of attachments) assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
        return Response.json({ uploadGuid }, { status: 202 });
      }
      assert.match(url, /submissions\/v3\/public\/submit\/formsnext\/multipart/);
      assert.equal(options.body.get('0-1/email'), payload.email);
      assert.equal(options.body.get('0-1/phone'), '+64271234567');
      assert.equal(options.body.get('0-1/hs_google_click_id'), 'test-gclid');
      assert.equal(options.body.get('0-1/junk_photo'), uploadGuid);
      const context = JSON.parse(options.body.get('hs_context'));
      assert.equal(context.fieldValues['0-1/junk_photo'], uploadGuid);
      assert.equal(context.fieldValues['0-1/hs_google_click_id'], 'test-gclid');
      assert.equal(context.formDefinitionUpdatedAt, 12345);
      const result = { accepted: true, formGuid: payload.hubspotFormID };
      return html ? new Response(`<html><script>window.parent.postMessage(${JSON.stringify(result)}, '*');</script></html>`) : Response.json(result);
    });
    assert.equal(calls, 3);
  }
});

test('HubSpot stops on configuration, upload and form rejection instead of confirming partial delivery', async () => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  for (const failure of ['definition', 'single', 'upload', 'guid', 'submit', 'rejected', 'unconfirmed']) {
    let calls = 0;
    await assert.rejects(sendHubspotSubmission(payload, photos, async () => {
      calls++;
      if (calls === 1) {
        if (failure === 'definition') return new Response('failed', { status: 502 });
        if (failure === 'single') return Response.json({ form: { modules: [] } });
        return Response.json(definition);
      }
      if (calls === 2) {
        if (failure === 'upload') return new Response('failed', { status: 502 });
        return Response.json({ uploadGuid: failure === 'guid' ? 'bad' : uploadGuid }, { status: 202 });
      }
      if (failure === 'submit') return new Response('failed', { status: 502 });
      if (failure === 'unconfirmed') return new Response('<html>not a receipt</html>');
      return Response.json({ accepted: false, formGuid: payload.hubspotFormID });
    }), /HubSpot/);
    assert.equal(calls, ['definition', 'single'].includes(failure) ? 1 : ['upload', 'guid'].includes(failure) ? 2 : 3);
  }
});

test('a wrong-region rejection retries once at HubSpot’s correct region, then submits there', async () => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  const urls = [];
  const sentImages = [];
  await sendHubspotSubmission(payload, photos, async (url, options) => {
    urls.push(url);
    if (urls.length === 1) return Response.json(definition);
    if (urls.length <= 3) sentImages.push(options.body.getAll('0-1/junk_photo').map(file => file.name));
    if (urls.length === 2) return Response.json({ correctHublet: 'ap1' }, { status: 488 });
    assert.equal(new URL(url).origin, 'https://forms-ap1.hsforms.com');
    if (urls.length === 3) return Response.json({ uploadGuid }, { status: 202 });
    return Response.json({ accepted: true, formGuid: payload.hubspotFormID });
  });
  assert.equal(urls.length, 4);
  assert.deepEqual(sentImages[0], photos.map(file => file.name));
  assert.deepEqual(sentImages[1], sentImages[0]);
});

test('wrong-region recovery is bounded and refuses invalid region values', async () => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  for (const correctHublet of ['evil.example/anything', 'ap1', 'na1', undefined]) {
    let calls = 0;
    await assert.rejects(sendHubspotSubmission(payload, photos, async () => {
      calls++;
      if (calls === 1) return Response.json(definition);
      return Response.json({ correctHublet }, { status: 488 });
    }), /could not receive all your photos/);
    assert.equal(calls, correctHublet === 'ap1' ? 3 : 2);
  }
});

test('batch preparation validates all files before conversion and rejects eleven photos', async () => {
  assert.deepEqual(await prepareQuoteImages([], {}), []);
  assert.deepEqual(await prepareQuoteImages(photos, {}), photos);
  await assert.rejects(prepareQuoteImages([...photos, photos[0]], {}), /up to 10 photos/);
  const heic = new File(['heic'], 'phone.heic', { type: 'image/heic' });
  const invalid = new File(['svg'], 'bad.svg', { type: 'image/svg+xml' });
  await assert.rejects(prepareQuoteImages([heic, invalid], {}, () => assert.fail('must validate before converting')), /bad.svg/);
});

test('ten larger photos are recompressed to the combined request budget sequentially', async () => {
  const input = Array.from({ length: 10 }, (_, i) => new File([new Uint8Array(400000)], `large-${i}.png`, { type: 'image/png' }));
  const jpeg = await sharp(png).jpeg().toBuffer();
  let active = 0;
  let encodes = 0;
  const browser = {
    File, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Image: class {
      naturalWidth = 4000; naturalHeight = 3000;
      set src(value) { assert.equal(active++, 0); queueMicrotask(() => this.onload()); }
    },
    document: { createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob(callback) { active--; encodes++; callback(new Blob([jpeg], { type: 'image/jpeg' })); },
    }) },
  };
  const result = await prepareQuoteImages(input, browser);
  assert.equal(encodes, 10);
  assert.equal(result.length, 10);
  assert.ok(result.every(image => image.type === 'image/jpeg'));
  assert.ok(result.reduce((sum, image) => sum + image.size, 0) <= MAX_QUOTE_IMAGES_BYTES);
});

for (const scenario of ['validation-html', 'rejected-json', 'unrecognised', 'wrong-form', 'rate-limit', 'network', 'body']) {
  test(`multi-photo diagnostics explain ${scenario} without logging customer data`, async t => {
    process.env.HUBSPOT_API_KEY = 'private-test-token';
    const logger = t.mock.method(console, 'error', () => {});
    const rejection = {
      formGuid: payload.hubspotFormID, accepted: false,
      validationResults: [{ formSubmissionValidationType: 'INVALID_EMAIL', fieldName: 'email', localizedVisitorErrorMessage: 'private-customer@example.com is invalid', value: 'private-customer@example.com' }],
    };
    let calls = 0;
    await assert.rejects(sendHubspotSubmission(payload, photos.slice(0, 3), async () => {
      calls++;
      if (calls === 1) return Response.json(definition, { headers: { 'x-origin-hublet': 'ap1' } });
      if (calls === 2) return Response.json({ uploadGuid }, { status: 202 });
      if (scenario === 'network') throw new Error('private-customer@example.com signed-url-secret');
      if (scenario === 'body') return { status: 200, text: async () => { throw new Error('private-response-secret'); } };
      if (scenario === 'validation-html') return new Response(`<script type="text/javascript">/* <![CDATA[ */ window.parent.postMessage(${JSON.stringify(rejection)}, "*") /* ]]> */</script>`, { status: 400 });
      if (scenario === 'rejected-json') return Response.json(rejection);
      if (scenario === 'unrecognised') return new Response('<html>private-response-secret</html>');
      if (scenario === 'wrong-form') return Response.json({ accepted: true, formGuid: 'different-private-form' });
      return Response.json({ ...rejection, formSubmissionError: 'TOO_MANY_REQUESTS' }, { status: 429 });
    }), /HubSpot could not confirm your quote and photos/);
    assert.equal(calls, 3, 'never retry an ambiguous submission');
    assert.equal(logger.mock.calls.length, 1);
    const [label, json] = logger.mock.calls[0].arguments;
    assert.equal(label, '[hubspot-multiple-photo-submission]');
    const log = JSON.parse(json);
    assert.equal(log.photoCount, 3);
    const reasons = { 'validation-html': 'http_error', 'rejected-json': 'submission_rejected', unrecognised: 'unrecognised_confirmation', 'wrong-form': 'form_mismatch', 'rate-limit': 'http_error', network: 'stage_failed', body: 'stage_failed' };
    assert.equal(log.reason, reasons[scenario]);
    if (scenario === 'validation-html') {
      assert.equal(log.httpStatus, 400);
      assert.equal(log.responseFormat, 'html');
      assert.equal(log.accepted, false);
      assert.equal(log.formMatches, true);
      assert.deepEqual(log.validationErrors, [{ type: 'INVALID_EMAIL', field: 'email' }]);
    }
    if (scenario === 'rate-limit') assert.equal(log.submissionError, 'TOO_MANY_REQUESTS');
    for (const secret of [payload.email, payload.hubspotFormID, uploadGuid, 'private-', 'signed-url-secret', '<script', 'https://']) {
      assert.ok(!json.includes(secret), `diagnostic must not log ${secret}`);
    }
  });
}

test('realistic iframe HTML confirmation succeeds without diagnostic errors', async t => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  const logger = t.mock.method(console, 'error', () => {});
  let calls = 0;
  await sendHubspotSubmission(payload, photos.slice(0, 3), async () => {
    calls++;
    if (calls === 1) return Response.json(definition, { headers: { 'x-origin-hublet': 'ap1' } });
    if (calls === 2) return Response.json({ uploadGuid }, { status: 202 });
    return new Response(`<script type="text/javascript">/* <![CDATA[ */ window.parent.postMessage(${JSON.stringify({ formGuid: payload.hubspotFormID, accepted: true, automaticLinker: false })}, "*") /* ]]> */</script>`);
  });
  assert.equal(calls, 3);
  assert.equal(logger.mock.calls.length, 0);
});

for (const [input, expected] of [
  ['0271234567', '+64271234567'], ['027 123 4567', '+64271234567'],
  ['(09) 887-7643', '+6498877643'], ['0800 123 456', '+64800123456'],
  ['0064 27 123 4567', '+64271234567'], ['64271234567', '+64271234567'],
  ['+64 (0)27 123 4567', '+64271234567'], ['+64 27 123 4567', '+64271234567'],
  ['+61 412 345 678', '+61412345678'], ['0061 412 345 678', '+61412345678'],
  ['', ''], ['8877643', '8877643'], ['0271234567 ext 2', '0271234567 ext 2'],
  ['+64+271234567', '+64+271234567'], ['letters0271234567', 'letters0271234567'],
]) {
  test(`multi-photo phone formatting preserves meaning for ${JSON.stringify(input)}`, async () => {
    process.env.HUBSPOT_API_KEY = 'fake-token';
    const localPayload = { ...payload, hubspotFormObject: [{ name: 'email', value: payload.email }, { name: 'phone', value: input }] };
    let calls = 0;
    await sendHubspotSubmission(localPayload, photos.slice(0, 4), async (_url, options) => {
      calls++;
      if (calls === 1) return Response.json(definition, { headers: { 'x-origin-hublet': 'ap1' } });
      if (calls === 2) return Response.json({ uploadGuid }, { status: 202 });
      assert.equal(options.body.get('0-1/phone'), expected);
      assert.equal(JSON.parse(options.body.get('hs_context')).fieldValues['0-1/phone'], expected);
      assert.equal(options.body.get('0-1/email'), payload.email);
      assert.equal(options.body.get('0-1/junk_photo'), uploadGuid);
      return Response.json({ formGuid: payload.hubspotFormID, accepted: true });
    });
    assert.equal(calls, 3);
    assert.equal(localPayload.hubspotFormObject[1].value, input, 'original enquiry remains unchanged');
  });
}

test('a rejected phone produces actionable guidance without losing its diagnostic or retrying', async t => {
  process.env.HUBSPOT_API_KEY = 'fake-token';
  const logger = t.mock.method(console, 'error', () => {});
  let calls = 0;
  await assert.rejects(sendHubspotSubmission(payload, photos.slice(0, 4), async () => {
    calls++;
    if (calls === 1) return Response.json(definition);
    if (calls === 2) return Response.json({ uploadGuid }, { status: 202 });
    return new Response(`<script>window.parent.postMessage(${JSON.stringify({ formGuid: payload.hubspotFormID, accepted: false, validationResults: [{ formSubmissionValidationType: 'INVALID_FORMATTED_PHONE_FORMAT', fieldName: 'phone' }] })}, '*')</script>`, { status: 400 });
  }), /phone number with an area or country code/);
  assert.equal(calls, 3);
  const diagnostic = JSON.parse(logger.mock.calls[0].arguments[1]);
  assert.deepEqual(diagnostic.validationErrors, [{ type: 'INVALID_FORMATTED_PHONE_FORMAT', field: 'phone' }]);
});
