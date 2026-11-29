import { randomUUID } from "node:crypto";

// Follow the published v4 form embed's two-step file protocol. Multiple signed
// URLs in a single integration-API value can otherwise be imported as one file.
const formsHost = "https://forms.hsforms.com";

function regionalFormsHost(hublet) {
  if (!/^(na|eu|ap)\d{1,2}$/.test(hublet)) return null;
  return hublet === "na1" ? formsHost : `https://forms-${hublet}.hsforms.com`;
}

// The native phoneNumber field expects a leading international country code.
// Auckland enquiries commonly supply a New Zealand number with a trunk zero.
function formattedPhone(value) {
  const original = String(value).trim();
  // Do not turn extensions, letters or malformed input into a different number.
  if (!/^[+\d\s().-]+$/.test(original)) return original;
  let number = original.replace(/[\s().-]/g, "");
  if (number.startsWith("00")) number = `+${number.slice(2)}`;
  if (/^0[1-9]\d{6,10}$/.test(number)) number = `+64${number.slice(1)}`;
  else if (/^64[1-9]\d{6,10}$/.test(number)) number = `+${number}`;
  // Also accept the common written form +64 (0)27 ... .
  number = number.replace(/^\+640(?=[1-9])/, "+64");
  return /^\+[1-9]\d{6,14}$/.test(number) ? number : original;
}

function submissionResult(text) {
  try { return JSON.parse(text); } catch { /* The native iframe endpoint may return HTML. */ }
  // Read the JSON object in its postMessage script without executing any code.
  // Scan balanced braces so validation messages containing braces are safe.
  for (const script of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const content = script[1];
    for (const match of content.matchAll(/\{(?=\s*"(?:accepted|formGuid|conversionId|validationResults|status)")/g)) {
      let depth = 0, quoted = false, escaped = false;
      for (let end = match.index; end < content.length; end++) {
        const char = content[end];
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === "{") depth++;
        else if (char === "}" && --depth === 0) {
          try {
            const result = JSON.parse(content.slice(match.index, end + 1));
            if (typeof result.accepted === "boolean" && result.formGuid) return result;
          } catch { /* Ignore other script objects. */ }
          break;
        }
      }
    }
  }
  return null;
}

