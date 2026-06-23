// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from 'recharts';
import { isInfraError, granLabel } from '../utils/chartHelpers';

/**
 * Group errors by granularity, split into agent vs infra.
 * errors: array from GET /errors → { errorType, granularity, ... }
 */
function groupErrors(errors) {
  const map = {}; // gran → { agent, infra }
  (errors || []).forEach((e) => {
    const g = e.granularity || 'unknown';
    if (!map[g]) map[g] = { gran: g, label: granLabel(g), agent: 0, infra: 0 };
    if (isInfraError(e.errorType)) {
      map[g].infra += 1;
    } else {
      map[g].agent += 1;
    }
  });
  return Object.values(map).sort((a, b) => a.gran.localeCompare(b.gran));
}

const ErrorsByGranularity = ({ errors }) => {
  const data = groupErrors(errors);

  if (data.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Errors by Granularity</h3>
        <p className="text-gray-500 text-sm mt-2">No error data available.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">
        Error Breakdown by Granularity
      </h3>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} />
            <YAxis />
            <Tooltip />
            <Legend />
            <Bar dataKey="agent" name="Agent Error" stackId="a" fill="#ef4444" />
            <Bar dataKey="infra" name="Infra Error" stackId="a" fill="#f59e0b" />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default ErrorsByGranularity;
