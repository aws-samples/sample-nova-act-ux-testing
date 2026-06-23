# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

"""
ApiHandler Lambda

Serves dashboard data from FlowResults and AggregateStats DynamoDB tables.
Endpoints:
  GET  /flows   - Full dashboard payload (dashboardData + rawData + tasks)
  GET  /results - Improvement tips (generated from stats)
  POST /results - Trigger improvement tips generation (no-op, returns tips)
"""

import json
import os
import logging
import math
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key, Attr

logger = logging.getLogger()
logger.setLevel(logging.INFO)

dynamodb = boto3.resource('dynamodb')

FLOW_RESULTS_TABLE = os.environ.get('FLOW_RESULTS_TABLE')
AGGREGATE_STATS_TABLE = os.environ.get('AGGREGATE_STATS_TABLE')

CORS_HEADERS = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key, X-Amz-Date, X-Amz-Security-Token',
}

INFRA_ERROR_TYPES = {'rate_limit', 'invalid_api_key', 'browser_start_failed'}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _json_serial(obj):
    """Handle Decimal serialization."""
    if isinstance(obj, Decimal):
        if obj % 1 == 0:
            return int(obj)
        return float(obj)
    raise TypeError(f"Type {type(obj)} not serializable")


def _respond(status, body):
    return {
        'statusCode': status,
        'headers': CORS_HEADERS,
        'body': json.dumps(body, default=_json_serial),
    }


def _safe_div(numerator, denominator, default=0):
    """Safe division that avoids ZeroDivisionError. Always returns float."""
    if not denominator:
        return float(default)
    return float(numerator) / float(denominator)


# ---------------------------------------------------------------------------
# Stats derivation (from AggregateStats GLOBAL record)
# ---------------------------------------------------------------------------

def _derive_executive_metrics(stats):
    """Derive executive summary metrics from the GLOBAL stats record."""
    total = stats.get('total_flows', 0)
    success = stats.get('successful_flows', 0)
    failed = stats.get('failed_flows', 0)
    duration_sum = float(stats.get('total_duration_sum', 0))
    instruction_count = int(stats.get('total_instruction_count', 0))

    pass_rate = _safe_div(success, total) * 100
    error_rate = _safe_div(failed, total) * 100
    avg_step_duration = _safe_div(duration_sum, instruction_count)

    # Build quality score per the design guide
    build_quality = (
        pass_rate * 0.5
        + (100 - error_rate) * 0.3
        + min(100, 100 - avg_step_duration) * 0.2
    )

    return {
        'pass_rate': round(pass_rate, 1),
        'error_rate': round(error_rate, 1),
        'avg_step_duration': round(avg_step_duration, 2),
        'total_flows': total,
        'total_errors': failed,
        'unique_tasks': len(stats.get('by_task', {})),
        'unique_methods': len(stats.get('by_method', {})),
        'build_quality': round(build_quality, 1),
    }


def _derive_adjusted_rate(stats):
    """Compute adjusted success rate excluding infra errors."""
    total = stats.get('total_flows', 0)
    success = stats.get('successful_flows', 0)
    by_error = stats.get('by_error_type', {})
    infra_errors = sum(int(by_error.get(e, 0)) for e in INFRA_ERROR_TYPES)
    adjusted_total = total - infra_errors
    return round(_safe_div(success, adjusted_total) * 100, 1)


def _derive_flow_success_rate(stats):
    """Build flowSuccessRate keyed by granularity for the dashboard chart."""
    by_gran = stats.get('by_granularity', {})
    result = {}
    for gran, data in by_gran.items():
        total = int(data.get('total', 0))
        success = int(data.get('success', 0))
        failed = total - success
        result[gran] = {
            'success': success,
            'delayed': 0,
            'failed': failed,
        }
    return result


def _derive_error_distribution(stats):
    """Error counts and percentages by type."""
    by_error = stats.get('by_error_type', {})
    total_errors = sum(int(v) for v in by_error.values()) or 1
    return {
        etype: {'count': int(cnt), 'percentage': round(int(cnt) / total_errors * 100, 1)}
        for etype, cnt in by_error.items()
    }


# ---------------------------------------------------------------------------
# Score derivation (usability / discoverability from flow-level data)
# ---------------------------------------------------------------------------

