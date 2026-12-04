# Google Ads enhanced-conversion data

The reported diagnostic for **Submit lead form - Website** said some enhanced conversions were missing user-provided data (report dated 1 December 2026).

The public published GTM container was inspected read-only. Its User-Provided Data variable uses CODE mode and reads the version-2 data-layer variable `user_data`. Its Google Ads conversion tag references that variable and fires on `quote_form_submission`. The website's shared `sendFormSubmissionToGoogleTagManager` helper previously only supplied email and phone nested inside `formData`, so the configured variable had no matching object. No GTM workspace or Google Ads settings were changed.

The helper now supplies `user_data.email` and `user_data.phone_number` on the existing successful-submission event. Email is trimmed/lowercased; recognised New Zealand local numbers are converted to international form, existing international country codes are preserved, and invalid/ambiguous phone values are omitted. GTM's user-provided-data variable handles hashing before transmission. The original `formData`, event names, transaction ID and click IDs remain available.

A separate non-event push resets `user_data` to null before the conversion event to prevent version-2 recursive merging from retaining another lead's phone or email. No extra conversion event is emitted. Address match keys are omitted because the quote form does not collect the required surname; they are not fabricated. User data is not persisted in browser storage or logged by the new code.

## Validation

All 97 automated tests passed. New checks cover matching data-layer keys, email/phone normalization, preserving international numbers, omitting invalid or empty values, retained conversion trigger/transaction/click IDs, one event per call, server rendering, and preventing data carryover between consecutive leads.

After deployment, verify a controlled successful submission in GTM Preview/Tag Assistant: select `quote_form_submission`, confirm the `user_data` variable contains the submitted email and normalized phone, and confirm the existing conversion tag fires once. In the Google conversion request, look for hashed enhanced-conversion data in the `em` parameter. Do not paste real customer values or full tracking requests into logs or screenshots. Confirm Google Ads diagnostics after new conversion traffic; the historical warning does not immediately disappear upon a code deployment.

Live conversion receipt has not been verified by these mocked tests. No live lead, email or conversion was sent during this change. The optional direct Google Ads API uploader has no credentials in the local configuration and is separate from the published GTM tag.

References: [GTM enhanced-conversion setup and validation](https://support.google.com/google-ads/answer/13262500), [enhanced-conversion diagnostics](https://support.google.com/google-ads/answer/11956168).
