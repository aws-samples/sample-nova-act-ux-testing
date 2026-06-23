// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from 'recharts';
import { fmt1, median, granLabel } from '../utils/chartHelpers';

/**
 * For each instruction: duration / num_steps = seconds per browser step.
 * Group by granularity, compute mean + median.
 */
function computeEfficiency(rawData) {
  const byGran = {}; // gran → number[]

  Object.values(rawData || {}).forEach((task) => {
    Object.values(task.methods || {}).forEach((mData) => {
      Object.entries(mData.granularities || {}).forEach(([gran, gData]) => {
        if (gData.status !== 'success') return;
        const results = gData.resultsSummary?.results || gData.results || [];
        if (!byGran[gran]) byGran[gran] = [];
        results.forEach((r) => {
          const dur = r.metadata?.duration;
          const steps = r.metadata?.num_steps;
          if (dur != null && steps > 0) {
            byGran[gran].push(dur / steps);
          }
        });
      });
    });
  });

  return Object.entries(byGran)
    .map(([gran, vals]) => ({
      gran,
      label: granLabel(gran),
      mean: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0,
      median: median(vals),
    }))
    .sort((a, b) => a.gran.localeCompare(b.gran));
}

const EfficiencyPerStep = ({ rawData }) => {
  const data = computeEfficiency(rawData);

  if (data.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Efficiency per Step</h3>
        <p className="text-gray-500 text-sm mt-2">No data available.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">
        Efficiency: Duration per Browser Step
      </h3>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} />
            <YAxis tickFormatter={(v) => `${fmt1(v)}s`} />
            <Tooltip formatter={(v) => `${fmt1(v)}s`} />
            <Legend />
            <Bar dataKey="mean" name="Mean" fill="#3b82f6" />
            <Bar dataKey="median" name="Median" fill="#22c55e" />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default EfficiencyPerStep;
