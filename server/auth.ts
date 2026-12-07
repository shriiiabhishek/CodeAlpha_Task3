import crypto from 'node:crypto';
import type { NextFunction, Request, Response, Router } from 'express';
import express from 'express';
import { getDb } from './db.ts';
import type { LanguageCode, SafeUser, UserRole, UserRow } from './types.ts';

export const SESSION_COOKIE_NAME = 'taskflow_session';
const SESSION_TTL_DAYS = 7;

const AVATAR_COLORS = [
  '#4F46E5',
  '#0284C7',
  '#059669',
  '#D97706',
  '#DC2626',
  '#7C3AED',
  '#0D9488',
];

export interface AuthenticatedRequest extends Request {
  user?: SafeUser;
  sessionToken?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const originalBuf = Buffer.from(originalHex, 'hex');
  if (derived.length !== originalBuf.length) return false;
  return crypto.timingSafeEqual(derived, originalBuf);
}

export function toSafeUser(row: UserRow): SafeUser {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    preferred_language: row.preferred_language,
    avatar_color: row.avatar_color,
    bio: row.bio,
    job_title: row.job_title,
    phone: row.phone,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] ?? null;
}

export function createSession(userId: number): { token: string; expiresAt: string } {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    expiresAt
  );
  return { token, expiresAt };
}

export function getSessionUser(token: string | null): SafeUser | null {
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(token) as (UserRow & { expires_at: string }) | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(token);
    return null;
  }
  return toSafeUser(row);
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers.origin?.startsWith('https://') ?? false);
  const maxAge = SESSION_TTL_DAYS * 86400;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers.origin?.startsWith('https://') ?? false);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function verifyCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    next();
    return;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies[SESSION_COOKIE_NAME]) {
    next();
    return;
  }
  if (req.headers['x-requested-with'] === 'TaskFlow') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'CSRF validation failed.' });
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractTokenFromRequest(req);
  const user = getSessionUser(token);
  if (!user || !token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.user = user;
  req.sessionToken = token;
  next();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,30}$/;
const ALLOWED_LANGS = new Set<LanguageCode>(['en', 'hi', 'mr', 'gu', 'ta', 'kn']);

type OAuthProvider = 'google' | 'linkedin';

interface OAuthProfile {
  subject: string;
  email: string;
  fullName: string;
}

const OAUTH_PROVIDERS: Record<
  OAuthProvider,
  {
    authorizationUrl: string;
    tokenUrl: string;
    userInfoUrl: string;
    scope: string;
    clientIdEnv: string;
    clientSecretEnv: string;
    redirectUriEnv: string;
  }
> = {
  google: {
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    clientIdEnv: 'GOOGLE_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
    redirectUriEnv: 'GOOGLE_REDIRECT_URI',
  },
  linkedin: {
    authorizationUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    userInfoUrl: 'https://api.linkedin.com/v2/userinfo',
    scope: 'openid profile email',
    clientIdEnv: 'LINKEDIN_CLIENT_ID',
    clientSecretEnv: 'LINKEDIN_CLIENT_SECRET',
    redirectUriEnv: 'LINKEDIN_REDIRECT_URI',
  },
};

class OAuthAccountConflictError extends Error {}

function isOAuthProvider(value: string): value is OAuthProvider {
  return value === 'google' || value === 'linkedin';
}

function getOAuthConfiguration(provider: OAuthProvider) {
  const providerConfig = OAUTH_PROVIDERS[provider];
  const clientId = process.env[providerConfig.clientIdEnv]?.trim();
  const clientSecret = process.env[providerConfig.clientSecretEnv]?.trim();
  const configuredRedirectUri = process.env[providerConfig.redirectUriEnv]?.trim();
  let redirectUri = configuredRedirectUri || '';

  if (!redirectUri && process.env.APP_URL?.trim()) {
    try {
      const appOrigin = new URL(process.env.APP_URL).origin;
      redirectUri = new URL(`/api/auth/${provider}/callback`, appOrigin).toString();
    } catch {
      return null;
    }
  }

  if (!clientId || !clientSecret || !redirectUri) return null;

  return { ...providerConfig, clientId, clientSecret, redirectUri };
}

