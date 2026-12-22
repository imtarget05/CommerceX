"""Real official MCP SDK E2E against a live Medusa runtime."""
from __future__ import annotations

import asyncio
import json
import os
import socket
import threading
from pathlib import Path

import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

ROOT = Path(__file__).resolve().parents[1]
import sys
sys.path.insert(0, str(ROOT))
from mcp_server import create_app


def tool_json(result) -> dict:
    if getattr(result, 'structuredContent', None):
        return result.structuredContent
    if getattr(result, 'structured_content', None):
        return result.structured_content
    for item in result.content or []:
        if getattr(item, 'text', '').lstrip().startswith('{'):
            return json.loads(item.text)
    return {}


async def main() -> int:
    token, key = os.environ.get('COMMERCE_E2E_CUSTOMER_JWT', ''), os.environ.get('COMMERCE_PUBLISHABLE_KEY', '')
    cart_id, idempotency_key = os.environ.get('COMMERCE_E2E_CART_ID', ''), os.environ.get('COMMERCE_E2E_CART_IDEMPOTENCY_KEY', '')
    cancel_order_id = os.environ.get('COMMERCE_E2E_CANCEL_ORDER_ID', '')
    refund_order_id = os.environ.get('COMMERCE_E2E_REFUND_ORDER_ID', '')
    refund_amount_minor = int(os.environ.get('COMMERCE_E2E_REFUND_AMOUNT_MINOR', '0'))
    refund_request_key = os.environ.get('COMMERCE_E2E_REFUND_REQUEST_KEY', 'mcp-live-refund-request-1')
    adjustment_request_key = os.environ.get('COMMERCE_E2E_ADJUSTMENT_REQUEST_KEY', 'mcp-live-adjustment-request-1')
    if not token or not key:
        raise SystemExit('customer JWT and publishable key must be supplied by the live E2E harness')
    if not cancel_order_id or not refund_order_id or refund_amount_minor <= 0:
        raise SystemExit('dedicated synthetic cancellation/refund orders and a positive refund amount are required')
    app = create_app(key)
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level='critical'))
    thread = threading.Thread(target=server.run, kwargs={'sockets': [listener]}, daemon=True)
    thread.start()
    try:
        for _ in range(200):
            if server.started:
                break
            await asyncio.sleep(0.025)
        async with httpx.AsyncClient() as anonymous:
            anonymous_response = await anonymous.get(f'http://127.0.0.1:{port}/mcp/')
        async with httpx.AsyncClient(headers={'Authorization': f'Bearer {token}'}) as client:
            async with streamable_http_client(f'http://127.0.0.1:{port}/mcp/', http_client=client) as (read, write, _):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    tools = await session.list_tools()
                    catalog = await session.call_tool('search_products', {'query': os.environ['COMMERCE_E2E_PRODUCT_QUERY']})
                    orders = await session.call_tool('get_my_orders', {'limit': 10})
                    import json
                    catalog_payload = tool_json(catalog)
                    product_id = os.environ.get('COMMERCE_E2E_PRODUCT_ID', '')
                    availability = await session.call_tool('get_product_availability', {'product_id': product_id})
                    availability_payload = tool_json(availability)
                    unauthorized_review = await session.call_tool('review_reconciliation_case', {
                        'event_id': os.environ['COMMERCE_E2E_RECONCILIATION_EVENT_ID'],
                        'decision': 'matched', 'expected_revision': 0})
                    checkout = await session.call_tool('complete_my_cart', {
                        'cart_id': cart_id, 'idempotency_key': idempotency_key})
                    checkout_replay = await session.call_tool('complete_my_cart', {
                        'cart_id': cart_id, 'idempotency_key': idempotency_key})
                    customer_cancel = await session.call_tool('cancel_order', {
                        'order_id': cancel_order_id, 'reason': 'Customer role denial check',
                        'idempotency_key': 'mcp-live-cancel-customer-denied'})
                    customer_refund = await session.call_tool('request_refund', {
                        'order_id': refund_order_id, 'amount_minor': refund_amount_minor,
                        'reason': 'Customer role denial check',
                        'idempotency_key': 'mcp-live-customer-refund-denied'})
        finance_token = os.environ['COMMERCE_E2E_FINANCE_JWT']
        async with httpx.AsyncClient(headers={'Authorization': f'Bearer {finance_token}'}) as client:
            async with streamable_http_client(f'http://127.0.0.1:{port}/mcp/', http_client=client) as (read, write, _):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    cancel_key = os.environ.get('COMMERCE_E2E_CANCEL_IDEMPOTENCY_KEY', 'mcp-live-cancel-admin-1')
                    cancel_order = await session.call_tool('cancel_order', {
                        'order_id': cancel_order_id, 'reason': 'Synthetic MCP live cancellation',
                        'idempotency_key': cancel_key})
                    cancel_replay = await session.call_tool('cancel_order', {
                        'order_id': cancel_order_id, 'reason': 'Synthetic MCP live cancellation',
                        'idempotency_key': cancel_key})
                    cancel_conflict = await session.call_tool('cancel_order', {
                        'order_id': cancel_order_id, 'reason': 'Changed cancellation reason',
                        'idempotency_key': cancel_key})
                    finance_review = await session.call_tool('review_reconciliation_case', {
                        'event_id': os.environ['COMMERCE_E2E_RECONCILIATION_EVENT_ID'],
                        'decision': 'matched', 'expected_revision': 0,
                        'note': 'approved finance MCP E2E review'})
                    stale_review = await session.call_tool('review_reconciliation_case', {
                        'event_id': os.environ['COMMERCE_E2E_RECONCILIATION_EVENT_ID'],
                        'decision': 'mismatch', 'expected_revision': 0})
                    refund_request = await session.call_tool('request_refund', {
                        'order_id': refund_order_id, 'amount_minor': refund_amount_minor,
                        'reason': 'Synthetic partial refund with two-person approval',
                        'idempotency_key': refund_request_key})
                    refund_request_data = tool_json(refund_request)
                    refund_approval_id = refund_request_data.get('approval', {}).get('id', '')
                    refund_request_replay = await session.call_tool('request_refund', {
                        'order_id': refund_order_id, 'amount_minor': refund_amount_minor,
                        'reason': 'Synthetic partial refund with two-person approval',
                        'idempotency_key': refund_request_key})
                    refund_request_replay_data = tool_json(refund_request_replay)
                    adjustment = await session.call_tool('adjust_order', {
                        'order_id': refund_order_id, 'adjustment_type': 'price', 'adjustment_amount': 1250,
                        'reason': 'Synthetic finance price adjustment request',
                        'requester_id': os.environ['COMMERCE_E2E_REFUND_REQUESTER_ID'],
                        'idempotency_key': adjustment_request_key})
                    adjustment_data = tool_json(adjustment)
                    adjustment_replay = await session.call_tool('adjust_order', {
                        'order_id': refund_order_id, 'adjustment_type': 'price', 'adjustment_amount': 1250,
                        'reason': 'Synthetic finance price adjustment request',
                        'requester_id': os.environ['COMMERCE_E2E_REFUND_REQUESTER_ID'],
                        'idempotency_key': adjustment_request_key})
                    adjustment_replay_data = tool_json(adjustment_replay)
                    adjustment_conflict = await session.call_tool('adjust_order', {
                        'order_id': refund_order_id, 'adjustment_type': 'price', 'adjustment_amount': 1300,
                        'reason': 'Changed adjustment payload',
                        'requester_id': os.environ['COMMERCE_E2E_REFUND_REQUESTER_ID'],
                        'idempotency_key': adjustment_request_key})
                    requester_approve = await session.call_tool('approve_refund', {
                        'approval_id': refund_approval_id, 'expected_revision': 0})
        approver_token = os.environ['COMMERCE_E2E_REFUND_APPROVER_JWT']
        async with httpx.AsyncClient(headers={'Authorization': f'Bearer {approver_token}'}) as client:
            async with streamable_http_client(f'http://127.0.0.1:{port}/mcp/', http_client=client) as (read, write, _):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    refund_approval = await session.call_tool('approve_refund', {
                        'approval_id': refund_approval_id, 'expected_revision': 0})
                    refund_key = 'mcp-live-approved-refund-1'
                    refund_execution = await session.call_tool('execute_refund', {
                        'approval_id': refund_approval_id, 'idempotency_key': refund_key})
                    refund_replay = await session.call_tool('execute_refund', {
                        'approval_id': refund_approval_id, 'idempotency_key': refund_key})
        catalog_ok = not catalog.isError and bool(catalog.content)
        orders_ok = not orders.isError and bool(orders.content)
        variants = availability_payload.get('variants') or []
        availability_ok = (not availability.isError and bool(variants) and
                           availability_payload.get('product_id') == product_id and
                           bool(availability_payload.get('request_id')) and
                           availability_payload.get('availability_scope') == 'aggregate_all_stock_locations' and
                           availability_payload.get('fulfillment_confirmed') is False and
                           all(isinstance(item.get('manage_inventory'), bool) and
                               isinstance(item.get('allow_backorder'), bool) and
                               (not item['manage_inventory'] or isinstance(item.get('available_quantity'), int))
                               for item in variants))
        finance_denied = (unauthorized_review.isError and unauthorized_review.content and
                          'finance_authorization_denied' in unauthorized_review.content[0].text)
        stale_denied = (stale_review.isError and stale_review.content and
                        'reconciliation_revision_conflict' in stale_review.content[0].text)
        finance_ok = (finance_denied and not finance_review.isError and
                      'review_revision' in finance_review.content[0].text and
                      stale_denied and
                      'review_reconciliation_case' in [tool.name for tool in tools.tools])
        checkout_data = tool_json(checkout)
        replay_data = tool_json(checkout_replay)
        cancel_data = tool_json(cancel_order)
        cancel_replay_data = tool_json(cancel_replay)
        cancel_customer_denied = (customer_cancel.isError and customer_cancel.content and
                                  'admin_authorization_denied' in customer_cancel.content[0].text)
        cancel_conflict_denied = (cancel_conflict.isError and cancel_conflict.content and
                                  'order_cancellation_conflict' in cancel_conflict.content[0].text)
        cancel_ok = (not cancel_order.isError and not cancel_replay.isError and
                     cancel_data.get('order_id') == cancel_order_id and cancel_data.get('status') == 'canceled' and
                     cancel_replay_data.get('order_id') == cancel_order_id and cancel_conflict_denied and
                     cancel_customer_denied)
        refund_request_data = tool_json(refund_request)
        refund_approval_data = tool_json(refund_approval)
        refund_execution_data = tool_json(refund_execution)
        refund_replay_data = tool_json(refund_replay)
        refund_requester_denied = (requester_approve.isError and requester_approve.content and
                                    'refund_separation_of_duties_denied' in requester_approve.content[0].text)
        adjustment_error = (adjustment_conflict.isError and adjustment_conflict.content and
                            'order_adjustment_conflict' in adjustment_conflict.content[0].text)
        adjustment_ok = (not adjustment.isError and not adjustment_replay.isError and adjustment_error and
                         adjustment_data.get('adjustment', {}).get('status') == 'requested' and
                         adjustment_replay_data.get('adjustment', {}).get('id') ==
                         adjustment_data.get('adjustment', {}).get('id') and
                         adjustment_replay_data.get('replayed') is True)
        refund_customer_denied = (customer_refund.isError and customer_refund.content and
                                  'refund_authorization_denied' in customer_refund.content[0].text)
        refund_ok = (not refund_request.isError and not refund_request_replay.isError and
                     refund_request_data.get('approval', {}).get('status') == 'pending' and
                     refund_request_replay_data.get('approval', {}).get('id') == refund_approval_id and
                     refund_request_replay_data.get('replayed') is True and
                     refund_requester_denied and refund_customer_denied and not refund_approval.isError and
                     refund_approval_data.get('approval', {}).get('status') == 'approved' and
                     refund_approval_data.get('approval', {}).get('requested_by') !=
                     refund_approval_data.get('approval', {}).get('approved_by') and
                     not refund_execution.isError and not refund_replay.isError and
                     refund_execution_data.get('refund_id') and
                     refund_replay_data.get('refund_id') == refund_execution_data.get('refund_id') and
                     refund_execution_data.get('amount_minor') == refund_amount_minor and
                     refund_execution_data.get('payment_mode') == 'local_simulator_only')
        checkout_ok = (not checkout.isError and not checkout_replay.isError and
                       checkout_data.get('type') == 'order' and checkout_data.get('order_id') and
                       replay_data.get('order_id') == checkout_data.get('order_id'))
        passed = (anonymous_response.status_code == 401 and
                  {tool.name for tool in tools.tools} >= {'search_products', 'get_my_orders', 'get_product_availability',
                                                         'review_reconciliation_case', 'complete_my_cart', 'adjust_order'} and
                  'cancel_order' in [tool.name for tool in tools.tools] and
                  catalog_ok and orders_ok and availability_ok and finance_ok and checkout_ok and cancel_ok and refund_ok and adjustment_ok and
                  'request_id' in orders.content[0].text)
        print(json.dumps({'result': 'PASS' if passed else 'FAIL', 'tool_names': [tool.name for tool in tools.tools],
               'catalog_call_succeeded': catalog_ok, 'customer_orders_call_succeeded': orders_ok,
               'product_availability_call_succeeded': availability_ok, 'availability_variants': variants,
               'customer_finance_review_denied': finance_denied,
               'finance_review_succeeded': finance_ok,
               'cart_checkout_replay_same_order': checkout_ok,
               'customer_order_cancel_denied': cancel_customer_denied,
               'admin_order_cancel_replay_same_order': cancel_ok,
               'customer_refund_request_denied': refund_customer_denied,
               'same_actor_refund_approval_denied': refund_requester_denied,
               'second_actor_refund_approved': not refund_approval.isError,
               'refund_execution_and_replay_same_id': refund_ok,
               'order_adjustment_request_and_replay_same_id': adjustment_ok,
               'refund_approval_id': refund_request_data.get('approval', {}).get('id'),
               'refund_request_replay_same_id': refund_request_replay_data.get('approval', {}).get('id') == refund_approval_id,
               'refund_id': refund_execution_data.get('refund_id'),
               'refund_amount_minor': refund_execution_data.get('amount_minor'),
               'customer_cancel_error': customer_cancel.content[0].text if customer_cancel.isError and customer_cancel.content else None,
               'admin_cancel_error': cancel_order.content[0].text if cancel_order.isError and cancel_order.content else None,
               'admin_cancel_replay_error': cancel_replay.content[0].text if cancel_replay.isError and cancel_replay.content else None,
               'cancel_payload_conflict_error': cancel_conflict.content[0].text if cancel_conflict.isError and cancel_conflict.content else None,
               'cancelled_order_id': cancel_data.get('order_id'),
               'stale_finance_revision_denied': stale_denied,
               'finance_review_error': finance_review.content[0].text if finance_review.isError and finance_review.content else None,
               'unauthenticated_status': anonymous_response.status_code}))
        return 0 if passed else 1
    finally:
        server.should_exit = True
        thread.join(timeout=5)


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
