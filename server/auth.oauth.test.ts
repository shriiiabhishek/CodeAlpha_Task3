import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from '../server.ts';
import { closeDatabase, getDb } from './db.ts';
import { realtimeHub } from './realtime.ts';

test('Google and LinkedIn OAuth use state validation and create verified accounts safely', async () => {
  const tmpDb = path.join(os.tmpdir(), `taskflow-oauth-${Date.now()}.sqlite`);
  const envKeys = [
    'TASKFLOW_DB_PATH',
    'NODE_ENV',
    'APP_URL',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REDIRECT_URI',
    'LINKEDIN_CLIENT_ID',
    'LINKEDIN_CLIENT_SECRET',
    'LINKEDIN_REDIRECT_URI',
  ];
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;

  for (const key of envKeys) delete process.env[key];
  process.env.TASKFLOW_DB_PATH = tmpDb;
  process.env.NODE_ENV = 'production';

  let server: Awaited<ReturnType<typeof createAppServer>>['server'] | undefined;

  try {
    const app = await createAppServer();
    server = app.server;
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const unconfigured = await fetch(`${baseUrl}/api/auth/google`, { redirect: 'manual' });
    assert.equal(unconfigured.status, 302);
    assert.equal(
      unconfigured.headers.get('location'),
      '/?auth_error=provider_not_configured'
    );

    process.env.APP_URL = 'https://taskflow.example';
    process.env.GOOGLE_CLIENT_ID = 'google-client';
    process.env.GOOGLE_CLIENT_SECRET = 'google-secret';

    const googleStart = await fetch(`${baseUrl}/api/auth/google`, { redirect: 'manual' });
    const googleAuthorization = new URL(googleStart.headers.get('location')!);
    assert.equal(googleAuthorization.origin, 'https://accounts.google.com');
    assert.equal(
      googleAuthorization.searchParams.get('redirect_uri'),
      'https://taskflow.example/api/auth/google/callback'
    );

    const linkedinUnconfigured = await fetch(`${baseUrl}/api/auth/linkedin`, {
      redirect: 'manual',
    });
    assert.equal(linkedinUnconfigured.status, 302);
    assert.equal(
      linkedinUnconfigured.headers.get('location'),
      '/?auth_error=provider_not_configured'
    );

    process.env.LINKEDIN_CLIENT_ID = 'linkedin-client';
    process.env.LINKEDIN_CLIENT_SECRET = 'linkedin-secret';
    const googleState = googleAuthorization.searchParams.get('state')!;
    const googleCookie = googleStart.headers
      .get('set-cookie')!
      .match(/taskflow_oauth_google=([^;]*)/)![1];

    const invalidState = await fetch(
      `${baseUrl}/api/auth/google/callback?code=unused&state=invalid`,
      {
        headers: { cookie: `taskflow_oauth_google=${googleCookie}` },
        redirect: 'manual',
      }
    );
    assert.equal(invalidState.headers.get('location'), '/?auth_error=state_invalid');

    const linkedinStart = await fetch(`${baseUrl}/api/auth/linkedin`, { redirect: 'manual' });
    const linkedinAuthorization = new URL(linkedinStart.headers.get('location')!);
    assert.equal(linkedinAuthorization.origin, 'https://www.linkedin.com');
    assert.equal(
      linkedinAuthorization.searchParams.get('redirect_uri'),
      'https://taskflow.example/api/auth/linkedin/callback'
    );

    let emailVerified = true;
    globalThis.fetch = async (input, init) => {
      const requestedUrl = input instanceof Request ? input.url : input.toString();
      if (
        requestedUrl === 'https://oauth2.googleapis.com/token' ||
        requestedUrl === 'https://www.linkedin.com/oauth/v2/accessToken'
      ) {
        return new Response(JSON.stringify({ access_token: 'provider-access-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (
        requestedUrl === 'https://openidconnect.googleapis.com/v1/userinfo' ||
        requestedUrl === 'https://api.linkedin.com/v2/userinfo'
      ) {
        const google = requestedUrl.includes('googleapis.com');
        return new Response(
          JSON.stringify({
            sub: google ? 'google-subject-1' : 'linkedin-subject-1',
            email: 'OAuth.User@example.com',
            email_verified: emailVerified,
            name: 'OAuth User',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const googleCallback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=google-code&state=${googleState}`,
      {
        headers: { cookie: `taskflow_oauth_google=${googleCookie}` },
        redirect: 'manual',
      }
    );
    assert.equal(googleCallback.headers.get('location'), '/?oauth=success');
    const sessionCookie = googleCallback.headers
      .get('set-cookie')!
      .match(/taskflow_session=([^;,]+)/)![1];
    const currentUser = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: `taskflow_session=${sessionCookie}` },
    });
    assert.equal(currentUser.status, 200);
    assert.equal((await currentUser.json()).user.email, 'oauth.user@example.com');
    assert.equal(
      (getDb()
        .prepare('SELECT COUNT(*) AS count FROM auth_identities')
        .get() as { count: number }).count,
      1
    );

    const repeatGoogleStart = await fetch(`${baseUrl}/api/auth/google`, { redirect: 'manual' });
    const repeatGoogleAuthorization = new URL(repeatGoogleStart.headers.get('location')!);
    const repeatGoogleCookie = repeatGoogleStart.headers
      .get('set-cookie')!
      .match(/taskflow_oauth_google=([^;]*)/)![1];
    const repeatGoogleCallback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=google-code&state=${repeatGoogleAuthorization.searchParams.get('state')}`,
      {
        headers: { cookie: `taskflow_oauth_google=${repeatGoogleCookie}` },
        redirect: 'manual',
      }
    );
    assert.equal(repeatGoogleCallback.headers.get('location'), '/?oauth=success');

    emailVerified = false;
    const unverifiedStart = await fetch(`${baseUrl}/api/auth/google`, { redirect: 'manual' });
    const unverifiedAuthorization = new URL(unverifiedStart.headers.get('location')!);
    const unverifiedCookie = unverifiedStart.headers
      .get('set-cookie')!
      .match(/taskflow_oauth_google=([^;]*)/)![1];
    const unverifiedCallback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=google-code&state=${unverifiedAuthorization.searchParams.get('state')}`,
      {
        headers: { cookie: `taskflow_oauth_google=${unverifiedCookie}` },
        redirect: 'manual',
      }
    );
    assert.equal(unverifiedCallback.headers.get('location'), '/?auth_error=oauth_failed');

    emailVerified = true;
    const linkedinCookie = linkedinStart.headers
      .get('set-cookie')!
      .match(/taskflow_oauth_linkedin=([^;]*)/)![1];
    const linkedinState = linkedinAuthorization.searchParams.get('state')!;
    const conflictingEmail = await originalFetch(
      `${baseUrl}/api/auth/linkedin/callback?code=linkedin-code&state=${linkedinState}`,
      {
        headers: { cookie: `taskflow_oauth_linkedin=${linkedinCookie}` },
        redirect: 'manual',
      }
    );
    assert.equal(conflictingEmail.headers.get('location'), '/?auth_error=account_exists');
    assert.equal(
      (getDb()
        .prepare('SELECT COUNT(*) AS count FROM auth_identities')
        .get() as { count: number }).count,
      1
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    realtimeHub.close();
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    closeDatabase();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    if (fs.existsSync(`${tmpDb}-wal`)) fs.unlinkSync(`${tmpDb}-wal`);
    if (fs.existsSync(`${tmpDb}-shm`)) fs.unlinkSync(`${tmpDb}-shm`);
  }
});
