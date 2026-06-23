// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from 'recharts';
import { rateColor, fmt1 } from '../utils/chartHelpers';

const SuccessByMethod = ({ byMethod }) => {
  if (!byMethod) return null;

  const rows = Object.entries(byMethod)
    .map(([method, d]) => ({
      method,
      total: d.total,
      success: d.success,
      rate: d.successRate,
    }))
    .sort((a, b) => b.rate - a.rate);

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">Success Rate by Method</h3>

      <div style={{ height: Math.max(300, rows.length * 28) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ left: 30 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              type="number"
              domain={[0, 100]}
              tickFormatter={(v) => `${v}%`}
            />
            <YAxis
              type="category"
              dataKey="method"
              width={160}
              tick={{ fontSize: 11 }}
            />
            <Tooltip
              formatter={(v, _, { payload }) =>
                `${fmt1(v)}% (${payload.success}/${payload.total})`
              }
            />
            <Bar dataKey="rate" name="Success Rate">
              {rows.map((r, i) => (
                <Cell key={i} fill={rateColor(r.rate)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default SuccessByMethod;
