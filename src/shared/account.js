/* Account rules the app applies before it spends a round trip, and the words
   it shows when the server refuses. */

export const MIN_PASSWORD = 8;

export function usernameProblem(value) {
  const text = String(value || '').trim();
  if (text.length < 3) return 'A username needs at least 3 letters.';
  if (text.length > 32) return 'A username can be 32 letters at most.';
  if (!/^[a-zA-Z0-9._-]+$/.test(text)) return 'Use letters, numbers, dots, dashes or underscores.';
  return '';
}

export function passwordProblem(value) {
  const text = String(value || '');
  if (text.length < MIN_PASSWORD) return `A password needs at least ${MIN_PASSWORD} characters.`;
  if (text.length > 200) return 'That password is too long.';
  return '';
}

export function userFrom(reply) {
  const user = reply && reply.user ? reply.user : null;
  if (!user) return null;
  return {
    id: String(user.id || ''),
    username: String(user.username || ''),
    displayName: String(user.displayName || user.display_name || user.username || ''),
    avatarEmoji: String(user.avatarEmoji || user.avatar_emoji || ''),
    avatarColor: String(user.avatarColor || user.avatar_color || ''),
  };
}

/** The one place that turns an API failure into a sentence. */
export function describe(json, fallback = 'Something went wrong. Try again.') {
  if (!json) return fallback;
  const error = json.error;
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  return String(error.message || fallback);
}

export function codeOf(json) {
  const error = json && json.error;
  if (!error || typeof error !== 'object') return 0;
  return Number(error.code || 0);
}

export function isExpired(json) {
  const code = codeOf(json);
  return code === 401 || code === 403;
}

/** "ada@example" -> "A", for the avatar fallback. */
export function initial(user) {
  const source = String(user && (user.displayName || user.username) || '').trim();
  return source ? source[0].toUpperCase() : 'Y';
}
