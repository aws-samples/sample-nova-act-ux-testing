// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

import React, { useState, useEffect, useCallback } from 'react';
import Dashboard from './components/Dashboard';
import AuthScreen from './components/AuthScreen';
import { loadDashboardData } from './services/dataService';
import { getCurrentUser, signOut, getIdToken } from './services/authService';

function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState('');

  // Check for existing session on mount
  useEffect(() => {
    const checkSession = async () => {
      const user = getCurrentUser();
      if (user) {
        const token = await getIdToken();
        if (token) {
          setAuthenticated(true);
        }
      }
      setCheckingAuth(false);
    };
    checkSession();
  }, []);

  // Load dashboard data after authentication
  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setLoadingStatus('Connecting to API…');
      const result = await loadDashboardData();
      setData(result);
    } catch (err) {
      console.error('Error loading dashboard data:', err);
      if (err.message?.includes('sign in') || err.message?.includes('expired')) {
        setAuthenticated(false);
      }
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authenticated) {
      loadData();
    }
  }, [authenticated, loadData]);

  const handleSignOut = () => {
    signOut();
    setAuthenticated(false);
    setData(null);
    setError(null);
  };

  // Checking existing session
  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  // Not authenticated — show login
  if (!authenticated) {
    return <AuthScreen onAuthenticated={() => setAuthenticated(true)} />;
  }

  // Loading data
  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center">
        <div className="text-center">
          <div className="mb-6">
            <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mx-auto" />
          </div>
          <h2 className="text-xl font-bold text-gray-800 mb-2">
            Nova Act Flow Logs Dashboard
          </h2>
          <p className="text-gray-500 text-sm">{loadingStatus}</p>
        </div>
      </div>
    );
  }

  // Error with no data
  if (error && !data) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center">
        <div className="bg-white rounded-lg border border-red-200 p-8 max-w-md text-center">
          <h2 className="text-xl font-bold text-red-600 mb-2">
            Failed to load data
          </h2>
          <p className="text-gray-600 text-sm mb-4">{error}</p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={loadData}
              className="bg-blue-600 text-white px-4 py-2 rounded text-sm hover:bg-blue-700"
            >
              Retry
            </button>
            <button
              onClick={handleSignOut}
              className="bg-gray-200 text-gray-700 px-4 py-2 rounded text-sm hover:bg-gray-300"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Dashboard
  return (
    <div className="min-h-screen bg-gray-100">
      <div className="max-w-7xl mx-auto px-6 pt-6">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-3xl font-bold text-gray-900">
            Nova Act Flow Logs Dashboard
          </h1>
          <button
            onClick={handleSignOut}
            className="text-sm text-gray-500 hover:text-gray-700"
          >
            Sign Out
          </button>
        </div>
        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
            Error: {error}
          </div>
        )}
      </div>
      <Dashboard
        stats={data?.stats}
        flows={data?.flows}
        tasks={data?.tasks}
        errors={data?.errors}
      />
    </div>
  );
}

export default App;
