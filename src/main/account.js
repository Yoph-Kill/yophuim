/* The Yoph API, one action per POST, the same contract the website uses:
   {"action": "..."} with Authorization: Bearer <session token>, and
   {"error":{"code":…,"message":…}} when it refuses. */

import { describe, codeOf, userFrom } from '../shared/account.js';

export const ENDPOINT = 'https://yoph.yoph-tools.workers.dev/';
export const TIMEOUT_MS = 20000;

export function createAccount({ endpoint = ENDPOINT, fetchImpl = globalThis.fetch, store, device = 'yophuim' } = {}) {
  let base = endpoint;
  let session = store ? store.load() : null;
  const listeners = new Set();

  const notify = () => {
    for (const listener of listeners) listener(state());
  };

  function state() {
    return {
      signedIn: Boolean(session && session.token),
      username: session ? session.username : '',
      user: session ? session.user || null : null,
      mode: store ? store.mode() : 'none',
    };
  }

  async function call(action, body = {}, { token = session && session.token, signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });
    let response;
    try {
      response = await fetchImpl(base, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify({ action, ...body }),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      const offline = error && error.name === 'AbortError'
        ? 'The Yoph service did not answer in time.'
        : 'Yophuim could not reach the Yoph service. Check the connection and try again.';
      return { ok: false, offline: true, json: { error: { code: 0, message: offline } } };
    }
    clearTimeout(timer);
    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    const failed = !response.ok || (json && json.error);
    if (failed && (codeOf(json) === 401 || codeOf(json) === 403) && action !== 'auth.login' && action !== 'auth.register') {
      session = null;
      if (store) store.clear();
      notify();
    }
    return { ok: !failed, status: response.status, json };
  }

  async function signIn(username, password) {
    const result = await call('auth.login', { username, password, device }, { token: '' });
    if (!result.ok) return { ok: false, message: describe(result.json, 'That sign-in did not work.') };
    session = {
      token: String(result.json.token || ''),
      username: String(username || (userFrom(result.json) || {}).username || ''),
      user: userFrom(result.json),
    };
    if (!session.token) return { ok: false, message: 'The server did not return a session.' };
    if (store) store.save({ username: session.username, token: session.token });
    notify();
    return { ok: true, user: session.user };
  }

  async function register(username, password, displayName) {
    const result = await call('auth.register', { username, password, displayName, device }, { token: '' });
    if (!result.ok) return { ok: false, message: describe(result.json, 'That account could not be created.') };
    session = {
      token: String(result.json.token || ''),
      username: String(username || ''),
      user: userFrom(result.json),
    };
    if (store) store.save({ username: session.username, token: session.token });
    notify();
    return { ok: true, user: session.user };
  }

  /** Called on boot: proves the stored token is still good. */
  async function refresh() {
    if (!session || !session.token) return { ok: false, signedIn: false };
    const result = await call('auth.session');
    if (!result.ok) return { ok: false, signedIn: false, message: describe(result.json, 'Sign in again.') };
    session.user = userFrom(result.json) || session.user;
    notify();
    return { ok: true, signedIn: true, user: session.user };
  }

  async function signOut() {
    await call('auth.logout').catch(() => {});
    session = null;
    if (store) store.clear();
    notify();
    return { ok: true };
  }

  return {
    state,
    call,
    signIn,
    register,
    refresh,
    signOut,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get token() {
      return session ? session.token : '';
    },
    /** The update manifest can move the API without a new release. */
    setEndpoint(next) {
      const value = String(next || '');
      if (/^https:\/\//i.test(value) && value !== base) {
        base = value;
        notify();
      }
    },
    get endpoint() {
      return base;
    },
  };
}
