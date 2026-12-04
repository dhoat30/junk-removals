import test from 'node:test';
import assert from 'node:assert/strict';
import { googleAdsUserData } from '../utils/googleAdsUserData.mjs';
import { sendFormSubmissionToGoogleTagManager } from '../utils/googleTagManager.js';

Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true });

test('enhanced conversions use GTM email and phone_number keys with normalised values', () => {
  assert.deepEqual(googleAdsUserData({ email: ' Customer@Example.com ', phone: '027 123 4567', firstName: 'Test', street: 'Private address' }), {
    email: 'customer@example.com', phone_number: '+64271234567',
  });
  for (const [phone, expected] of [
    ['(09) 887-7643', '+6498877643'], ['+64 (0)27 123 4567', '+64271234567'],
    ['64271234567', '+64271234567'], ['0064 27 123 4567', '+64271234567'],
    ['+61 412 345 678', '+61412345678'], ['0061 412 345 678', '+61412345678'],
  ]) assert.deepEqual(googleAdsUserData({ phone }), { phone_number: expected });
});

test('missing or invalid match keys are omitted instead of sending empty or invented data', () => {
  for (const phone of ['', null, 123, '8877643', '0271234567 ext 2', '+64+271234567', 'words0271234567']) {
    assert.deepEqual(googleAdsUserData({ phone }), {});
  }
  for (const email of ['', null, {}, 'not-an-email', 'bad @example.com']) assert.deepEqual(googleAdsUserData({ email }), {});
  assert.deepEqual(googleAdsUserData(), {});
});

test('conversion event contains user_data and retains existing trigger, click IDs and transaction', t => {
  const dataLayer = [];
  t.mock.property(globalThis, 'window', { dataLayer });
  const formData = { email: ' Customer@Example.com ', phone: '027 123 4567', enquiryType: 'Office quote' };
  assert.equal(sendFormSubmissionToGoogleTagManager({ formName: 'Junk Removal Quote', transactionId: 'test-order', conversionValue: 0, clickIds: { gclid: 'test-click' }, formData }), true);
  assert.deepEqual(dataLayer[0], { user_data: null });
  const event = dataLayer[1];
  assert.equal(event.event, 'quote_form_submission');
  assert.equal(event.formName, 'Junk Removal Quote');
  assert.equal(event.transaction_id, 'test-order');
  assert.equal(event.orderId, 'test-order');
  assert.equal(event.currency, 'NZD');
  assert.equal(event.formData.gclid, 'test-click');
  assert.equal(event.formData.phone, formData.phone);
  assert.deepEqual(event.user_data, { email: 'customer@example.com', phone_number: '+64271234567' });
  assert.equal(dataLayer.filter(item => item.event).length, 1);
});

test('a later lead cannot inherit a previous leads phone in GTM version-2 merging', t => {
  const entries = [];
  let state = {};
  t.mock.property(globalThis, 'window', { dataLayer: { push(entry) {
    entries.push(entry);
    for (const [key, value] of Object.entries(entry)) {
      state[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...(state[key] || {}), ...value } : value;
    }
    if (entry.event) {
      if (entries.filter(item => item.event).length === 2) assert.deepEqual(state.user_data, { email: 'second@example.com' });
      if (entries.filter(item => item.event).length === 3) assert.deepEqual(state.user_data, {});
    }
  } } });
  sendFormSubmissionToGoogleTagManager({ formData: { email: 'first@example.com', phone: '0271234567' } });
  sendFormSubmissionToGoogleTagManager({ eventName: 'contact_form_submission', formData: { email: 'second@example.com' } });
  sendFormSubmissionToGoogleTagManager();
  assert.equal(entries.filter(item => item.event).length, 3);
});

test('server rendering does not create a data layer or throw', () => {
  assert.equal(typeof window, 'undefined');
  assert.equal(sendFormSubmissionToGoogleTagManager(), false);
});
