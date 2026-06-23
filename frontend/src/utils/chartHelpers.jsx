// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

/**
 * Shared helpers for chart components.
 */

/** Color a success-rate value: green ≥50%, yellow ≥25%, red <25% */
export function rateColor(rate) {
  if (rate >= 50) return '#22c55e';
  if (rate >= 25) return '#f59e0b';
  return '#ef4444';
}

/** Tailwind text class for a success-rate value */
export function rateTextClass(rate) {
  if (rate >= 50) return 'text-green-600';
  if (rate >= 25) return 'text-yellow-600';
  return 'text-red-600';
}

/** Format a number with one decimal */
export function fmt1(n) {
  return Number(n).toFixed(1);
}

/** Compute median of a sorted numeric array */
export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Classify error type as infra or agent */
export function isInfraError(errorType) {
  return ['rate_limit', 'invalid_api_key', 'browser_start_failed'].includes(
    errorType
  );
}

/** Granularity display label */
export function granLabel(key) {
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
