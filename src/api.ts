let memoryToken: string | null = null;

export function setInMemoryToken(token: string | null) {
  memoryToken = token;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'TaskFlow',
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin',
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    const errMsg =
      (data && (data.error || data.message)) || `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & { status?: number; data?: unknown };
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data as T;
}

export type WsEventHandler = (msg: {
  type: string;
  projectId?: number;
  payload?: Record<string, unknown>;
  timestamp?: string;
}) => void;

class TaskFlowSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private activeProjectId: number | null = null;
  private onEvent: WsEventHandler | null = null;
  private onStatusChange: ((connected: boolean) => void) | null = null;
  private shouldRun = false;

  connect(onEvent: WsEventHandler, onStatusChange: (connected: boolean) => void) {
    this.onEvent = onEvent;
    this.onStatusChange = onStatusChange;
    this.shouldRun = true;
    this.openSocket();
  }

  private openSocket() {
    if (!this.shouldRun) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenQuery = memoryToken ? `?token=${encodeURIComponent(memoryToken)}` : '';
    const url = `${proto}//${window.location.host}/ws${tokenQuery}`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.onStatusChange?.(true);
        if (this.activeProjectId) {
          this.send({ type: 'join_project', projectId: this.activeProjectId });
        }
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data);
          this.onEvent?.(parsed);
        } catch {
          // ignore malformed payload
        }
      };

      ws.onclose = () => {
        this.onStatusChange?.(false);
        this.ws = null;
        if (this.shouldRun) {
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => this.openSocket(), 2500);
        }
      };

      ws.onerror = () => {
        this.onStatusChange?.(false);
      };
    } catch {
      this.onStatusChange?.(false);
    }
  }

  joinProject(projectId: number | null) {
    if (this.activeProjectId && this.activeProjectId !== projectId) {
      this.send({ type: 'leave_project', projectId: this.activeProjectId });
    }
    this.activeProjectId = projectId;
    if (projectId) {
      this.send({ type: 'join_project', projectId });
    }
  }

  private send(payload: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  disconnect() {
    this.shouldRun = false;
    this.activeProjectId = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.onStatusChange?.(false);
  }
}

export const socketClient = new TaskFlowSocket();
