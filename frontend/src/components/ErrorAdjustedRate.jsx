// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React from 'react';
import { fmt1 } from '../utils/chartHelpers';

const ErrorAdjustedRate = ({ stats }) => {
  if (!stats) return null;

  const raw = stats.pass_rate;
  const adjusted = stats.adjustedSuccessRate;

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      <h3 className="text-lg font-semibold mb-2">Error-Adjusted Success Rate</h3>
      <p className="text-xs text-gray-500 mb-4">
        Excludes infrastructure failures (rate limits, API key errors, browser
        crashes) to show the agent's true capability.
      </p>

      <div className="grid grid-cols-2 gap-4">
        <div className="bg-red-50 rounded-lg p-4 text-center">
          <div className="text-3xl font-bold text-red-600">{fmt1(raw)}%</div>
          <div className="text-sm text-gray-600 mt-1">Raw Success Rate</div>
        </div>
        <div className="bg-green-50 rounded-lg p-4 text-center">
          <div className="text-3xl font-bold text-green-600">
            {fmt1(adjusted)}%
          </div>
          <div className="text-sm text-gray-600 mt-1">
            Infra-Error Adjusted
          </div>
        </div>
      </div>
    </div>
  );
};

export default ErrorAdjustedRate;
