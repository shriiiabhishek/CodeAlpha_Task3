function getCookie(name) {
  const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
  return match ? decodeURIComponent(match[2]) : '';
}

document.addEventListener('DOMContentLoaded', () => {
  let draggedId = null;
  document.querySelectorAll('.task-card').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      draggedId = card.dataset.taskId;
      e.dataTransfer.setData('text/plain', draggedId);
    });
  });

  document.querySelectorAll('.kanban-col').forEach((col) => {
    col.addEventListener('dragover', (e) => e.preventDefault());
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      const taskId = e.dataTransfer.getData('text/plain') || draggedId;
      const newStatus = col.dataset.status;
      const card = document.querySelector(`.task-card[data-task-id="${taskId}"]`);
      const prevParent = card ? card.parentElement : null;
      if (!card || !newStatus) return;

      col.appendChild(card);
      try {
        const res = await fetch(`/api/tasks/${taskId}/`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': getCookie('csrftoken'),
          },
          body: JSON.stringify({ status: newStatus }),
        });
        if (!res.ok) throw new Error('Failed to save status change');
      } catch (err) {
        if (prevParent) prevParent.appendChild(card);
        console.error(err);
      }
    });
  });
});
