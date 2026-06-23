// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from 'recharts';
import { fmt1, granLabel } from '../utils/chartHelpers';

const COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6'];

/**
 * Compute per-flow aggregates from rawData (successful flows only).
 * Uses total_duration, total_steps, num_instructions when available on the
 * flow object, otherwise derives from the results array.
 */
function computeFlowStats(rawData) {
  const byGran = {}; // gran → { durations[], steps[], instructions[] }

  Object.values(rawData || {}).forEach((task) => {
    Object.values(task.methods || {}).forEach((mData) => {
      Object.entries(mData.granularities || {}).forEach(([gran, gData]) => {
        if (gData.status !== 'success') return;
        if (!byGran[gran])
          byGran[gran] = { durations: [], steps: [], instructions: [] };

        const results =
          gData.resultsSummary?.results || gData.results || [];
        const totalDur = results.reduce(
          (s, r) => s + (r.metadata?.duration || 0),
          0
        );
        const totalSteps = results.reduce(
          (s, r) => s + (r.metadata?.num_steps || 0),
          0
        );
        byGran[gran].durations.push(totalDur);
        byGran[gran].steps.push(totalSteps);
        byGran[gran].instructions.push(results.length);
      });
    });
  });

  return Object.entries(byGran)
    .map(([gran, d]) => {
      const avg = (arr) =>
        arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
      return {
        gran,
        label: granLabel(gran),
        avgDuration: avg(d.durations),
        minDuration: d.durations.length ? Math.min(...d.durations) : 0,
        maxDuration: d.durations.length ? Math.max(...d.durations) : 0,
        avgSteps: avg(d.steps),
        minSteps: d.steps.length ? Math.min(...d.steps) : 0,
        maxSteps: d.steps.length ? Math.max(...d.steps) : 0,
        avgInstructions: avg(d.instructions),
        minInstructions: d.instructions.length
          ? Math.min(...d.instructions)
          : 0,
        maxInstructions: d.instructions.length
          ? Math.max(...d.instructions)
          : 0,
      };
    })
    .sort((a, b) => a.gran.localeCompare(b.gran));
}

const MiniChart = ({ data, dataKey, title, unit }) => (
  <div>
    <h4 className="text-sm font-medium text-gray-600 mb-2">{title}</h4>
    <div className="h-48">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 10 }} />
          <YAxis tickFormatter={(v) => `${fmt1(v)}${unit}`} />
          <Tooltip formatter={(v) => `${fmt1(v)}${unit}`} />
          <Bar dataKey={dataKey} name={title}>
            {data.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  </div>
);

const FlowDurationSteps = ({ rawData }) => {
  const data = computeFlowStats(rawData);

  if (data.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Flow Duration & Steps</h3>
        <p className="text-gray-500 text-sm mt-2">No successful flow data.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">Flow Duration & Steps</h3>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <MiniChart
          data={data}
          dataKey="avgDuration"
          title="Avg Total Flow Duration"
          unit="s"
          colors={COLORS}
        />
        <MiniChart
          data={data}
          dataKey="avgSteps"
          title="Avg Browser Steps / Flow"
          unit=""
          colors={COLORS}
        />
        <MiniChart
          data={data}
          dataKey="avgInstructions"
          title="Avg Instructions / Flow"
          unit=""
          colors={COLORS}
        />
      </div>
    </div>
  );
};

export default FlowDurationSteps;