function setOAuthStateCookie(
  req: Request,
  res: Response,
  cookieName: string,
  value: string,
  maxAgeSeconds: number
): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers.origin?.startsWith('https://') ?? false);
  const parts = [
    `${cookieName}=${encodeURIComponent(value)}`,
    'Path=/api/auth',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttps) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function clearOAuthStateCookie(req: Request, res: Response, cookieName: string): void {
  setOAuthStateCookie(req, res, cookieName, '', 0);
}

function makeOAuthUsername(email: string): string {
  const db = getDb();
  let base = email
    .split('@')[0]
    .replace(/[^a-zA-Z0-9_.-]/g, '')
    .slice(0, 23);
  if (base.length < 3) base = 'user';

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : `${base.slice(0, 23)}-${crypto.randomBytes(3).toString('hex')}`;
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(candidate);
    if (!existing && USERNAME_RE.test(candidate)) return candidate;
  }
  throw new Error('Could not generate an available username for OAuth account.');
}

function findOrCreateOAuthUser(provider: OAuthProvider, profile: OAuthProfile): UserRow {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');

  try {
    const identity = db
      .prepare('SELECT user_id FROM auth_identities WHERE provider = ? AND subject = ?')
      .get(provider, profile.subject) as { user_id: number } | undefined;

    if (identity) {
      const user = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(identity.user_id) as UserRow | undefined;
      if (!user) throw new Error('OAuth identity is not attached to an account.');
      db.exec('COMMIT');
      return user;
    }

    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(profile.email);
    if (existingEmail) throw new OAuthAccountConflictError();

    const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const result = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role, preferred_language, avatar_color)
         VALUES (?, ?, ?, ?, 'project_manager', 'en', ?)`
      )
      .run(
        makeOAuthUsername(profile.email),
        profile.email,
        profile.fullName.slice(0, 80),
        hashPassword(crypto.randomBytes(32).toString('base64url')),
        avatarColor
      );
    const userId = Number(result.lastInsertRowid);

    db.prepare('INSERT INTO auth_identities (provider, subject, user_id) VALUES (?, ?, ?)').run(
      provider,
      profile.subject,
      userId
    );

    const user = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as unknown as UserRow | undefined;
    if (!user) throw new Error('OAuth account could not be loaded after creation.');
    db.exec('COMMIT');
    return user;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function startOAuth(provider: OAuthProvider) {
  return (req: Request, res: Response) => {
    const config = getOAuthConfiguration(provider);
    if (!config) {
      res.redirect('/?auth_error=provider_not_configured');
      return;
    }

    const state = crypto.randomBytes(32).toString('hex');
    setOAuthStateCookie(req, res, `taskflow_oauth_${provider}`, state, 600);
    const authorizationUrl = new URL(config.authorizationUrl);
    authorizationUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      scope: config.scope,
      state,
    }).toString();
    res.redirect(authorizationUrl.toString());
  };
}

function readOAuthProfile(provider: OAuthProvider, value: unknown): OAuthProfile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('OAuth provider returned an invalid user profile.');
  }
  const profile = value as Record<string, unknown>;
  const subject = typeof profile.sub === 'string' ? profile.sub.trim() : '';
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const fullName = typeof profile.name === 'string' ? profile.name.trim() : '';

  if (
    !subject ||
    !EMAIL_RE.test(email) ||
    profile.email_verified !== true ||
    !fullName
  ) {
    throw new Error(`${provider} did not return a verified email and complete profile.`);
  }
  return { subject, email, fullName };
}

function callbackOAuth(provider: OAuthProvider) {
  return async (req: Request, res: Response) => {
    const cookieName = `taskflow_oauth_${provider}`;
    const cookies = parseCookies(req.headers.cookie);
    const expectedState = cookies[cookieName] ?? '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const stateBuffer = Buffer.from(state);
    const expectedBuffer = Buffer.from(expectedState);
    const validState =
      stateBuffer.length > 0 &&
      stateBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(stateBuffer, expectedBuffer);

    if (!validState) {
      clearOAuthStateCookie(req, res, cookieName);
      res.redirect('/?auth_error=state_invalid');
      return;
    }

    if (typeof req.query.error === 'string') {
      clearOAuthStateCookie(req, res, cookieName);
      res.redirect('/?auth_error=provider_cancelled');
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const config = getOAuthConfiguration(provider);
    if (!config) {
      clearOAuthStateCookie(req, res, cookieName);
      res.redirect('/?auth_error=provider_not_configured');
      return;
    }
    if (!code) {
      clearOAuthStateCookie(req, res, cookieName);
      res.redirect('/?auth_error=oauth_failed');
      return;
    }

    try {
      const tokenResponse = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: config.redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!tokenResponse.ok) throw new Error('OAuth token exchange failed.');
      const tokenPayload: unknown = await tokenResponse.json();
      if (
        typeof tokenPayload !== 'object' ||
        tokenPayload === null ||
        typeof (tokenPayload as Record<string, unknown>).access_token !== 'string'
      ) {
        throw new Error('OAuth provider returned an invalid token response.');
      }

      const profileResponse = await fetch(config.userInfoUrl, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${(tokenPayload as { access_token: string }).access_token}`,
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!profileResponse.ok) throw new Error('OAuth profile request failed.');
      const profile = readOAuthProfile(provider, await profileResponse.json());
      const user = findOrCreateOAuthUser(provider, profile);
      const { token } = createSession(user.id);
      setSessionCookie(req, res, token);
      clearOAuthStateCookie(req, res, cookieName);
      res.redirect('/?oauth=success');
    } catch (error) {
      clearOAuthStateCookie(req, res, cookieName);
      if (error instanceof OAuthAccountConflictError) {
        res.redirect('/?auth_error=account_exists');
        return;
      }
      console.error(
        `[TaskFlow OAuth] ${provider} callback failed:`,
        error instanceof Error ? error.message : 'Unexpected error.'
      );
      res.redirect('/?auth_error=oauth_failed');
    }
  };
}