export async function sendHubspotMultiplePhotos(payload, images, fields, fetcher) {
  const { portalID, hubspotFormID, hubspotFileField } = payload;
  const definitionResponse = await fetcher(`${formsHost}/embed/v4/render-definition/${portalID}/${hubspotFormID}`);
  if (!definitionResponse.ok) throw new Error("HubSpot could not load the photo upload settings. Please try again.");
  // The global definition endpoint can serve any region, but uploads and
  // submissions must go to the account's own Hublet (this account uses ap1).
  let submissionHost = regionalFormsHost(definitionResponse.headers.get("x-origin-hublet") || process.env.HUBSPOT_REGION || "na1");
  if (!submissionHost) throw new Error("HubSpot could not determine the photo upload region. Please try again.");
  const definition = await definitionResponse.json();
  const fileReference = `0-1/${hubspotFileField}`;
  const modules = [];
  const visit = module => {
    if (!module || typeof module !== "object") return;
    if (module.propertyReference === fileReference && module.type === "file") modules.push(module);
    for (const child of module.modules || []) visit(child);
  };
  visit(definition.form);
  if (!modules.some(module => module.allowMultipleFiles === true)) {
    throw new Error("HubSpot is not ready to receive multiple photos. Please try again later.");
  }

  const upload = new FormData();
  for (const image of images) upload.append(fileReference, image, image.name);
  const uploadPath = `/submissions-files/v1/upload/files?formGuid=${hubspotFormID}&portalId=${portalID}&locale=en`;
  let uploadResponse = await fetcher(`${submissionHost}${uploadPath}`, { method: "POST", body: upload });
  // A 488 explicitly rejects the request before accepting files. If a proxy
  // removed the definition's region header, retry once at HubSpot's stated
  // region; never retry an ambiguous failure or an accepted upload.
  if (uploadResponse.status === 488) {
    const routing = await uploadResponse.json().catch(() => ({}));
    const correctedHost = regionalFormsHost(routing.correctHublet || "");
    if (correctedHost && correctedHost !== submissionHost) {
      submissionHost = correctedHost;
      uploadResponse = await fetcher(`${submissionHost}${uploadPath}`, { method: "POST", body: upload });
    }
  }
  if (uploadResponse.status !== 202) throw new Error("HubSpot could not receive all your photos. Please try again.");
  const { uploadGuid } = await uploadResponse.json();
  if (typeof uploadGuid !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uploadGuid)) {
    throw new Error("HubSpot did not confirm your photo upload. Please try again.");
  }
  const body = new FormData();
  const fieldValues = {};
  for (const field of fields) {
    if (field.name !== hubspotFileField) fieldValues[`0-1/${field.name}`] = field.name === "phone" ? formattedPhone(field.value) : String(field.value);
  }
  fieldValues[fileReference] = uploadGuid;
  for (const [name, value] of Object.entries(fieldValues)) body.append(name, value);
  body.append("hs_context", JSON.stringify({
    source: "forms-embed-static", sourceName: "forms-embed", sourceVersion: "1.0",
    sourceVersionMajor: "1", sourceVersionMinor: "0",
    locale: (definition.settings?.locale || "en").toLowerCase(),
    formDefinitionUpdatedAt: definition.form.lastUpdatedAt,
    pageUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://www.junkremovals.co.nz",
    pageTitle: payload.formName,
    fieldValues, renderedFieldsIds: Object.keys(fieldValues), shortenedFieldsIds: [],
    boolCheckBoxFields: "", emailResubscribeStatus: "NOT_APPLICABLE", captchaStatus: "NOT_APPLICABLE",
  }));
  let phoneFormatRejected = false;
  const diagnostic = { diagnosticId: randomUUID(), stage: "submit", photoCount: images.length };
  try {
    const response = await fetcher(`${submissionHost}/submissions/v3/public/submit/formsnext/multipart/${portalID}/${hubspotFormID}`, { method: "POST", body });
    diagnostic.httpStatus = response.status;
    diagnostic.stage = "read_confirmation";
    // Validation rejections also contain a receipt, often as iframe HTML.
    const responseText = await response.text();
    const result = submissionResult(responseText);
    diagnostic.responseFormat = /^\s*</.test(responseText) ? "html" : "other";
    try { JSON.parse(responseText); diagnostic.responseFormat = "json"; } catch { /* Not JSON. */ }
    diagnostic.accepted = typeof result?.accepted === "boolean" ? result.accepted : null;
    diagnostic.formMatches = result?.formGuid === hubspotFormID;
    const code = value => typeof value === "string" && /^[A-Z][A-Z_]{0,79}$/.test(value) ? value : null;
    const knownFields = new Set(["firstname", "email", "phone", "property_address", "message", "hs_google_click_id", hubspotFileField]);
    // Whitelist error codes and known field names. Never log submitted values,
    // provider error messages, raw HTML, file GUIDs, or response/request URLs.
    diagnostic.validationErrors = Array.isArray(result?.validationResults) ? result.validationResults.slice(0, 20).map(error => ({
      type: code(error?.formSubmissionValidationType),
      field: knownFields.has(error?.fieldName) ? error.fieldName : "other",
    })) : [];
    phoneFormatRejected = diagnostic.validationErrors.some(error => error.field === "phone" && error.type === "INVALID_FORMATTED_PHONE_FORMAT");
    diagnostic.submissionError = code(typeof result?.formSubmissionError === "string" ? result.formSubmissionError : result?.formSubmissionError?.key);
    if (!response.ok || result?.accepted !== true || !diagnostic.formMatches) {
      diagnostic.reason = !response.ok ? "http_error" : !result ? "unrecognised_confirmation"
        : result.accepted !== true ? "submission_rejected" : "form_mismatch";
      throw new Error();
    }
  } catch {
    diagnostic.reason ||= "stage_failed";
    console.error("[hubspot-multiple-photo-submission]", JSON.stringify(diagnostic));
    throw new Error(phoneFormatRejected
      ? "Please enter your phone number with an area or country code, for example 027 123 4567 or +64 27 123 4567."
      : "HubSpot could not confirm your quote and photos. Please try again.");
  }
}
