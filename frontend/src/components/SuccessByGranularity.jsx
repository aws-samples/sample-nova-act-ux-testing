// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from 'recharts';
import { rateColor, fmt1, granLabel } from '../utils/chartHelpers';

const SuccessByGranularity = ({ flowSuccessRate }) => {
  if (!flowSuccessRate) return null;

  const rows = Object.entries(flowSuccessRate).map(([gran, d]) => {
    const total = d.success + (d.delayed || 0) + d.failed;
    const rate = total > 0 ? (d.success / total) * 100 : 0;
    return { gran, label: granLabel(gran), total, success: d.success, rate };
  });

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-4">
        Success Rate by Instruction Granularity
      </h3>

      {/* Bar chart */}
      <div className="h-64 mb-6">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} />
            <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} />
            <Tooltip
              formatter={(v) => `${fmt1(v)}%`}
              labelFormatter={(l) => l}
            />
            <Bar dataKey="rate" name="Success Rate">
              {rows.map((r, i) => (
                <Cell key={i} fill={rateColor(r.rate)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Table */}
      <div className="border border-gray-200 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="text-left px-4 py-2 font-medium text-gray-700">Granularity</th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">Total</th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">Success</th>
              <th className="text-right px-4 py-2 font-medium text-gray-700">Rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={r.gran}>
                <td className="px-4 py-2">{r.label}</td>
                <td className="px-4 py-2 text-right">{r.total}</td>
                <td className="px-4 py-2 text-right">{r.success}</td>
                <td className="px-4 py-2 text-right font-medium">
                  {fmt1(r.rate)}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default SuccessByGranularity;
