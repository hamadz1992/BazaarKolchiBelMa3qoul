const API_BASE = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787/api').replace(/\/$/, '');
const TOKEN_KEY = 'bazaar_api_token';

export const apiToken = () => localStorage.getItem(TOKEN_KEY) || '';

async function readAuthToken() {
  if (window.desktopAPI?.getAuthToken) {
    try {
      const desktopToken = String(await window.desktopAPI.getAuthToken() || '').trim();
      if (desktopToken) return desktopToken;
      console.warn('[desktop-auth] Electron returned an empty token.');
    } catch (error) {
      console.error('[desktop-auth] Could not read Electron token:', error?.message || error);
    }
  }

  // Keep the web/localStorage token as a fallback if Electron has no saved token.
  const fallbackToken = apiToken().trim();
  if (fallbackToken) return fallbackToken;

  return '';
}

function recordApiDiagnosticStep(path, method) {
  try {
    const safePath = String(path || '').split('?')[0]
      .replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi, '/:id')
      .replace(/\/\d+(?=\/|$)/g, '/:id')
      .slice(0, 100);
    if (safePath === '/health') return;
    const verb = String(method || 'GET').toUpperCase();
    const action = verb === 'GET' ? 'عرض' : verb === 'POST' ? 'إضافة/تنفيذ' : verb === 'DELETE' ? 'حذف' : 'تعديل';
    const section = safePath.split('/').filter(Boolean)[0] || 'النظام';
    const labels = {
      sales: 'الفواتير والمبيعات', products: 'السلع', customers: 'العملاء والديون',
      expenses: 'المصاريف', inventory: 'المخزون', suppliers: 'الموردون',
      returns: 'المرتجعات', auth: 'المصادقة', catalog: 'التصنيفات والوحدات',
      reports: 'التقارير', users: 'المستخدمون والصلاحيات'
    };
    window.desktopAPI?.recordDiagnosticStep?.({
      target: action + ' ' + (labels[section] || safePath)
    });
  } catch {}
}

function reportApiDiagnostic(type, error, path, method, status = 0) {
  try {
    const safePath = String(path || '').split('?')[0].replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id').slice(0, 100);
    window.desktopAPI?.reportError?.({
      type,
      message: String(error?.message || error || 'API request failed').slice(0, 1800),
      section: safePath || 'api',
      operation: String(method || 'GET').toUpperCase(),
      status,
      severity: status >= 500 || !status ? 'high' : type === 'auth_login_failed' ? 'warning' : 'error',
      screen: String(document.querySelector('[data-screen].active')?.id || '').slice(0, 60)
    })?.catch?.(() => {});
  } catch {}
}

export async function api(path, options = {}) {
  recordApiDiagnosticStep(path, options.method || 'GET');
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = await readAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;

  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      signal: controller.signal
    });
  } catch (error) {
    const diagnostic = error?.name === 'AbortError'
      ? new Error(`انتهت مهلة الاتصال بالخادم (${String(path).split('?')[0]})`)
      : new Error(error?.message || 'تعذر الاتصال بالخادم');
    reportApiDiagnostic('api_request_failed', new Error(error?.name === 'AbortError' ? 'Request timed out' : 'Network request failed'), path, options.method || 'GET', 0);
    throw diagnostic;
  } finally {
    clearTimeout(timer);
  }

  let body = {};
  try {
    body = await response.json();
  } catch {}

  if (!response.ok) {
    if (response.status === 401 && String(path).split('?')[0] === '/auth/login') {
      reportApiDiagnostic('auth_login_failed', new Error('Login credentials were rejected.'), '/auth/login', options.method || 'POST', 401);
    }
    // A saved token can expire while the UI still considers the user authenticated.
    if (response.status === 401 && token) {
      if (window.desktopAPI?.setAuthToken) {
        try {
          await window.desktopAPI.setAuthToken('');
        } catch (error) {
          console.error('[desktop-auth] Could not clear expired Electron token:', error?.message || error);
        }
      }
      // Clear the fallback as well, otherwise readAuthToken() could reuse it.
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem('bazaar_current_user');
      try {
        window.dispatchEvent(new CustomEvent('auth:expired'));
      } catch {}
    }

    const apiError = new Error(body.error || body.message || `HTTP ${response.status}`);
    if (response.status >= 500) reportApiDiagnostic('api_server_error', new Error('HTTP ' + response.status + ' server failure'), path, options.method || 'GET', response.status);
    throw apiError;
  }

  return body.data;
}

export async function login(username, password) {
  const data = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });

  if (window.desktopAPI?.setAuthToken) {
    const saved = await window.desktopAPI.setAuthToken(data.token);
    if (!saved) {
      throw new Error('تعذر حفظ جلسة الدخول المشفّرة على هذا الجهاز.');
    }
    localStorage.removeItem(TOKEN_KEY);
  } else {
    localStorage.setItem(TOKEN_KEY, data.token);
  }

  localStorage.setItem('bazaar_current_user', JSON.stringify(data.user));
  return data;
}

export async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } finally {
    if (window.desktopAPI?.setAuthToken) {
      try {
        await window.desktopAPI.setAuthToken('');
      } catch (error) {
        console.error('[desktop-auth] Could not clear Electron token during logout:', error?.message || error);
      }
    }
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('bazaar_current_user');
  }
}

export const apiEnabled = () => true;
export { API_BASE };