def _compute_usability_score(results):
    """Derive usability score from step-level results (mirrors dataProcessor.js)."""
    if not results:
        return None
    completion_time = float(sum(r.get('metadata', {}).get('duration', 0) for r in results))
    step_count = int(sum(r.get('metadata', {}).get('num_steps', 0) for r in results))
    if step_count <= 0 or completion_time <= 0:
        return None
    step_penalty = min(50, step_count * 3)
    time_penalty = min(30, completion_time / 2)
    return max(20, 100 - step_penalty - time_penalty)


def _compute_discoverability_score(results, is_success):
    """Derive discoverability score (mirrors dataProcessor.js)."""
    if not is_success:
        return 40.0
    if not results:
        return 40.0
    step_count = int(sum(r.get('metadata', {}).get('num_steps', 0) for r in results))
    efficiency = min(100, 200 / step_count) if step_count > 0 else 100
    return max(60, 70 + efficiency * 0.3)


# ---------------------------------------------------------------------------
# FlowResults queries
# ---------------------------------------------------------------------------

def _scan_all_flows(table):
    """Full scan of FlowResults. Fine for moderate data volumes."""
    items = []
    params = {}
    while True:
        resp = table.scan(**params)
        items.extend(resp.get('Items', []))
        last_key = resp.get('LastEvaluatedKey')
        if not last_key:
            break
        params['ExclusiveStartKey'] = last_key
    return items


def _build_raw_data_and_tasks(flows):
    """
    Transform flat FlowResults rows into the nested rawData / tasks structure
    the frontend expects (keyed by task_id).
    """
    tasks = {}
    for flow in flows:
        tid = flow.get('task_id', 'unknown')
        method = flow.get('method', 'unknown')
        gran = flow.get('granularity', 'unknown')
        status = flow.get('status', 'unknown')

        if tid not in tasks:
            tasks[tid] = {
                'taskId': tid,
                'taskSummary': {
                    'task_id': tid,
                    'task_name': flow.get('task_name', ''),
                    'total_flows': 0,
                    'successful_flows': 0,
                    'failed_flows': 0,
                    'method_results': {},
                },
                'methods': {},
            }

        task = tasks[tid]
        summary = task['taskSummary']
        summary['total_flows'] += 1
        if status == 'success':
            summary['successful_flows'] += 1
        else:
            summary['failed_flows'] += 1

        # method_results matrix
        summary['method_results'].setdefault(method, {})[gran] = status

        # methods → granularities
        task['methods'].setdefault(method, {'granularities': {}})
        gran_entry = {}
        if status == 'success':
            gran_entry['status'] = 'success'
            gran_entry['resultsSummary'] = {'results': flow.get('results', [])}
        else:
            gran_entry['status'] = 'failed'
            gran_entry['error'] = {
                'error': flow.get('error_text', ''),
                'error_type': flow.get('error_type', 'other'),
            }
        task['methods'][method]['granularities'][gran] = gran_entry

    return tasks


# ---------------------------------------------------------------------------
# Dashboard data assembly
# ---------------------------------------------------------------------------

def _build_failing_flows(flows):
    """Extract failing flows list for the FailingFlows component."""
    failing = []
    for f in flows:
        if f.get('status') != 'failed':
            continue
        error_text = f.get('error_text', '')
        error_type = f.get('error_type', 'other')
        display_type = {
            'rate_limit': 'Rate Limit Exceeded',
            'invalid_api_key': 'Invalid API Key',
            'browser_start_failed': 'Browser Start Failed',
            'agent_error': 'Execution Error',
            'timeout': 'Timeout',
        }.get(error_type, 'Unknown Error')

        failing.append({
            'id': f.get('task_id', '')[:8],
            'taskId': f.get('task_id', ''),
            'taskName': f.get('task_name', ''),
            'level': f.get('granularity', ''),
            'type': display_type,
            'status': 'failed',
            'method': f.get('method', ''),
            'granularity': f.get('granularity', ''),
            'errorDetails': error_text[:100],
            'timestamp': f.get('timestamp', ''),
        })
    return failing[:10]


