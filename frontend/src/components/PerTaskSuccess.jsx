// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from 'recharts';
import { rateColor, fmt1 } from '../utils/chartHelpers';

const PerTaskSuccess = ({ tasks, onSelectTask }) => {
  if (!tasks || tasks.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-6">
        <h3 className="text-lg font-semibold">Per-Task Success</h3>
        <p className="text-gray-500 text-sm mt-2">No task data available.</p>
      </div>
    );
  }

  const sorted = [...tasks].sort((a, b) => b.successRate - a.successRate);

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">Success Rate by Task</h3>

      <div style={{ height: Math.max(300, sorted.length * 28) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={sorted} layout="vertical" margin={{ left: 40 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              type="number"
              domain={[0, 100]}
              tickFormatter={(v) => `${v}%`}
            />
            <YAxis
              type="category"
              dataKey="taskName"
              width={220}
              tick={{ fontSize: 10, cursor: 'pointer' }}
              onClick={(e) => {
                const task = sorted.find((t) => t.taskName === e.value);
                if (task && onSelectTask) onSelectTask(task);
              }}
            />
            <Tooltip
              formatter={(v, _, { payload }) =>
                `${fmt1(v)}% (${payload.successfulFlows}/${payload.totalFlows})`
              }
            />
            <Bar
              dataKey="successRate"
              name="Success Rate"
              cursor="pointer"
              onClick={(data) => onSelectTask && onSelectTask(data)}
            >
              {sorted.map((t, i) => (
                <Cell key={i} fill={rateColor(t.successRate)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default PerTaskSuccess;
