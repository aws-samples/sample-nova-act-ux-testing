// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';

const cards = [
  { key: 'unique_tasks', label: 'Unique Tasks' },
  { key: 'total_flows', label: 'Total Flows' },
  { key: 'pass_rate', label: 'Overall Success', suffix: '%' },
  { key: 'unique_methods', label: 'Unique Methods' },
];

const SummaryCards = ({ stats }) => {
  if (!stats) return null;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {cards.map(({ key, label, suffix }) => (
        <div
          key={key}
          className="bg-white rounded-lg border border-gray-200 p-5 text-center"
        >
          <div className="text-3xl font-bold text-gray-900">
            {stats[key] != null ? stats[key] : '—'}
            {suffix && stats[key] != null ? suffix : ''}
          </div>
          <div className="text-sm text-gray-500 mt-1">{label}</div>
        </div>
      ))}
    </div>
  );
};

export default SummaryCards;
