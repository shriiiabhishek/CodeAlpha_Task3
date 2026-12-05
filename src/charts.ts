import Chart from 'chart.js/auto';

const chartRegistry = new Map<string, Chart>();

function destroyIfExists(id: string) {
  const existing = chartRegistry.get(id);
  if (existing) {
    existing.destroy();
    chartRegistry.delete(id);
  }
}

export interface DashboardChartsData {
  project_progress: Array<{ id: number; title: string; total: number; done: number; percent: number }>;
  status_distribution: Record<string, number>;
  priority_distribution: Record<string, number>;
  team_completion: Array<{
    id: number;
    full_name: string;
    username: string;
    assigned: number;
    completed: number;
    pending: number;
  }>;
}

export function renderDashboardCharts(
  charts: DashboardChartsData,
  labels: {
    statusLabels: string[];
    priorityLabels: string[];
    completed: string;
    pending: string;
    progressPct: string;
  }
) {
  const fontFamily = "'DM Sans', system-ui, sans-serif";

  // 1. Project Progress Bar Chart
  const projCanvas = document.getElementById('chart-project-progress') as HTMLCanvasElement | null;
  if (projCanvas) {
    destroyIfExists('project-progress');
    const items = charts.project_progress;
    const chart = new Chart(projCanvas, {
      type: 'bar',
      data: {
        labels: items.length ? items.map((p) => (p.title.length > 18 ? p.title.slice(0, 18) + '…' : p.title)) : ['—'],
        datasets: [
          {
            label: labels.progressPct,
            data: items.length ? items.map((p) => p.percent) : [0],
            backgroundColor: '#4F46E5',
            borderRadius: 6,
            maxBarThickness: 32,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, max: 100, ticks: { font: { family: fontFamily } }, grid: { color: '#F1F5F9' } },
          x: { ticks: { font: { family: fontFamily } }, grid: { display: false } },
        },
      },
    });
    chartRegistry.set('project-progress', chart);
  }

  // 2. Task Status Distribution Doughnut Chart
  const statusCanvas = document.getElementById('chart-status-dist') as HTMLCanvasElement | null;
  if (statusCanvas) {
    destroyIfExists('status-dist');
    const sd = charts.status_distribution;
    const values = [sd['To Do'] || 0, sd['In Progress'] || 0, sd['In Review'] || 0, sd['Done'] || 0];
    const chart = new Chart(statusCanvas, {
      type: 'doughnut',
      data: {
        labels: labels.statusLabels,
        datasets: [
          {
            data: values,
            backgroundColor: ['#94A3B8', '#4F46E5', '#D97706', '#16A34A'],
            borderWidth: 2,
            borderColor: '#FFFFFF',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '64%',
        plugins: {
          legend: { position: 'bottom', labels: { font: { family: fontFamily, size: 12 }, boxWidth: 12 } },
        },
      },
    });
    chartRegistry.set('status-dist', chart);
  }

  // 3. Task Priority Distribution Bar Chart
  const prioCanvas = document.getElementById('chart-priority-dist') as HTMLCanvasElement | null;
  if (prioCanvas) {
    destroyIfExists('priority-dist');
    const pd = charts.priority_distribution;
    const values = [pd.Low || 0, pd.Medium || 0, pd.High || 0, pd.Urgent || 0];
    const chart = new Chart(prioCanvas, {
      type: 'bar',
      data: {
        labels: labels.priorityLabels,
        datasets: [
          {
            data: values,
            backgroundColor: ['#64748B', '#0284C7', '#D97706', '#DC2626'],
            borderRadius: 6,
            maxBarThickness: 36,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { precision: 0, font: { family: fontFamily } }, grid: { color: '#F1F5F9' } },
          x: { ticks: { font: { family: fontFamily } }, grid: { display: false } },
        },
      },
    });
    chartRegistry.set('priority-dist', chart);
  }

  // 4. Team Task Completion Stacked Bar Chart
  const teamCanvas = document.getElementById('chart-team-stats') as HTMLCanvasElement | null;
  if (teamCanvas) {
    destroyIfExists('team-stats');
    const tm = charts.team_completion;
    const chart = new Chart(teamCanvas, {
      type: 'bar',
      data: {
        labels: tm.length ? tm.map((m) => m.full_name.split(' ')[0]) : ['—'],
        datasets: [
          {
            label: labels.completed,
            data: tm.length ? tm.map((m) => m.completed || 0) : [0],
            backgroundColor: '#16A34A',
            borderRadius: 4,
            maxBarThickness: 28,
          },
          {
            label: labels.pending,
            data: tm.length ? tm.map((m) => m.pending || 0) : [0],
            backgroundColor: '#CBD5E1',
            borderRadius: 4,
            maxBarThickness: 28,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { font: { family: fontFamily, size: 12 }, boxWidth: 12 } },
        },
        scales: {
          x: { stacked: true, ticks: { font: { family: fontFamily } }, grid: { display: false } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0, font: { family: fontFamily } }, grid: { color: '#F1F5F9' } },
        },
      },
    });
    chartRegistry.set('team-stats', chart);
  }
}

export function destroyDashboardCharts() {
  for (const chart of chartRegistry.values()) {
    chart.destroy();
  }
  chartRegistry.clear();
}
