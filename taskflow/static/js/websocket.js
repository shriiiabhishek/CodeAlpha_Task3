document.addEventListener('DOMContentLoaded', () => {
  const board = document.getElementById('kanban-board');
  if (!board) return;
  const projectId = board.dataset.projectId;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}/ws/projects/${projectId}/`);

  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === 'task:updated' || msg.type === 'task:created' || msg.type === 'task:deleted') {
      window.location.reload();
    }
  };
});
