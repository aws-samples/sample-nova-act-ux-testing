// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
import React, { useState, useEffect } from 'react';
import { fetchFlowDetail } from '../services/apiService';
import { fmt1 } from '../utils/chartHelpers';

const TaskDetail = ({ task, onBack }) => {
  const [flowDetail, setFlowDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedFlow, setSelectedFlow] = useState(null);

  const loadFlowDetail = async (taskId, flowId) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchFlowDetail(taskId, flowId);
      setFlowDetail(data);
    } catch (err) {
      setError(err.message);
      setFlowDetail(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedFlow) {
      loadFlowDetail(selectedFlow.taskId, selectedFlow.flowId);
    }
  }, [selectedFlow]);

  if (!task) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <button
            onClick={onBack}
            className="text-blue-600 hover:text-blue-800 text-sm mb-2 flex items-center gap-1"
          >
            ← Back to Task List
          </button>
          <h3 className="text-xl font-semibold">
            {task.taskName?.replace(/_/g, ' ')}
          </h3>
          <p className="text-gray-500 text-sm">Task ID: {task.taskId}</p>
        </div>
        <div className="text-right">
          <div
            className={`text-2xl font-bold ${
              task.successRate >= 50
                ? 'text-green-600'
                : task.successRate >= 25
                ? 'text-yellow-600'
                : 'text-red-600'
            }`}
          >
            {fmt1(task.successRate)}%
          </div>
          <div className="text-sm text-gray-500">Success Rate</div>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-4">
        <div className="bg-gray-50 p-4 rounded-lg text-center">
          <div className="text-2xl font-bold text-blue-600">
            {task.totalFlows}
          </div>
          <div className="text-sm text-gray-600">Total Flows</div>
        </div>
        <div className="bg-gray-50 p-4 rounded-lg text-center">
          <div className="text-2xl font-bold text-green-600">
            {task.successfulFlows}
          </div>
          <div className="text-sm text-gray-600">Successful</div>
        </div>
        <div className="bg-gray-50 p-4 rounded-lg text-center">
          <div className="text-2xl font-bold text-red-600">
            {task.failedFlows}
          </div>
          <div className="text-sm text-gray-600">Failed</div>
        </div>
      </div>

      {/* Prompt to select a flow */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <p className="text-sm text-blue-800">
          To view step-level details, enter a flow ID below. Flow IDs use the
          format <code>method#granularity</code> (e.g.{' '}
          <code>search_bar#gran_1</code>).
        </p>
        <div className="mt-3 flex gap-2">
          <input
            type="text"
            placeholder="e.g. search_bar#gran_1"
            className="flex-1 border border-gray-300 rounded px-3 py-1.5 text-sm"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target.value) {
                setSelectedFlow({
                  taskId: task.taskId,
                  flowId: e.target.value,
                });
              }
            }}
          />
          <button
            className="bg-blue-600 text-white px-4 py-1.5 rounded text-sm hover:bg-blue-700"
            onClick={(e) => {
              const input = e.target.previousSibling;
              if (input.value) {
                setSelectedFlow({
                  taskId: task.taskId,
                  flowId: input.value,
                });
              }
            }}
          >
            Load
          </button>
        </div>
      </div>

      {/* Loading / Error */}
      {loading && (
        <div className="text-center py-4 text-gray-500">Loading flow detail…</div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Flow detail */}
      {flowDetail && !loading && (
        <div className="border border-gray-200 rounded-lg p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold">
              Flow: {flowDetail.flow_id || selectedFlow?.flowId}
            </h4>
            <span
              className={`text-xs px-2 py-1 rounded-full ${
                flowDetail.status === 'success'
                  ? 'bg-green-100 text-green-800'
                  : 'bg-red-100 text-red-800'
              }`}
            >
              {flowDetail.status}
            </span>
          </div>

          {/* Metadata */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div>
              <span className="text-gray-500">Method:</span>{' '}
              {flowDetail.method}
            </div>
            <div>
              <span className="text-gray-500">Granularity:</span>{' '}
              {flowDetail.granularity}
            </div>
            {flowDetail.total_duration != null && (
              <div>
                <span className="text-gray-500">Duration:</span>{' '}
                {fmt1(flowDetail.total_duration)}s
              </div>
            )}
            {flowDetail.total_steps != null && (
              <div>
                <span className="text-gray-500">Steps:</span>{' '}
                {flowDetail.total_steps}
              </div>
            )}
          </div>

          {/* Error info */}
          {flowDetail.status === 'failed' && flowDetail.error_text && (
            <div className="bg-red-50 p-3 rounded text-sm text-red-700">
              <span className="font-medium">
                {flowDetail.error_type}:
              </span>{' '}
              {flowDetail.error_text}
            </div>
          )}

          {/* Steps table */}
          {flowDetail.steps && flowDetail.steps.length > 0 && (
            <div>
              <h5 className="font-medium text-sm mb-2">
                Step-by-Step Results
              </h5>
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium text-gray-700">
                        #
                      </th>
                      <th className="text-left px-3 py-2 font-medium text-gray-700">
                        Instruction
                      </th>
                      <th className="text-right px-3 py-2 font-medium text-gray-700">
                        Steps
                      </th>
                      <th className="text-right px-3 py-2 font-medium text-gray-700">
                        Duration
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {flowDetail.steps.map((step, i) => (
                      <tr key={i}>
                        <td className="px-3 py-2 text-gray-500">{i + 1}</td>
                        <td className="px-3 py-2">{step.instruction}</td>
                        <td className="px-3 py-2 text-right">
                          {step.num_steps}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {fmt1(step.duration)}s
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TaskDetail;
