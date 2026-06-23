// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import { fmt1, median, granLabel } from '../utils/chartHelpers';

/**
 * Compute duration stats from rawData (successful flows only).
 * rawData: { task_id: { methods: { m: { granularities: { g: { status, resultsSummary } } } } } }
 */
function computeDurationStats(rawData) {
  const byGran = {}; // gran → { durations[], steps[] }

  Object.values(rawData || {}).forEach((task) => {
    Object.values(task.methods || {}).forEach((mData) => {
      Object.entries(mData.granularities || {}).forEach(([gran, gData]) => {
        if (gData.status !== 'success') return;
        const results =
          gData.resultsSummary?.results || gData.results || [];
        if (!byGran[gran]) byGran[gran] = { durations: [], steps: [] };
        results.forEach((r) => {
          const dur = r.metadata?.duration;
          const steps = r.metadata?.num_steps;
          if (dur != null) byGran[gran].durations.push(dur);
          if (steps != null) byGran[gran].steps.push(steps);
        });
      });
    });
  });

  return Object.entries(byGran)
    .map(([gran, d]) => {
      const avgDur =
        d.durations.length > 0
          ? d.durations.reduce((a, b) => a + b, 0) / d.durations.length
          : 0;
      const medDur = median(d.durations);
      const avgSteps =
        d.steps.length > 0
          ? d.steps.reduce((a, b) => a + b, 0) / d.steps.length
          : 0;
      return {
        gran,
        label: granLabel(gran),
        avgDuration: avgDur,
        medianDuration: medDur,
        avgSteps,
      };
    })
    .sort((a, b) => a.gran.localeCompare(b.gran));
}

const DurationByGranularity = ({ rawData }) => {
  const rows = computeDurationStats(rawData);

  if (rows.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Duration by Granularity</h3>
        <p className="text-gray-500 text-sm mt-2">
          No successful flow data available.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">Duration by Granularity</h3>
      <div className="border border-gray-200 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="text-left px-4 py-2 font-medium text-gray-700">
                Granularity
              </th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">
                Avg Duration
              </th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">
                Median Duration
              </th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">
                Avg Steps
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={r.gran}>
                <td className="px-4 py-2">{r.label}</td>
                <td className="px-4 py-2 text-right">{fmt1(r.avgDuration)}s</td>
                <td className="px-4 py-2 text-right">
                  {fmt1(r.medianDuration)}s
                </td>
                <td className="px-4 py-2 text-right">{fmt1(r.avgSteps)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default DurationByGranularity;
