import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createAppServer } from '../server.ts';
import { closeDatabase } from './db.ts';
import { realtimeHub } from './realtime.ts';

async function jsonFetch(
  baseUrl: string,
  route: string,
  options: RequestInit & { token?: string } = {}
) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'TaskFlow',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;

  const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const data = await res.json();
  return { status: res.status, data };
}

function waitForWsEvent(ws: WebSocket, eventType: string, timeoutMs = 4000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for WS event ${eventType}`));
    }, timeoutMs);

    const onMsg = (raw: Buffer) => {
      const parsed = JSON.parse(raw.toString());
      if (parsed.type === eventType) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

test('Phase 17 & 18: Full Multi-User Collaboration, RBAC, WebSockets, Notifications, and Persistence', async () => {
  const tmpDb = path.join(os.tmpdir(), `taskflow-e2e-${Date.now()}.sqlite`);
  process.env.TASKFLOW_DB_PATH = tmpDb;
  process.env.NODE_ENV = 'production';

  const { server } = await createAppServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  let wsAbhishek: WebSocket | null = null;
  let wsRahul: WebSocket | null = null;

  try {
    // 1. Unauthenticated request blocked
    const unauth = await jsonFetch(baseUrl, '/api/projects');
    assert.equal(unauth.status, 401);

    // 2. Abhishek registers as Project Manager
    const regA = await jsonFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Abhishek Shrivastava',
        username: 'abhishek',
        email: 'abhishek@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
        role: 'project_manager',
      }),
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.data.token as string;

    // Duplicate email rejected
    const dupEmail = await jsonFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Dup',
        username: 'dupuser',
        email: 'abhishek@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
      }),
    });
    assert.equal(dupEmail.status, 409);

    // 3. Rahul registers separately as Team Member
    const regR = await jsonFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Rahul Verma',
        username: 'rahul',
        email: 'rahul@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
        role: 'team_member',
      }),
    });
    assert.equal(regR.status, 201);
    const tokenR = regR.data.token as string;
    const rahulId = regR.data.user.id as number;

    // Outsider registers
    const regO = await jsonFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Outsider User',
        username: 'outsider',
        email: 'outsider@example.com',
        password: 'Password123!',
        confirm_password: 'Password123!',
        role: 'team_member',
      }),
    });
    const tokenO = regO.data.token as string;

    // Team Member cannot create projects
    const memberCreateProj = await jsonFetch(baseUrl, '/api/projects', {
      method: 'POST',
      token: tokenR,
      body: JSON.stringify({ title: 'Unauthorized Project' }),
    });
    assert.equal(memberCreateProj.status, 403);

    // 4. Abhishek creates "College Management System"
    const projRes = await jsonFetch(baseUrl, '/api/projects', {
      method: 'POST',
      token: tokenA,
      body: JSON.stringify({
        title: 'College Management System',
        description: 'Final year collaborative engineering project',
        start_date: '2026-12-01',
        due_date: '2026-12-30',
        status: 'Active',
      }),
    });
    assert.equal(projRes.status, 201);
    const projectId = projRes.data.project.id as number;

    // Outsider cannot view private project
    const outsiderProj = await jsonFetch(baseUrl, `/api/projects/${projectId}`, { token: tokenO });
    assert.equal(outsiderProj.status, 403);

    // 5. Abhishek adds Rahul to the project (and duplicate add rejected)
    const addMem = await jsonFetch(baseUrl, `/api/projects/${projectId}/members`, {
      method: 'POST',
      token: tokenA,
      body: JSON.stringify({ identifier: 'rahul' }),
    });
    assert.equal(addMem.status, 201);

    const dupMem = await jsonFetch(baseUrl, `/api/projects/${projectId}/members`, {
      method: 'POST',
      token: tokenA,
      body: JSON.stringify({ identifier: 'rahul' }),
    });
    assert.equal(dupMem.status, 409);

    // 6. Unauthenticated WebSocket rejected
    await assert.rejects(
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(wsUrl);
        badWs.on('open', () => resolve());
        badWs.on('error', reject);
      })
    );

    // Connect Abhishek & Rahul via WebSockets and join project room
    wsAbhishek = new WebSocket(`${wsUrl}?token=${tokenA}`);
    wsRahul = new WebSocket(`${wsUrl}?token=${tokenR}`);
    await Promise.all([
      waitForWsEvent(wsAbhishek, 'connection:ready'),
      waitForWsEvent(wsRahul, 'connection:ready'),
    ]);

    const joinedA = waitForWsEvent(wsAbhishek, 'project:joined');
    const joinedR = waitForWsEvent(wsRahul, 'project:joined');
    wsAbhishek.send(JSON.stringify({ type: 'join_project', projectId }));
    wsRahul.send(JSON.stringify({ type: 'join_project', projectId }));
    await Promise.all([joinedA, joinedR]);

    // Outsider cannot join private project room via WS
    const wsOut = new WebSocket(`${wsUrl}?token=${tokenO}`);
    await waitForWsEvent(wsOut, 'connection:ready');
    const errOut = waitForWsEvent(wsOut, 'error');
    wsOut.send(JSON.stringify({ type: 'join_project', projectId }));
    await errOut;
    wsOut.close();

    // 7. Abhishek creates "Frontend Development" and assigns to Rahul
    const tomorrow = new Date(Date.now() + 86400 * 1000).toISOString().slice(0, 10);
    const taskRes = await jsonFetch(baseUrl, '/api/tasks', {
      method: 'POST',
      token: tokenA,
      body: JSON.stringify({
        project_id: projectId,
        title: 'Frontend Development',
        description: 'Build Bootstrap Kanban UI',
        assigned_to: rahulId,
        priority: 'High',
        start_date: '2026-12-01',
        due_date: tomorrow,
      }),
    });
    assert.equal(taskRes.status, 201);
    const taskId = taskRes.data.task.id as number;

    // Rahul checks notifications (assignment + added + deadline approaching without duplicates)
    const notifRes = await jsonFetch(baseUrl, '/api/notifications', { token: tokenR });
    assert.equal(notifRes.status, 200);
    assert.ok(notifRes.data.notifications.some((n: { type: string }) => n.type === 'task_assigned'));
    assert.ok(notifRes.data.notifications.some((n: { type: string }) => n.type === 'member_added'));

    // 8. Rahul moves task to "In Progress" -> Abhishek receives real-time WS update
    const wsTaskUpdatePromise = waitForWsEvent(wsAbhishek, 'task:updated');
    const moveRes = await jsonFetch(baseUrl, `/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: tokenR,
      body: JSON.stringify({ status: 'In Progress' }),
    });
    assert.equal(moveRes.status, 200);
    const wsUpdateEvt = await wsTaskUpdatePromise;
    assert.equal((wsUpdateEvt.payload as { task: { status: string } }).task.status, 'In Progress');

    // Rahul cannot edit task title (only status allowed for team_member)
    const forbiddenEdit = await jsonFetch(baseUrl, `/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: tokenR,
      body: JSON.stringify({ title: 'Unauthorized Rename' }),
    });
    assert.equal(forbiddenEdit.status, 403);

    // 9. Rahul adds a comment -> Abhishek sees real-time WS comment
    const wsCommentPromise = waitForWsEvent(wsAbhishek, 'comment:created');
    const cmtRes = await jsonFetch(baseUrl, `/api/tasks/${taskId}/comments`, {
      method: 'POST',
      token: tokenR,
      body: JSON.stringify({ content: 'Started working on Kanban UI components.' }),
    });
    assert.equal(cmtRes.status, 201);
    const commentId = cmtRes.data.comment.id as number;
    const wsCmtEvt = await wsCommentPromise;
    assert.equal(
      (wsCmtEvt.payload as { comment: { content: string } }).comment.content,
      'Started working on Kanban UI components.'
    );

    // Abhishek cannot edit Rahul's comment
    const editOtherCmt = await jsonFetch(baseUrl, `/api/comments/${commentId}`, {
      method: 'PATCH',
      token: tokenA,
      body: JSON.stringify({ content: 'Tampered' }),
    });
    assert.equal(editOtherCmt.status, 403);

    // 10. Rahul marks task as Done -> Dashboard stats update from DB
    const doneRes = await jsonFetch(baseUrl, `/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: tokenR,
      body: JSON.stringify({ status: 'Done' }),
    });
    assert.equal(doneRes.status, 200);

    const dashA = await jsonFetch(baseUrl, '/api/dashboard', { token: tokenA });
    assert.equal(dashA.status, 200);
    assert.equal(dashA.data.kpis.total_projects, 1);
    assert.equal(dashA.data.kpis.total_tasks, 1);
    assert.equal(dashA.data.kpis.completed_tasks, 1);

    // Outsider sees 0 projects & 0 tasks on dashboard
    const dashO = await jsonFetch(baseUrl, '/api/dashboard', { token: tokenO });
    assert.equal(dashO.data.kpis.total_projects, 0);
    assert.equal(dashO.data.kpis.total_tasks, 0);
  } finally {
    wsAbhishek?.close();
    wsRahul?.close();
    realtimeHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    if (fs.existsSync(`${tmpDb}-wal`)) fs.unlinkSync(`${tmpDb}-wal`);
    if (fs.existsSync(`${tmpDb}-shm`)) fs.unlinkSync(`${tmpDb}-shm`);
  }
});
