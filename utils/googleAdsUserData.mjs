// Raw first-party values for GTM's User-Provided Data variable. GTM performs
// hashing before transmission; never send these as general analytics parameters.
export function googleAdsUserData({ email, phone } = {}) {
  const result = {};
  const normalisedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalisedEmail)) {
    result.email = normalisedEmail;
  }

  let number = typeof phone === 'string' ? phone.trim() : '';
  if (/^[+\d\s().-]+$/.test(number)) {
    number = number.replace(/[\s().-]/g, '');
    if (number.startsWith('00')) number = `+${number.slice(2)}`;
    if (/^0[1-9]\d{6,10}$/.test(number)) number = `+64${number.slice(1)}`;
    else if (/^64[1-9]\d{6,10}$/.test(number)) number = `+${number}`;
    number = number.replace(/^\+640(?=[1-9])/, '+64');
    if (/^\+[1-9]\d{6,14}$/.test(number)) result.phone_number = number;
  }
  // The quote form does not collect a surname: omit incomplete address match keys.
  return result;
}
