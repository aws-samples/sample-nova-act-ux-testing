// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

/**
 * Data Service — single entry point for loading dashboard data.
 *
 * Calls the real API. No mock data — if the API is unavailable, errors surface.
 */

import {
  fetchStats,
  fetchFlows,
  fetchTasks,
  fetchErrors,
} from './apiService';

// ── Infra error types (used for agent vs infra classification) ──────────
export const INFRA_ERROR_TYPES = new Set([
  'rate_limit',
  'invalid_api_key',
  'browser_start_failed',
]);

export const isInfraError = (errorType) => INFRA_ERROR_TYPES.has(errorType);

/**
 * Load everything the dashboard needs.
 * Returns { stats, flows, tasks, errors }.
 * Throws on failure — no fallback.
 */
export async function loadDashboardData() {
  const [stats, flows, tasks, errors] = await Promise.all([
    fetchStats(),
    fetchFlows(),
    fetchTasks(),
    fetchErrors(),
  ]);
  return { stats, flows, tasks, errors };
}
