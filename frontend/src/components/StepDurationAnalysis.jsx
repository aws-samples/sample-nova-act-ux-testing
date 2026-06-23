// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from 'recharts';
import { fmt1, median, granLabel } from '../utils/chartHelpers';

const COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6'];

/**
 * Collect all instruction durations from successful flows.
 */
function collectDurations(rawData) {
  const all = [];
  const byGran = {};

  Object.values(rawData || {}).forEach((task) => {
    Object.values(task.methods || {}).forEach((mData) => {
      Object.entries(mData.granularities || {}).forEach(([gran, gData]) => {
        if (gData.status !== 'success') return;
        const results = gData.resultsSummary?.results || gData.results || [];
        if (!byGran[gran]) byGran[gran] = [];
        results.forEach((r) => {
          const dur = r.metadata?.duration;
          if (dur != null) {
            all.push(dur);
            byGran[gran].push(dur);
          }
        });
      });
    });
  });

  return { all, byGran };
}

/**
 * Build histogram bins from an array of durations.
 */
function buildHistogram(durations, binSize = 10) {
  if (durations.length === 0) return [];
  const max = Math.ceil(Math.max(...durations) / binSize) * binSize;
  const bins = [];
  for (let lo = 0; lo < max; lo += binSize) {
    const hi = lo + binSize;
    const count = durations.filter((d) => d >= lo && d < hi).length;
    bins.push({ range: `${lo}-${hi}`, count });
  }
  return bins;
}

const StepDurationAnalysis = ({ rawData }) => {
  const { all, byGran } = collectDurations(rawData);

  if (all.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Step Duration Analysis</h3>
        <p className="text-gray-500 text-sm mt-2">No duration data available.</p>
      </div>
    );
  }

  const histData = buildHistogram(all);
  const meanAll = all.reduce((a, b) => a + b, 0) / all.length;
  const medAll = median(all);

  // Avg step duration by granularity
  const granStats = Object.entries(byGran)
    .map(([gran, durs]) => {
      const mean = durs.reduce((a, b) => a + b, 0) / durs.length;
      const min = Math.min(...durs);
      const max = Math.max(...durs);
      return { gran, label: granLabel(gran), mean, min, max };
    })
    .sort((a, b) => a.gran.localeCompare(b.gran));

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6 space-y-6">
      <h3 className="text-lg font-semibold">Step Duration Analysis</h3>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Histogram */}
        <div>
          <h4 className="text-sm font-medium text-gray-600 mb-2">
            Step Duration Distribution (Median: {fmt1(medAll)}s, Mean:{' '}
            {fmt1(meanAll)}s)
          </h4>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={histData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="range" tick={{ fontSize: 10 }} />
                <YAxis />
                <Tooltip />
                <Bar dataKey="count" fill="#3b82f6" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Avg step duration by granularity */}
        <div>
          <h4 className="text-sm font-medium text-gray-600 mb-2">
            Avg Step Duration by Granularity
          </h4>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={granStats}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v) => `${v}s`} />
                <Tooltip formatter={(v) => `${fmt1(v)}s`} />
                <Bar dataKey="mean" name="Avg Duration">
                  {granStats.map((_, i) => (
                    <Cell key={i} fill={COLORS[i % COLORS.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};

export default StepDurationAnalysis;