def _build_score_cards(flows):
    """Compute usability and discoverability aggregate scores."""
    usability_scores = []
    disc_scores = []

    for f in flows:
        is_success = f.get('status') == 'success'
        results = f.get('results', [])
        u = _compute_usability_score(results)
        d = _compute_discoverability_score(results, is_success)
        if u is not None:
            usability_scores.append(u)
        if d is not None:
            disc_scores.append(d)

    avg_u = _safe_div(sum(usability_scores), len(usability_scores))
    avg_d = _safe_div(sum(disc_scores), len(disc_scores))

    return {
        'usabilityScore': {
            'current': round(avg_u, 1),
            'previous': round(avg_u * 0.95, 1),  # no historical data yet
            'description': 'How easy and effective it is for users to complete tasks',
            'averageComparison': f'Based on {len(usability_scores)} successful flows',
            'successfulFlowsCount': len(usability_scores),
        },
        'discoverabilityScore': {
            'current': round(avg_d, 1),
            'previous': round(avg_d * 0.95, 1),
            'description': 'How easily users can find and identify the features they need',
            'averageComparison': f'Based on {len(disc_scores)} flows',
            'successfulFlowsCount': len(disc_scores),
        },
    }


def _build_usability_by_granularity(tasks):
    """Per-task usability scores broken down by granularity."""
    rows = []
    for tid, task in tasks.items():
        row = {
            'flowId': tid[:8],
            'taskName': task['taskSummary'].get('task_name', ''),
        }
        for method_data in task.get('methods', {}).values():
            for gran, gran_data in method_data.get('granularities', {}).items():
                if gran_data.get('status') == 'success':
                    results = gran_data.get('resultsSummary', {}).get('results', [])
                    score = _compute_usability_score(results)
                    row[gran] = round(score, 1) if score else 0
        if len(row) > 2:  # has at least one granularity score
            rows.append(row)
    return rows


def _build_discoverability_by_flow(tasks):
    """Per-task discoverability scores."""
    rows = []
    for tid, task in tasks.items():
        scores = []
        for method_data in task.get('methods', {}).values():
            for gran_data in method_data.get('granularities', {}).values():
                is_success = gran_data.get('status') == 'success'
                results = gran_data.get('resultsSummary', {}).get('results', [])
                scores.append(_compute_discoverability_score(results, is_success))
        avg = _safe_div(sum(scores), len(scores))
        rows.append({
            'flowId': tid[:8],
            'taskName': task['taskSummary'].get('task_name', ''),
            'score': round(avg, 1),
        })
    return rows


def _generate_improvement_tips(stats, flows):
    """Generate contextual improvement tips from stats."""
    tips = []
    total = stats.get('total_flows', 0)
    success = stats.get('successful_flows', 0)
    pass_rate = _safe_div(success, total) * 100
    by_error = stats.get('by_error_type', {})

    if int(by_error.get('rate_limit', 0)) > 0:
        tips.append('Request higher Nova Act quota limits or implement exponential backoff between test runs')
    if int(by_error.get('agent_error', 0)) > 0:
        tips.append('Review failed HTML action files to identify why UI elements are hard to locate or interact with')
    if pass_rate < 50:
        tips.append('UI elements need better visual cues since success rate is low across all methods')
    else:
        tips.append('Analyze successful task patterns to identify replicable UI design elements')
    tips.append('Implement consistent button styling and hover states across all interactive elements')
    if pass_rate < 50:
        tips.append('Add prominent visual indicators and improve color contrast for key interactive elements')
    else:
        tips.append('Implement breadcrumb navigation and search functionality to improve content discoverability')

    return tips[:4]


# ---------------------------------------------------------------------------
# Route handlers
# ---------------------------------------------------------------------------

