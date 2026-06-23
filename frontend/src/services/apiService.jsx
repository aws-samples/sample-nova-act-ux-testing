// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

/**
 * API Service for Nova Act Dashboard
 *
 * Calls the ApiHandler Lambda behind API Gateway.
 * All requests include the Cognito JWT for authentication.
 */

import { getIdToken } from './authService';

const API_BASE = import.meta.env.VITE_API_URL || '';

async function request(path, opts = {}) {
  if (!API_BASE) {
    throw new Error(
      'API base URL not configured. Set REACT_APP_API_BASE_URL in .env'
    );
  }

  // Get auth token
  const token = await getIdToken();
  if (!token) {
    throw new Error('Not authenticated. Please sign in.');
  }

  const url = `${API_BASE}${path}`;
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: token,
    },
    ...opts,
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('Session expired. Please sign in again.');
  }

  if (!res.ok) {
    throw new Error(`API ${res.status}: ${res.statusText} — ${path}`);
  }
  return res.json();
}

/** GET /stats */
export const fetchStats = () => request('/stats');

/** GET /flows */
export const fetchFlows = () => request('/flows');

/** GET /tasks */
export const fetchTasks = () => request('/tasks');

/** GET /errors */
export const fetchErrors = (errorType) => {
  const qs = errorType ? `?error_type=${encodeURIComponent(errorType)}` : '';
  return request(`/errors${qs}`);
};

/** GET /flows/{task_id}/{flow_id} */
export const fetchFlowDetail = (taskId, flowId) => {
  const encodedTask = encodeURIComponent(taskId);
  const encodedFlow = encodeURIComponent(flowId);
  return request(`/flows/${encodedTask}/${encodedFlow}`);
};
