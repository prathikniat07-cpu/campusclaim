/** An HTTP error whose message is suitable for displaying to a client. */
export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function fail(status, message) {
  throw new RequestError(status, message);
}

export function validateApiRequest(req, secure) {
  if (
    Object.keys(req.query).some((key) => key !== 'mode') ||
    (req.query.mode !== undefined && !['live', 'demo'].includes(req.query.mode))
  ) {
    fail(400, 'Choose the demo or live workspace.');
  }
  if (req.method !== 'POST') return;
  if (req.get('sec-fetch-site') === 'cross-site')
    fail(403, 'Cross-site requests are not accepted.');
  const origin = req.get('origin');
  if (
    origin &&
    origin !== (secure || req.secure ? 'https://' : 'http://') + req.get('host')
  ) {
    fail(403, 'Requests must come from this site.');
  }
  if (!req.is('application/json')) fail(415, 'Expected JSON.');
}

/** Validate the exact JSON fields accepted by an endpoint. */
export function validateBody(value, keys = []) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    fail(400, 'The request contains invalid fields.');
  }
  return value;
}

const reportId =
  '(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|sample-(?:lost|library|sports|keys|glasses))';
const reportIdPattern = new RegExp('^' + reportId + '$');
const matchIdPattern = new RegExp('^' + reportId + '_' + reportId + '$');

export function validReportId(id) {
  return reportIdPattern.test(id);
}

export function validMatchId(id) {
  return matchIdPattern.test(id);
}

export function readText(body, key, label, min, max) {
  const value =
    typeof body[key] === 'string' ? body[key].normalize('NFKC').trim() : '';
  if (
    value.length < min ||
    value.length > max ||
    /[\p{Cc}]/u.test(value.replace(/[\r\n\t]/g, ''))
  ) {
    fail(400, label + ' must be ' + min + '–' + max + ' characters.');
  }
  return value;
}

export function errorResponse(error) {
  if (error instanceof RequestError)
    return { status: error.status, message: error.message };
  if (error.type === 'entity.too.large')
    return {
      status: 413,
      message: 'The upload is too large. Use an image under 2 MB.',
    };
  if (error instanceof URIError || error.type === 'entity.parse.failed')
    return { status: 400, message: 'The request is malformed.' };
  if (error.status === 507)
    return { status: 507, message: 'This workspace is full.' };
  if (error.status === 409)
    return { status: 409, message: 'The report is busy. Please try again.' };
  return { status: 500, message: 'Something went wrong. Please try again.' };
}

export const workspaceMode = (req) =>
  req.query.mode === 'live' ? 'live' : 'demo';
