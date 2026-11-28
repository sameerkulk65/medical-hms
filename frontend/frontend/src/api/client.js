// Single place that talks to the backend. Default base URL is the same-origin
// '/api' (Vite proxies it to port 5000 in development). Set VITE_API_URL to a
// full URL ending in /api only when the API lives on another origin.
const API_URL = import.meta.env.VITE_API_URL || '/api';

let accessToken = '';
let refreshing = null;
let onSessionLost = () => {};

export class ApiError extends Error {
  constructor(message, status, errors, reference) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errors = errors;
    this.reference = reference;
  }
}

export function setAccessToken(token) {
  accessToken = token || '';
}

export function setSessionLostHandler(handler) {
  onSessionLost = handler;
}

async function parseBody(response) {
  const text = await response.text();

  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: usually a web page (a static host answering for /api) or a proxy error page.
    return { notJson: true, message: 'The server returned an unexpected response.' };
  }
}

// Where the page sends API requests, for diagnostics ('/api' means the same address as the page).
export const API_BASE = API_URL;

export const notApiMessage =
  `This address did not answer like the Medicare server (it returned a web page or an error page instead of data). ` +
  `If the app was just deployed: the frontend must be built with VITE_API_URL pointing at the backend (currently "${API_URL}"), ` +
  `or the host must forward /api to the backend.`;

function buildUrl(path, params) {
  const query = new URLSearchParams();

  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  });

  const suffix = query.toString();

  return `${API_URL}${path}${suffix ? `?${suffix}` : ''}`;
}

async function send(path, { method = 'GET', body, params } = {}) {
  let response;

  try {
    response = await fetch(buildUrl(path, params), {
      method,
      credentials: 'include',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check that the backend is running.', 0);
  }

  return { response, data: await parseBody(response) };
}

// Exchange the refresh cookie for a new access token. One request at a time.
export function refreshSession() {
  if (!refreshing) {
    refreshing = send('/auth/refresh', { method: 'POST' })
      .then(({ response, data }) => {
        if (!response.ok) throw new ApiError(data.message || 'Session expired.', response.status);

        setAccessToken(data.accessToken);

        return data;
      })
      .finally(() => {
        refreshing = null;
      });
  }

  return refreshing;
}

export async function api(path, options = {}) {
  let { response, data } = await send(path, options);

  // An expired access token is renewed once, then the request is repeated.
  if (response.status === 401 && accessToken && !options.skipRefresh) {
    try {
      await refreshSession();
      ({ response, data } = await send(path, options));
    } catch {
      setAccessToken('');
      onSessionLost();
      throw new ApiError('Your session has expired. Please sign in again.', 401);
    }
  }

  // A 200 that is really the frontend's index.html means /api is not routed to the backend.
  if (data.notJson) throw new ApiError(notApiMessage, response.status);

  if (!response.ok) {
    // The backend answers unknown routes with 404 'API endpoint not found'. For a route
    // that exists in this codebase that means the running backend is older than the
    // frontend, so say so instead of showing a bare 404.
    if (response.status === 404 && /endpoint not found/i.test(data.message || '')) {
      throw new ApiError(
        `The server does not have ${data.endpoint || 'this endpoint'}. The backend is probably running older code: stop it and start it again with npm start.`,
        404
      );
    }

    throw new ApiError(data.message || 'Request failed.', response.status, data.errors, data.reference);
  }

  return data;
}

// Readable text for validation errors returned by the API.
export function describeError(error) {
  if (!error) return '';

  const fields = error.errors?.fieldErrors;

  if (fields && typeof fields === 'object') {
    const first = Object.entries(fields).find(([, messages]) => messages?.length);

    if (first) return `${error.message} ${first[0]}: ${first[1][0]}`;
  }

  if (Array.isArray(error.errors) && error.errors[0]?.message) {
    return `${error.message} ${error.errors[0].field ? `${error.errors[0].field}: ` : ''}${error.errors[0].message}`;
  }

  // Server faults carry a reference that matches a line in backend/logs/server-errors.log.
  return `${error.message || 'Something went wrong.'}${error.reference ? ` (reference ${error.reference})` : ''}`;
}

// ---- Files ---------------------------------------------------------------------------------
// Uploads send the file itself as the request body (no multipart): the type goes in
// Content-Type and the name, URL-encoded, in X-File-Name. Downloads come back as a
// Blob, because <img> and <iframe> cannot send the Authorization header.

async function rawRequest(path, init, params) {
  const attempt = () => fetch(buildUrl(path, params), {
    credentials: 'include',
    ...init,
    headers: { ...(init.headers || {}), ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }
  });

  let response;

  try {
    response = await attempt();
  } catch {
    throw new ApiError('Cannot reach the server. Check that the backend is running.', 0);
  }

  if (response.status === 401 && accessToken) {
    try {
      await refreshSession();
      response = await attempt();
    } catch {
      setAccessToken('');
      onSessionLost();
      throw new ApiError('Your session has expired. Please sign in again.', 401);
    }
  }

  return response;
}

async function failFrom(response, fallback) {
  const data = await parseBody(response);

  return new ApiError(data.message || fallback, response.status, data.errors);
}

export async function apiUpload(path, file, params) {
  const response = await rawRequest(path, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    body: file
  }, params);

  if (!response.ok) throw await failFrom(response, 'Upload failed.');

  return parseBody(response);
}

export async function apiBlob(path, params) {
  const response = await rawRequest(path, { method: 'GET' }, params);

  if (!response.ok) throw await failFrom(response, 'The file could not be loaded.');

  return response.blob();
}
