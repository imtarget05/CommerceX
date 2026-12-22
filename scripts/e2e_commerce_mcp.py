"""Official MCP SDK E2E through in-process ASGI with a mocked Medusa boundary."""
from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from mcp_server import create_app


async def main_async() -> int:
    seen = []
    def search(query: str, limit: int, key: str) -> dict:
        seen.append(('search', query, limit, key))
        return {'products': [{'id': 'prod-1', 'title': 'Fare policy'}]}
    def orders(path: str, token: str, key: str) -> dict:
        seen.append(('orders', path, token, key))
        return {'orders': [{'id': 'order-owned'}]}
    def finance(path: str, payload: dict, token: str) -> dict:
        seen.append(('finance', path, payload, token))
        return {'case': {'event_id': 'payment-event-1', 'review_revision': 1,
                         'review_decision': payload['decision']}}
    def complete(cart_id: str, key: str, token: str, publishable_key: str) -> dict:
        seen.append(('complete', cart_id, key, token, publishable_key))
        return {'type': 'order', 'order_id': 'order-completed'}
    def cancel(order_id: str, reason: str, key: str, token: str) -> dict:
        seen.append(('cancel', order_id, reason, key, token))
        return {'order_id': 'order_test123', 'status': 'canceled'}
    def refund(path: str, payload: dict, token: str, idempotency_key: str | None = None) -> dict:
        seen.append(('refund', path, payload, token, idempotency_key))
        if path.endswith('/approve'):
            return {'approval': {'id': 'refund_1234567890abcdef', 'status': 'approved', 'revision': 1}}
        if path.endswith('/execute'):
            return {'approval_id': 'refund_1234567890abcdef', 'refund_id': 'refund_exec',
                    'amount_minor': 20, 'payment_mode': 'local_simulator_only'}
        return {'approval': {'id': 'refund_1234567890abcdef', 'status': 'pending', 'revision': 0}}

    class AdjustmentResponse:
        status = 201

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self):
            return json.dumps({'adjustment': {'id': 'adjust_synthetic', 'status': 'requested'}}).encode()

    def adjustment_urlopen(request, timeout: int):
        seen.append(('adjustment_http', request, timeout))
        return AdjustmentResponse()

    app = create_app('pk_test')
    with patch.dict(os.environ, {'COMMERCE_MEDUSA_URL': 'http://commercex-unit.invalid'}), \
            patch('mcp_server._search', side_effect=search), patch('mcp_server._get', side_effect=orders), \
            patch('mcp_server._post', side_effect=finance), patch('mcp_server._complete_cart', side_effect=complete), \
            patch('mcp_server._cancel_order', side_effect=cancel), patch('mcp_server._refund_post', side_effect=refund), \
            patch('mcp_server.urlopen', side_effect=adjustment_urlopen), \
            patch('mcp_server._persist_audit', side_effect=lambda *event: seen.append(('audit', *event))):
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url='http://127.0.0.1:6793',
                                         headers={'Authorization': 'Bearer customer-jwt'}) as client:
                async with streamable_http_client('http://127.0.0.1:6793/mcp/', http_client=client) as (read, write, _):
                    async with ClientSession(read, write) as session:
                        await session.initialize()
                        listed = await session.list_tools()
                        result = await session.call_tool('search_products', {'query': 'fare'})
                        unknown_search_field = await session.call_tool('search_products', {
                            'query': 'fare', 'untrusted_override': True})
                        orders_result = await session.call_tool('get_my_orders', {'limit': 10})
                        finance_result = await session.call_tool('review_reconciliation_case', {
                            'event_id': 'payment-event-1', 'decision': 'matched', 'expected_revision': 0,
                            'note': 'matched against provider statement'})
                        complete_result = await session.call_tool('complete_my_cart', {
                            'cart_id': 'cart_test123', 'idempotency_key': 'mcp-checkout-1'})
                        cancel_result = await session.call_tool('cancel_order', {
                            'order_id': 'order_test123', 'reason': 'Customer requested cancellation',
                            'idempotency_key': 'mcp-cancel-1'})
                        refund_request = await session.call_tool('request_refund', {
                            'order_id': 'order_test123', 'amount_minor': 20, 'reason': 'Synthetic refund request',
                            'idempotency_key': 'mcp-refund-request-1'})
                        refund_request_replay = await session.call_tool('request_refund', {
                            'order_id': 'order_test123', 'amount_minor': 20, 'reason': 'Synthetic refund request',
                            'idempotency_key': 'mcp-refund-request-1'})
                        refund_approval = await session.call_tool('approve_refund', {
                            'approval_id': 'refund_1234567890abcdef', 'expected_revision': 0})
                        refund_execution = await session.call_tool('execute_refund', {
                            'approval_id': 'refund_1234567890abcdef', 'idempotency_key': 'mcp-refund-1'})
                        adjustment_result = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': 1250,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-1'})
                        adjustment_unknown_field = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': 1250,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-1', 'untrusted_override': True})
                        adjustment_invalid_type = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'execute', 'adjustment_amount': 1250,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-2'})
                        adjustment_invalid_id = await session.call_tool('adjust_order', {
                            'order_id': 'not-an-order-id', 'adjustment_type': 'price', 'adjustment_amount': 1250,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-3'})
                        adjustment_negative_amount = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': -1,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-4'})
                        adjustment_zero_amount = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': 0,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-5'})
                        adjustment_fractional_amount = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': 1.5,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-6'})
                        adjustment_boolean_amount = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': True,
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-7'})
                        adjustment_string_amount = await session.call_tool('adjust_order', {
                            'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': '1250',
                            'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                            'idempotency_key': 'mcp-adjustment-invalid-8'})
                        availability_result = await session.call_tool('get_product_availability', {'product_id': 'prod-1'})
            text = result.content[0].text
            adjustment_tool = next(tool for tool in listed.tools if tool.name == 'adjust_order')
            adjustment_http = next(item[1] for item in seen if item[0] == 'adjustment_http')
            passed = ({'search_products', 'get_my_orders', 'get_product_availability', 'review_reconciliation_case',
                       'complete_my_cart', 'cancel_order', 'request_refund', 'approve_refund', 'execute_refund',
                       'adjust_order'}
                      <= {tool.name for tool in listed.tools}
                      and all(tool.inputSchema.get('additionalProperties') is False for tool in listed.tools)
                      and 'prod-1' in text and 'order-owned' in orders_result.content[0].text and
                      unknown_search_field.isError and 'prod-1' in availability_result.content[0].text and
                      ('orders', '/store/orders?limit=10', 'customer-jwt', 'pk_test') in seen and
                      any(item[0] == 'finance' and item[1] == '/admin/reconciliation/payment-event-1/review' and
                          item[3] == 'customer-jwt' for item in seen) and
                      'review_revision' in finance_result.content[0].text and
                      'order-completed' in complete_result.content[0].text and
                      ('complete', 'cart_test123', 'mcp-checkout-1', 'customer-jwt', 'pk_test') in seen and
                      'order_test123' in cancel_result.content[0].text and
                      ('cancel', 'order_test123', 'Customer requested cancellation',
                       'mcp-cancel-1', 'customer-jwt') in seen and
                      'refund_1234567890abcdef' in refund_request.content[0].text and
                      'refund_1234567890abcdef' in refund_request_replay.content[0].text and
                      'approved' in refund_approval.content[0].text and
                      'refund_exec' in refund_execution.content[0].text and
                      ('refund', '/admin/refund-approvals', {'order_id': 'order_test123', 'amount_minor': 20,
                        'reason': 'Synthetic refund request'}, 'customer-jwt', 'mcp-refund-request-1') in seen and
                      ('refund', '/admin/refund-approvals/refund_1234567890abcdef/approve',
                        {'expected_revision': 0}, 'customer-jwt', None) in seen and
                      ('refund', '/admin/refund-approvals/refund_1234567890abcdef/execute', {},
                        'customer-jwt', 'mcp-refund-1') in seen and
                      'adjust_synthetic' in adjustment_result.content[0].text and
                      adjustment_unknown_field.isError and adjustment_invalid_type.isError and
                      adjustment_invalid_id.isError and adjustment_negative_amount.isError and
                      adjustment_zero_amount.isError and adjustment_fractional_amount.isError and
                      adjustment_boolean_amount.isError and adjustment_string_amount.isError and
                      adjustment_tool.inputSchema.get('additionalProperties') is False and
                      len([item for item in seen if item[0] == 'adjustment_http']) == 1 and
                      adjustment_http.full_url == 'http://commercex-unit.invalid/admin/order-adjustments' and
                      adjustment_http.get_method() == 'POST' and
                      adjustment_http.get_header('Authorization') == 'Bearer customer-jwt' and
                      adjustment_http.get_header('Idempotency-key') == 'mcp-adjustment-1' and
                      json.loads(adjustment_http.data) == {
                          'order_id': 'order_synthetic_1', 'adjustment_type': 'price', 'adjustment_amount': 1250,
                          'reason': 'Synthetic finance adjustment', 'requester_id': 'user_finance_1',
                          'line_item_id': None} and
                      any(item[0] == 'audit' and item[2] == 'adjust_order' and item[3] == 'success' for item in seen) and
                      len([item for item in seen if item[0] == 'audit']) == 11)
            print({'result': 'PASS' if passed else 'FAIL', 'tools': [tool.name for tool in listed.tools],
                   'upstream_bearer_forwarded': any(item[0] == 'orders' and item[2] == 'customer-jwt' for item in seen),
                   'unknown_adjustment_field_rejected': adjustment_unknown_field.isError,
                   'unknown_search_field_rejected': unknown_search_field.isError,
                   'invalid_adjustment_type_rejected': adjustment_invalid_type.isError,
                   'invalid_adjustment_id_rejected': adjustment_invalid_id.isError,
                   'invalid_adjustment_amounts_rejected': all(result.isError for result in [
                       adjustment_negative_amount, adjustment_zero_amount, adjustment_fractional_amount,
                       adjustment_boolean_amount, adjustment_string_amount]),
                   'adjustment_http_calls': len([item for item in seen if item[0] == 'adjustment_http'])})
            return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main_async()))