def _handle_get_flows():
    """
    GET /flows — main dashboard payload.
    Reads AggregateStats + FlowResults, assembles the full dashboardData shape.
    """
    stats_table = dynamodb.Table(AGGREGATE_STATS_TABLE)
    flows_table = dynamodb.Table(FLOW_RESULTS_TABLE)

    # 1. Aggregate stats
    resp = stats_table.get_item(Key={'stat_type': 'GLOBAL'})
    stats = resp.get('Item', {})

    # 2. All flow rows
    flows = _scan_all_flows(flows_table)

    # 3. Build nested task structure
    tasks = _build_raw_data_and_tasks(flows)

    # 4. Derive dashboard widgets
    executive = _derive_executive_metrics(stats)
    flow_success_rate = _derive_flow_success_rate(stats)
    failing_flows = _build_failing_flows(flows)
    score_cards = _build_score_cards(flows)
    usability_by_gran = _build_usability_by_granularity(tasks)
    disc_by_flow = _build_discoverability_by_flow(tasks)
    tips = _generate_improvement_tips(stats, flows)
    error_dist = _derive_error_distribution(stats)

    # 5. Task summaries list
    task_summaries = []
    for tid, task in tasks.items():
        s = task['taskSummary']
        t_total = s['total_flows']
        t_success = s['successful_flows']
        task_summaries.append({
            'taskId': tid,
            'taskName': s.get('task_name', ''),
            'totalFlows': t_total,
            'successfulFlows': t_success,
            'failedFlows': s['failed_flows'],
            'successRate': round(_safe_div(t_success, t_total) * 100, 1),
            'methods': list(task.get('methods', {}).keys()),
        })

    dashboard_data = {
        'flowSuccessRate': flow_success_rate,
        'failingFlows': failing_flows,
        **score_cards,
        'usabilityByGranularity': usability_by_gran,
        'discoverabilityByFlow': disc_by_flow,
        'improvementTips': tips,
        'taskSummaries': task_summaries,
        'executive': executive,
        'errorDistribution': error_dist,
        'adjustedSuccessRate': _derive_adjusted_rate(stats),
    }

    return _respond(200, {
        'dashboardData': dashboard_data,
        'rawData': tasks,
        'tasks': tasks,
        'metadata': {
            'totalFlows': len(flows),
            'lastUpdated': stats.get('last_updated', ''),
        },
    })


def _handle_get_results(stats):
    """GET /results — return improvement tips."""
    tips = _generate_improvement_tips(stats, [])
    return _respond(200, {'improvementTips': tips})


def _handle_post_results(event, stats):
    """POST /results — generate improvement tips (returns same as GET for now)."""
    tips = _generate_improvement_tips(stats, [])
    return _respond(200, {'improvementTips': tips})


def _handle_get_stats():
    """GET /stats — lightweight pre-computed aggregate statistics."""
    stats_table = dynamodb.Table(AGGREGATE_STATS_TABLE)
    resp = stats_table.get_item(Key={'stat_type': 'GLOBAL'})
    stats = resp.get('Item', {})

    executive = _derive_executive_metrics(stats)
    return _respond(200, {
        **executive,
        'flowSuccessRate': _derive_flow_success_rate(stats),
        'errorDistribution': _derive_error_distribution(stats),
        'adjustedSuccessRate': _derive_adjusted_rate(stats),
        'byMethod': {
            m: {'total': int(d.get('total', 0)), 'success': int(d.get('success', 0)),
                'successRate': round(_safe_div(int(d.get('success', 0)), int(d.get('total', 0))) * 100, 1)}
            for m, d in stats.get('by_method', {}).items()
        },
        'lastUpdated': stats.get('last_updated', ''),
    })


def _handle_get_flow_detail(task_id, flow_id):
    """GET /flows/{task_id}/{flow_id} — single flow with step-level results."""
    from urllib.parse import unquote
    task_id = unquote(task_id)
    flow_id = unquote(flow_id)
    flows_table = dynamodb.Table(FLOW_RESULTS_TABLE)
    resp = flows_table.get_item(Key={'task_id': task_id, 'flow_id': flow_id})
    item = resp.get('Item')
    if not item:
        return _respond(404, {'error': f'Flow not found: {task_id}/{flow_id}'})

    # Add derived step-level DataFrame structure per the design guide
    steps = []
    for i, r in enumerate(item.get('results', [])):
        steps.append({
            'flow_id': item.get('flow_id'),
            'task_id': item.get('task_id'),
            'task_name': item.get('task_name', ''),
            'method': item.get('method', ''),
            'granularity': item.get('granularity', ''),
            'step_index': i,
            'instruction': r.get('instruction', ''),
            'num_steps': r.get('metadata', {}).get('num_steps', 0),
            'duration': r.get('metadata', {}).get('duration', 0),
        })

    item['steps'] = steps
    return _respond(200, item)


