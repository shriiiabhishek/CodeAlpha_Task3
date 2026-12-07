import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from '../server.ts';
import { closeDatabase, getDb } from './db.ts';
import { realtimeHub } from './realtime.ts';

test('empty manager dashboard can load a one-time sample workspace', async () => {
  const tmpDb = path.join(os.tmpdir(), `taskflow-demo-${Date.now()}.sqlite`);
  const previousDbPath = process.env.TASKFLOW_DB_PATH;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.TASKFLOW_DB_PATH = tmpDb;
  process.env.NODE_ENV = 'production';

  const { server } = await createAppServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Sample Manager',
        username: 'samplemanager',
        email: 'sample-manager@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
      }),
    });
    assert.equal(registration.status, 201);
    const { token } = (await registration.json()) as { token: string };
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const emptyDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers });
    assert.equal((await emptyDashboard.json()).demo_available, true);

    const seeded = await fetch(`${baseUrl}/api/demo/seed`, { method: 'POST', headers });
    assert.equal(seeded.status, 201);
    assert.deepEqual((await seeded.json()).created, { projects: 2, tasks: 5 });

    const dashboard = await fetch(`${baseUrl}/api/dashboard`, { headers });
    const data = (await dashboard.json()) as {
      demo_available: boolean;
      kpis: { total_projects: number; total_tasks: number; completed_tasks: number };
      charts: { team_completion: Array<{ assigned: number }> };
    };
    assert.equal(data.demo_available, false);
    assert.equal(data.kpis.total_projects, 2);
    assert.equal(data.kpis.total_tasks, 5);
    assert.equal(data.kpis.completed_tasks, 1);
    assert.equal(data.charts.team_completion[0].assigned, 5);

    const seedAgain = await fetch(`${baseUrl}/api/demo/seed`, { method: 'POST', headers });
    assert.equal(seedAgain.status, 409);
    assert.equal(
      (getDb().prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number }).count,
      2
    );
    const invalidTaskDates = getDb()
      .prepare('SELECT COUNT(*) AS count FROM tasks WHERE due_date < start_date')
      .get() as { count: number };
    assert.equal(invalidTaskDates.count, 0);

    const memberRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Sample Member',
        username: 'samplemember',
        email: 'sample-member@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
        role: 'team_member',
      }),
    });
    const { token: memberToken } = (await memberRegistration.json()) as { token: string };
    const memberSeed = await fetch(`${baseUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(memberSeed.status, 403);
  } finally {
    realtimeHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (previousDbPath === undefined) delete process.env.TASKFLOW_DB_PATH;
    else process.env.TASKFLOW_DB_PATH = previousDbPath;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    if (fs.existsSync(`${tmpDb}-wal`)) fs.unlinkSync(`${tmpDb}-wal`);
    if (fs.existsSync(`${tmpDb}-shm`)) fs.unlinkSync(`${tmpDb}-shm`);
  }
});
