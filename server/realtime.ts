import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { extractTokenFromRequest, getSessionUser } from './auth.ts';
import { getDb } from './db.ts';
import { isProjectMember } from './permissions.ts';
import type { SafeUser } from './types.ts';

interface AuthedSocket extends WebSocket {
  user?: SafeUser;
  subscribedProjects?: Set<number>;
  isAlive?: boolean;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private userSockets = new Map<number, Set<AuthedSocket>>();
  private projectRooms = new Map<number, Set<AuthedSocket>>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private deadlineTimer: ReturnType<typeof setInterval> | null = null;

  attach(server: Server): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      const urlPath = (req.url || '').split('?')[0];
      if (urlPath !== '/ws') {
        return;
      }

      const token = this.resolveToken(req);
      const user = getSessionUser(token);
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        const authedWs = ws as AuthedSocket;
        authedWs.user = user;
        authedWs.subscribedProjects = new Set<number>();
        authedWs.isAlive = true;
        this.registerSocket(authedWs);
        this.wss!.emit('connection', authedWs, req);
      });
    });

    this.wss.on('connection', (ws: AuthedSocket) => {
      ws.send(
        JSON.stringify({
          type: 'connection:ready',
          payload: { userId: ws.user?.id, username: ws.user?.username },
          timestamp: new Date().toISOString(),
        })
      );

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            type?: string;
            projectId?: number;
          };
          if (!ws.user) return;

          if (msg.type === 'join_project' && typeof msg.projectId === 'number') {
            if (!isProjectMember(ws.user.id, msg.projectId, ws.user.role)) {
              ws.send(
                JSON.stringify({
                  type: 'error',
                  payload: { message: 'Forbidden: you are not a member of this project.' },
                })
              );
              return;
            }
            this.joinProjectRoom(ws, msg.projectId);
            ws.send(
              JSON.stringify({
                type: 'project:joined',
                projectId: msg.projectId,
                timestamp: new Date().toISOString(),
              })
            );
          } else if (msg.type === 'leave_project' && typeof msg.projectId === 'number') {
            this.leaveProjectRoom(ws, msg.projectId);
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
          }
        } catch {
          ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid message format.' } }));
        }
      });

      ws.on('close', () => {
        this.unregisterSocket(ws);
      });
    });

    this.heartbeatTimer = setInterval(() => {
      if (!this.wss) return;
      for (const client of this.wss.clients) {
        const authed = client as AuthedSocket;
        if (authed.isAlive === false) {
          this.unregisterSocket(authed);
          authed.terminate();
          continue;
        }
        authed.isAlive = false;
        authed.ping();
      }
    }, 30000);

    // Run initial deadline reminder sweep and schedule every 60s
    this.scanApproachingDeadlines();
    this.deadlineTimer = setInterval(() => {
      this.scanApproachingDeadlines();
    }, 60000);
  }

  private resolveToken(req: IncomingMessage): string | null {
    const expressLikeReq = req as unknown as import('express').Request;
    const fromHeaderOrCookie = extractTokenFromRequest(expressLikeReq);
    if (fromHeaderOrCookie) return fromHeaderOrCookie;

    try {
      const parsed = new URL(req.url || '', 'http://localhost');
      return parsed.searchParams.get('token');
    } catch {
      return null;
    }
  }

  private registerSocket(ws: AuthedSocket): void {
    const userId = ws.user!.id;
    let set = this.userSockets.get(userId);
    if (!set) {
      set = new Set();
      this.userSockets.set(userId, set);
    }
    set.add(ws);
  }

  private joinProjectRoom(ws: AuthedSocket, projectId: number): void {
    let room = this.projectRooms.get(projectId);
    if (!room) {
      room = new Set();
      this.projectRooms.set(projectId, room);
    }
    room.add(ws);
    ws.subscribedProjects?.add(projectId);
  }

  private leaveProjectRoom(ws: AuthedSocket, projectId: number): void {
    const room = this.projectRooms.get(projectId);
    if (room) {
      room.delete(ws);
      if (room.size === 0) this.projectRooms.delete(projectId);
    }
    ws.subscribedProjects?.delete(projectId);
  }

  private unregisterSocket(ws: AuthedSocket): void {
    if (ws.user) {
      const set = this.userSockets.get(ws.user.id);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.userSockets.delete(ws.user.id);
      }
    }
    if (ws.subscribedProjects) {
      for (const projectId of ws.subscribedProjects) {
        const room = this.projectRooms.get(projectId);
        if (room) {
          room.delete(ws);
          if (room.size === 0) this.projectRooms.delete(projectId);
        }
      }
      ws.subscribedProjects.clear();
    }
  }

  broadcastToProject(projectId: number, event: string, payload: unknown): void {
    const room = this.projectRooms.get(projectId);
    if (!room) return;
    const message = JSON.stringify({
      type: event,
      projectId,
      payload,
      timestamp: new Date().toISOString(),
    });
    for (const client of room) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  sendToUser(userId: number, event: string, payload: unknown): void {
    const set = this.userSockets.get(userId);
    if (!set) return;
    const message = JSON.stringify({
      type: event,
      payload,
      timestamp: new Date().toISOString(),
    });
    for (const client of set) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  scanApproachingDeadlines(): number {
    try {
      const db = getDb();
      const today = new Date().toISOString().slice(0, 10);
      const twoDaysLater = new Date(Date.now() + 2 * 86400 * 1000).toISOString().slice(0, 10);

      const tasks = db
        .prepare(
          `SELECT t.id, t.title, t.due_date, t.project_id, t.assigned_to, p.title AS project_title
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE t.status != 'Done'
             AND t.assigned_to IS NOT NULL
             AND t.due_date IS NOT NULL
             AND t.due_date >= ?
             AND t.due_date <= ?`
        )
        .all(today, twoDaysLater) as Array<{
        id: number;
        title: string;
        due_date: string;
        project_id: number;
        assigned_to: number;
        project_title: string;
      }>;

      let created = 0;
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO notifications
         (recipient_id, actor_id, project_id, task_id, type, title, message, event_key)
         VALUES (?, NULL, ?, ?, 'deadline_approaching', ?, ?, ?)`
      );

      for (const task of tasks) {
        const eventKey = `deadline:${task.id}:${task.due_date}`;
        const title = 'Deadline Approaching';
        const message = `Task "${task.title}" in ${task.project_title} is due on ${task.due_date}.`;
        const result = insertStmt.run(
          task.assigned_to,
          task.project_id,
          task.id,
          title,
          message,
          eventKey
        );
        if (result.changes > 0) {
          created += 1;
          const notif = db
            .prepare('SELECT * FROM notifications WHERE id = ?')
            .get(Number(result.lastInsertRowid));
          this.sendToUser(task.assigned_to, 'notification:created', { notification: notif });
        }
      }
      return created;
    } catch {
      return 0;
    }
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.deadlineTimer) {
      clearInterval(this.deadlineTimer);
      this.deadlineTimer = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    this.userSockets.clear();
    this.projectRooms.clear();
  }
}

export const realtimeHub = new RealtimeHub();
