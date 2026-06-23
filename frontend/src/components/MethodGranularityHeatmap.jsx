// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import { granLabel } from '../utils/chartHelpers';

/**
 * Build the method × granularity matrix from rawData (GET /flows → rawData).
 * rawData shape: { task_id: { methods: { method: { granularities: { gran: { status } } } } } }
 */
function buildMatrix(rawData) {
  const matrix = {}; // method → gran → { success, total }
  const grans = new Set();

  Object.values(rawData || {}).forEach((task) => {
    Object.entries(task.methods || {}).forEach(([method, mData]) => {
      if (!matrix[method]) matrix[method] = {};
      Object.entries(mData.granularities || {}).forEach(([gran, gData]) => {
        grans.add(gran);
        if (!matrix[method][gran]) matrix[method][gran] = { success: 0, total: 0 };
        matrix[method][gran].total += 1;
        if (gData.status === 'success') matrix[method][gran].success += 1;
      });
    });
  });

  const granList = [...grans].sort();
  const methods = Object.keys(matrix).sort();
  return { matrix, granList, methods };
}

function cellColor(rate) {
  if (rate == null) return 'bg-gray-100 text-gray-400';
  if (rate >= 80) return 'bg-green-600 text-white';
  if (rate >= 50) return 'bg-green-400 text-white';
  if (rate >= 25) return 'bg-yellow-300 text-gray-900';
  if (rate > 0) return 'bg-orange-300 text-gray-900';
  return 'bg-red-600 text-white';
}

const MethodGranularityHeatmap = ({ rawData }) => {
  const { matrix, granList, methods } = buildMatrix(rawData);

  if (methods.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold mb-2">Method × Granularity Heatmap</h3>
        <p className="text-gray-500 text-sm">No flow data available to build heatmap.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">
        Success Rate: Method × Granularity
      </h3>

      <div className="overflow-x-auto">
        <table className="text-xs w-full">
          <thead>
            <tr>
              <th className="text-left px-2 py-1 font-medium text-gray-700 sticky left-0 bg-white">
                Method
              </th>
              {granList.map((g) => (
                <th key={g} className="px-2 py-1 font-medium text-gray-700 text-center">
                  {granLabel(g)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {methods.map((m) => (
              <tr key={m}>
                <td className="px-2 py-1 font-medium sticky left-0 bg-white whitespace-nowrap">
                  {m}
                </td>
                {granList.map((g) => {
                  const cell = matrix[m]?.[g];
                  const rate =
                    cell && cell.total > 0
                      ? Math.round((cell.success / cell.total) * 100)
                      : null;
                  return (
                    <td
                      key={g}
                      className={`px-2 py-1 text-center font-medium ${cellColor(rate)}`}
                    >
                      {rate != null ? `${rate}%` : ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-3 mt-4 text-xs text-gray-600">
        <span>Legend:</span>
        <span className="inline-block w-4 h-4 bg-red-600 rounded" /> 0%
        <span className="inline-block w-4 h-4 bg-orange-300 rounded" /> 1-24%
        <span className="inline-block w-4 h-4 bg-yellow-300 rounded" /> 25-49%
        <span className="inline-block w-4 h-4 bg-green-400 rounded" /> 50-79%
        <span className="inline-block w-4 h-4 bg-green-600 rounded" /> 80-100%
      </div>
    </div>
  );
};

export default MethodGranularityHeatmap;