export function createAuthRouter(): Router {
  const router = express.Router();

  router.get('/google', startOAuth('google'));
  router.get('/google/callback', callbackOAuth('google'));
  router.get('/linkedin', startOAuth('linkedin'));
  router.get('/linkedin/callback', callbackOAuth('linkedin'));

  router.post('/register', (req, res) => {
    const db = getDb();
    const {
      full_name = '',
      email = '',
      username = '',
      password = '',
      confirm_password = '',
      role = 'project_manager',
      preferred_language = 'en',
      job_title = '',
    } = req.body ?? {};

    const cleanName = String(full_name).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanUsername = String(username).trim();
    const passStr = String(password);
    const confirmStr = String(confirm_password);
    const errors: Record<string, string> = {};

    if (cleanName.length < 2 || cleanName.length > 80) {
      errors.full_name = 'Full name must be between 2 and 80 characters.';
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      errors.email = 'Please enter a valid email address.';
    }
    if (!USERNAME_RE.test(cleanUsername)) {
      errors.username = 'Username must be 3-30 characters (letters, numbers, _, ., -).';
    }
    if (passStr.length < 8) {
      errors.password = 'Password must be at least 8 characters long.';
    }
    if (passStr !== confirmStr) {
      errors.confirm_password = 'Passwords do not match.';
    }

    if (Object.keys(errors).length > 0) {
      res.status(400).json({ error: Object.values(errors)[0], errors });
      return;
    }

    const existingEmail = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(cleanEmail);
    if (existingEmail) {
      res.status(409).json({
        error: 'An account with this email address already exists.',
        errors: { email: 'Email address is already registered.' },
      });
      return;
    }

    const existingUsername = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(cleanUsername);
    if (existingUsername) {
      res.status(409).json({
        error: 'This username is already taken.',
        errors: { username: 'Username is already taken.' },
      });
      return;
    }

    // Allow project_manager or team_member on public registration;
    // permit admin only for the very first user if explicitly requested.
    let assignedRole: UserRole = 'project_manager';
    if (role === 'team_member') {
      assignedRole = 'team_member';
    } else if (role === 'admin') {
      const adminCount = db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
        .get() as { cnt: number };
      assignedRole = adminCount.cnt === 0 ? 'admin' : 'project_manager';
    }

    const lang: LanguageCode = ALLOWED_LANGS.has(preferred_language)
      ? preferred_language
      : 'en';
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const passwordHash = hashPassword(passStr);

    const result = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role, preferred_language, avatar_color, job_title)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        cleanUsername,
        cleanEmail,
        cleanName,
        passwordHash,
        assignedRole,
        lang,
        color,
        String(job_title).trim().slice(0, 80)
      );

    const userRow = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(Number(result.lastInsertRowid)) as unknown as UserRow;

    const { token } = createSession(userRow.id);
    setSessionCookie(req, res, token);

    res.status(201).json({
      user: toSafeUser(userRow),
      token,
    });
  });

  router.post('/login', (req, res) => {
    const db = getDb();
    const { identifier = '', email = '', username = '', password = '' } = req.body ?? {};
    const loginKey = String(identifier || email || username).trim();
    const passStr = String(password);

    if (!loginKey || !passStr) {
      res.status(400).json({ error: 'Username/email and password are required.' });
      return;
    }

    const userRow = db
      .prepare('SELECT * FROM users WHERE email = ? OR username = ?')
      .get(loginKey.toLowerCase(), loginKey) as unknown as UserRow | undefined;

    if (!userRow || !verifyPassword(passStr, userRow.password_hash)) {
      res.status(401).json({ error: 'Invalid username/email or password.' });
      return;
    }

    const { token } = createSession(userRow.id);
    setSessionCookie(req, res, token);

    res.json({
      user: toSafeUser(userRow),
      token,
    });
  });

  router.post('/logout', (req: AuthenticatedRequest, res) => {
    const token = extractTokenFromRequest(req);
    if (token) {
      getDb().prepare('DELETE FROM sessions WHERE id = ?').run(token);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.patch('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const currentUser = req.user!;
    const {
      full_name,
      email,
      bio,
      job_title,
      phone,
      preferred_language,
    } = req.body ?? {};

    const nextName =
      full_name !== undefined ? String(full_name).trim() : currentUser.full_name;
    const nextEmail =
      email !== undefined ? String(email).trim().toLowerCase() : currentUser.email;
    const nextBio = bio !== undefined ? String(bio).trim().slice(0, 400) : currentUser.bio;
    const nextJobTitle =
      job_title !== undefined
        ? String(job_title).trim().slice(0, 80)
        : currentUser.job_title;
    const nextPhone =
      phone !== undefined ? String(phone).trim().slice(0, 30) : currentUser.phone;
    const nextLang: LanguageCode =
      preferred_language && ALLOWED_LANGS.has(preferred_language)
        ? preferred_language
        : currentUser.preferred_language;

    if (nextName.length < 2 || nextName.length > 80) {
      res.status(400).json({ error: 'Full name must be between 2 and 80 characters.' });
      return;
    }
    if (!EMAIL_RE.test(nextEmail)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const duplicate = db
      .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
      .get(nextEmail, currentUser.id);
    if (duplicate) {
      res.status(409).json({ error: 'This email address is already used by another account.' });
      return;
    }

    db.prepare(
      `UPDATE users
       SET full_name = ?, email = ?, bio = ?, job_title = ?, phone = ?, preferred_language = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    ).run(nextName, nextEmail, nextBio, nextJobTitle, nextPhone, nextLang, currentUser.id);

    const updated = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(currentUser.id) as unknown as UserRow;
    res.json({ user: toSafeUser(updated) });
  });

  router.post('/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const currentUser = req.user!;
    const {
      current_password = '',
      new_password = '',
      confirm_password = '',
    } = req.body ?? {};

    const userRow = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(currentUser.id) as unknown as UserRow | undefined;
    if (!userRow || !verifyPassword(String(current_password), userRow.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }
    if (String(new_password).length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      return;
    }
    if (String(new_password) !== String(confirm_password)) {
      res.status(400).json({ error: 'New passwords do not match.' });
      return;
    }

    const nextHash = hashPassword(String(new_password));
    db.prepare(
      `UPDATE users SET password_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
    ).run(nextHash, currentUser.id);

    // Rotate active sessions for security, keeping a fresh session for current caller
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(currentUser.id);
    const { token } = createSession(currentUser.id);
    setSessionCookie(req, res, token);

    res.json({ ok: true, token });
  });

  router.post('/forgot-password', (req, res) => {
    const db = getDb();
    const { email = '' } = req.body ?? {};
    const cleanEmail = String(email).trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    const user = db
      .prepare('SELECT id, username, email FROM users WHERE email = ?')
      .get(cleanEmail) as { id: number; username: string; email: string } | undefined;

    if (user) {
      const rawToken = crypto.randomBytes(24).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      db.prepare(
        'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
      ).run(user.id, tokenHash, expiresAt);
      console.info(
        `[TaskFlow Password Reset] Account ${user.username} (${user.email}) reset token (15m TTL): ${rawToken}`
      );
    }

    res.json({
      ok: true,
      message:
        'If an account matches that email, a password reset token has been generated. Check your configured email service or server logs.',
    });
  });

  router.post('/reset-password', (req, res) => {
    const db = getDb();
    const { token = '', new_password = '', confirm_password = '' } = req.body ?? {};
    const rawToken = String(token).trim();
    if (!rawToken) {
      res.status(400).json({ error: 'Reset token is required.' });
      return;
    }
    if (String(new_password).length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      return;
    }
    if (String(new_password) !== String(confirm_password)) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const resetRow = db
      .prepare('SELECT * FROM password_resets WHERE token_hash = ? AND used = 0')
      .get(tokenHash) as
      | { id: number; user_id: number; expires_at: string; used: number }
      | undefined;

    if (!resetRow || new Date(resetRow.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ error: 'Reset token is invalid or has expired.' });
      return;
    }

    const nextHash = hashPassword(String(new_password));
    db.prepare(
      `UPDATE users SET password_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
    ).run(nextHash, resetRow.user_id);
    db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(resetRow.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(resetRow.user_id);

    res.json({ ok: true, message: 'Password has been reset. You may now sign in.' });
  });

  // Search registered users (for adding project members)
  router.get('/users', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const q = String(req.query.q ?? '').trim();
    const like = `%${q}%`;
    const rows = q
      ? db
          .prepare(
            `SELECT id, username, email, full_name, role, preferred_language, avatar_color, bio, job_title, phone, created_at, updated_at
             FROM users
             WHERE username LIKE ? OR full_name LIKE ? OR email LIKE ?
             ORDER BY full_name ASC
             LIMIT 30`
          )
          .all(like, like, like)
      : db
          .prepare(
            `SELECT id, username, email, full_name, role, preferred_language, avatar_color, bio, job_title, phone, created_at, updated_at
             FROM users
             ORDER BY full_name ASC
             LIMIT 30`
          )
          .all();
    res.json({ users: rows });
  });

  return router;
}
