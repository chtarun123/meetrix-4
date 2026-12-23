const API = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const TOKEN_KEY = 'meetrix_token';
const WORKSPACE_KEY = 'meetrix_workspace_id';

let unauthorizedHandler = null;
export function setUnauthorizedHandler(fn) { unauthorizedHandler = fn; }

export function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}
export function getSavedWorkspaceId() { return localStorage.getItem(WORKSPACE_KEY) || ''; }
export function setSavedWorkspaceId(id) {
  if (id) localStorage.setItem(WORKSPACE_KEY, id);
  else localStorage.removeItem(WORKSPACE_KEY);
}

async function request(url, options = {}) {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${API}${url}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && unauthorizedHandler && !url.startsWith('/auth/login') && !url.startsWith('/auth/register')) {
    unauthorizedHandler();
  }
  if (!response.ok) throw new Error(data.message || data.error || 'Request failed');
  return data;
}

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

// Auth
export const register = body => request('/auth/register', json('POST', body));
export const login = body => request('/auth/login', json('POST', body));
export const getMe = () => request('/auth/me');

// Workspaces & meeting groups
export const getWorkspaces = () => request('/workspaces');
export const createWorkspace = body => request('/workspaces', json('POST', body));
export const joinWorkspace = joinCode => request('/workspaces/join', json('POST', { joinCode }));
export const getWorkspace = id => request(`/workspaces/${id}`);
export const updateWorkspace = (id, body) => request(`/workspaces/${id}`, json('PATCH', body));
export const deleteWorkspace = id => request(`/workspaces/${id}`, { method: 'DELETE' });
export const rotateJoinCode = id => request(`/workspaces/${id}/rotate-code`, { method: 'POST' });
export const addMember = (id, email, role) => request(`/workspaces/${id}/members`, json('POST', { email, role }));
export const updateMemberRole = (id, userId, role) => request(`/workspaces/${id}/members/${userId}`, json('PATCH', { role }));
export const removeMember = (id, userId) => request(`/workspaces/${id}/members/${userId}`, { method: 'DELETE' });
export const getWorkspaceContext = (id, workflowId = '') =>
  request(`/workspaces/${id}/context${workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : ''}`);
export const getWorkspaceTimeline = id => request(`/workspaces/${id}/timeline`);

// Workflows
export const getWorkflows = workspaceId => request(`/workflows?workspaceId=${encodeURIComponent(workspaceId)}`);
export const createWorkflow = body => request('/workflows', json('POST', body));
export const updateWorkflow = (id, body) => request(`/workflows/${id}`, json('PATCH', body));
export const deleteWorkflow = id => request(`/workflows/${id}`, { method: 'DELETE' });

// Meetings
export const getMeetings = (workspaceId, workflowId = '') => {
  const params = new URLSearchParams();
  if (workspaceId) params.set('workspaceId', workspaceId);
  if (workflowId) params.set('workflowId', workflowId);
  return request(`/meetings?${params.toString()}`);
};
export const getMeeting = id => request(`/meetings/${id}`);
export const deleteMeeting = id => request(`/meetings/${id}`, { method: 'DELETE' });
export const uploadMeeting = form => request('/meetings/upload', { method: 'POST', body: form });
export const analyzeTranscript = body => request('/meetings/transcript', json('POST', body));
export const updateSpeakers = (id, mapping = {}, rejectedIds = []) =>
  request(`/meetings/${id}/speakers`, json('PATCH', { mapping, rejectedIds }));
export const suggestSpeakers = id => request(`/meetings/${id}/speakers/suggest`, { method: 'POST' });
export const extractMeetingTasks = id => request(`/meetings/${id}/tasks/extract`, { method: 'POST' });
export const acceptSummary = id => request(`/meetings/${id}/summary/accept`, { method: 'POST' });
export const editSummary = (id, body) => request(`/meetings/${id}/summary`, json('PATCH', body));
export const regenerateSummary = (id, prompt) => request(`/meetings/${id}/summary/regenerate`, json('POST', { prompt }));
export const updateReport = (id, report) => request(`/meetings/${id}/report`, json('PATCH', { report }));

// Tasks
export const getMyTasks = () => request('/tasks/my');
export const getTasks = (workspaceId, status = '') => {
  const params = new URLSearchParams();
  if (workspaceId) params.set('workspaceId', workspaceId);
  if (status) params.set('status', status);
  return request(`/tasks?${params.toString()}`);
};
export const createTask = body => request('/tasks', json('POST', body));
export const updateTask = (id, body) => request(`/tasks/${id}`, json('PATCH', body));
export const deleteTask = id => request(`/tasks/${id}`, { method: 'DELETE' });