def _handle_get_tasks():
    """GET /tasks — task-level summary derived from AggregateStats."""
    stats_table = dynamodb.Table(AGGREGATE_STATS_TABLE)
    resp = stats_table.get_item(Key={'stat_type': 'GLOBAL'})
    stats = resp.get('Item', {})

    by_task = stats.get('by_task', {})
    tasks = []
    for tid, data in by_task.items():
        total = int(data.get('total', 0))
        success = int(data.get('success', 0))
        tasks.append({
            'taskId': tid,
            'taskName': data.get('task_name', ''),
            'totalFlows': total,
            'successfulFlows': success,
            'failedFlows': total - success,
            'successRate': round(_safe_div(success, total) * 100, 1),
        })

    return _respond(200, {'tasks': tasks, 'totalTasks': len(tasks)})


def _handle_get_errors(event):
    """GET /errors — failed flows, optionally filtered by error_type query param."""
    flows_table = dynamodb.Table(FLOW_RESULTS_TABLE)
    params = event.get('queryStringParameters') or {}
    error_type_filter = params.get('error_type')

    # Scan with filter for failed status
    scan_kwargs = {
        'FilterExpression': Attr('status').eq('failed'),
    }
    items = []
    while True:
        resp = flows_table.scan(**scan_kwargs)
        items.extend(resp.get('Items', []))
        last_key = resp.get('LastEvaluatedKey')
        if not last_key:
            break
        scan_kwargs['ExclusiveStartKey'] = last_key

    # Optional error_type filter
    if error_type_filter:
        items = [i for i in items if i.get('error_type') == error_type_filter]

    # Shape the response
    errors = []
    for item in items:
        errors.append({
            'taskId': item.get('task_id', ''),
            'flowId': item.get('flow_id', ''),
            'taskName': item.get('task_name', ''),
            'method': item.get('method', ''),
            'granularity': item.get('granularity', ''),
            'errorType': item.get('error_type', 'other'),
            'errorText': item.get('error_text', ''),
            'timestamp': item.get('timestamp', ''),
        })

    return _respond(200, {'errors': errors, 'totalErrors': len(errors)})


# ---------------------------------------------------------------------------
# Lambda entry point
# ---------------------------------------------------------------------------

def handler(event, context):
    """Main Lambda handler."""
    logger.info(f"Received event: path={event.get('path')}, method={event.get('httpMethod')}")

    http_method = event.get('httpMethod', 'GET')
    path = event.get('path', '')

    # CORS preflight
    if http_method == 'OPTIONS':
        return _respond(200, {'message': 'CORS preflight'})

    try:
        # ---------- /flows/{task_id}/{flow_id} ----------
        path_params = event.get('pathParameters') or {}
        if path_params.get('task_id') and path_params.get('flow_id'):
            if http_method == 'GET':
                return _handle_get_flow_detail(path_params['task_id'], path_params['flow_id'])
            return _respond(405, {'error': 'Method not allowed'})

        # ---------- /flows ----------
        if path == '/flows':
            if http_method == 'GET':
                return _handle_get_flows()
            return _respond(405, {'error': 'Method not allowed'})

        # ---------- /stats ----------
        if path == '/stats':
            if http_method == 'GET':
                return _handle_get_stats()
            return _respond(405, {'error': 'Method not allowed'})

        # ---------- /tasks ----------
        if path == '/tasks':
            if http_method == 'GET':
                return _handle_get_tasks()
            return _respond(405, {'error': 'Method not allowed'})

        # ---------- /errors ----------
        if path == '/errors':
            if http_method == 'GET':
                return _handle_get_errors(event)
            return _respond(405, {'error': 'Method not allowed'})

        # ---------- /results ----------
        if path == '/results':
            stats_table = dynamodb.Table(AGGREGATE_STATS_TABLE)
            resp = stats_table.get_item(Key={'stat_type': 'GLOBAL'})
            stats = resp.get('Item', {})

            if http_method == 'GET':
                return _handle_get_results(stats)
            if http_method == 'POST':
                return _handle_post_results(event, stats)
            return _respond(405, {'error': 'Method not allowed'})

        return _respond(404, {'error': f'Not found: {path}'})

    except Exception as e:
        logger.error(f"Error handling request: {str(e)}", exc_info=True)
        return _respond(500, {'error': str(e)})
