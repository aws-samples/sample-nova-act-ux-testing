// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

import React, { useState } from 'react';

// Tab 1: Overview
import SummaryCards from './SummaryCards';
import OverallSuccessRate from './OverallSuccessRate';
import ErrorBreakdown from './ErrorBreakdown';
import ErrorAdjustedRate from './ErrorAdjustedRate';

// Tab 2: Granularity & Method Analysis
import SuccessByGranularity from './SuccessByGranularity';
import SuccessByMethod from './SuccessByMethod';
import MethodGranularityHeatmap from './MethodGranularityHeatmap';
import ErrorsByGranularity from './ErrorsByGranularity';

// Tab 3: Performance & Efficiency
import DurationByGranularity from './DurationByGranularity';
import StepDurationAnalysis from './StepDurationAnalysis';
import FlowDurationSteps from './FlowDurationSteps';
import EfficiencyPerStep from './EfficiencyPerStep';

// Tab 4: Task Drilldown
import PerTaskSuccess from './PerTaskSuccess';
import TaskDetail from './TaskDetail';

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'granularity', label: 'Granularity & Methods' },
  { key: 'performance', label: 'Performance & Efficiency' },
  { key: 'tasks', label: 'Task Drilldown' },
];

const Dashboard = ({ stats, flows, tasks, errors }) => {
  const [activeTab, setActiveTab] = useState('overview');
  const [selectedTask, setSelectedTask] = useState(null);

  const rawData = flows?.rawData || {};
  const errorList = errors?.errors || [];
  const taskList = tasks?.tasks || [];

  return (
    <div className="max-w-7xl mx-auto">
      {/* Tab bar */}
      <div className="mb-6 border-b border-gray-200 px-6">
        <div className="flex space-x-8">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => {
                setActiveTab(tab.key);
                setSelectedTask(null);
              }}
              className={`py-2 px-1 border-b-2 font-medium text-sm transition-colors ${
                activeTab === tab.key
                  ? 'border-blue-500 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-6 space-y-6">
        {/* ── Tab 1: Overview ─────────────────────────────────── */}
        {activeTab === 'overview' && (
          <>
            <SummaryCards stats={stats} />
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <OverallSuccessRate stats={stats} />
              <ErrorAdjustedRate stats={stats} />
            </div>
            <ErrorBreakdown errorDistribution={stats?.errorDistribution} />
          </>
        )}

        {/* ── Tab 2: Granularity & Method Analysis ────────────── */}
        {activeTab === 'granularity' && (
          <>
            <SuccessByGranularity flowSuccessRate={stats?.flowSuccessRate} />
            <SuccessByMethod byMethod={stats?.byMethod} />
            <MethodGranularityHeatmap rawData={rawData} />
            <ErrorsByGranularity errors={errorList} />
          </>
        )}

        {/* ── Tab 3: Performance & Efficiency ─────────────────── */}
        {activeTab === 'performance' && (
          <>
            <DurationByGranularity rawData={rawData} />
            <StepDurationAnalysis rawData={rawData} />
            <FlowDurationSteps rawData={rawData} />
            <EfficiencyPerStep rawData={rawData} />
          </>
        )}

        {/* ── Tab 4: Task Drilldown ───────────────────────────── */}
        {activeTab === 'tasks' && (
          <>
            {selectedTask ? (
              <TaskDetail
                task={selectedTask}
                onBack={() => setSelectedTask(null)}
              />
            ) : (
              <PerTaskSuccess
                tasks={taskList}
                onSelectTask={setSelectedTask}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default Dashboard;
