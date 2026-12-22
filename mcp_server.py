"""Official MCP Streamable HTTP adapter for Medusa customer and finance operations."""
from __future__ import annotations

import contextvars
import json
import os
import re
import sys
import time
import uuid
from contextlib import asynccontextmanager
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from mcp.server.fastmcp import Context, FastMCP
from mcp.types import Tool as MCPTool
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Mount
import uvicorn

_token: contextvars.ContextVar[str] = contextvars.ContextVar('commerce_customer_token', default='')


class StrictFastMCP(FastMCP):
    """FastMCP variant that rejects unknown top-level tool arguments."""

    def _setup_handlers(self) -> None:
        super()._setup_handlers()
        # FastMCP 1.30.0 disables the low-level JSON Schema validator by default.
        # Re-register the call handler after publishing closed input schemas below.
        self._mcp_server.call_tool(validate_input=True)(self.call_tool)

    async def list_tools(self) -> list[MCPTool]:
        tools = await super().list_tools()
        for tool in tools:
            tool.inputSchema['additionalProperties'] = False
        return tools


def _audited_tool(tool_name: str, operation):
    request_id = str(uuid.uuid4())
    started = time.perf_counter()
    outcome = 'success'
    try:
        result = operation()
    except Exception:
        outcome = 'error'
        raise
    finally:
        latency_ms = max(0, round((time.perf_counter() - started) * 1000))
        _persist_audit(request_id, tool_name, outcome, latency_ms)
        print(json.dumps({'event': 'mcp_tool', 'request_id': request_id, 'tool': tool_name,
                          'outcome': outcome, 'latency_ms': latency_ms}), file=sys.stderr, flush=True)
    return {**result, 'request_id': request_id}


def _persist_audit(request_id: str, tool_name: str, outcome: str, latency_ms: int) -> None:
    secret = os.environ.get('COMMERCE_MCP_AUDIT_SECRET', '')
    if not secret:
        raise RuntimeError('mcp_durable_audit_not_configured')
    body = json.dumps({'request_id': request_id, 'tool_name': tool_name, 'outcome': outcome,
                       'latency_ms': latency_ms}).encode()
    request = Request(os.environ.get('COMMERCE_MCP_AUDIT_URL', os.environ.get(
                      'COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000')).rstrip('/') + '/internal/mcp-audit',
                      data=body, method='POST', headers={'Content-Type': 'application/json',
                      'x-commerce-mcp-audit-secret': secret})
    try:
        with urlopen(request, timeout=5) as response:
            if response.status not in (200, 201):
                raise RuntimeError('mcp_audit_persistence_failed')
    except (HTTPError, URLError, TimeoutError) as error:
        raise RuntimeError('mcp_audit_persistence_failed') from error


def _get(path: str, token: str, publishable_key: str) -> dict:
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') + path,
                      headers={'Authorization': f'Bearer {token}', 'x-publishable-api-key': publishable_key,
                               'Accept': 'application/json'})
    try:
        with urlopen(request, timeout=15) as response:
            import json
            return json.loads(response.read())
    except (HTTPError, URLError, TimeoutError) as error:
        raise RuntimeError('medusa_customer_api_unavailable_or_unauthorized') from error


def _post(path: str, payload: dict, token: str, headers: dict | None = None) -> dict:
    request_headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                       'Accept': 'application/json'}
    if headers:
        request_headers.update(headers)
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') + path,
                      data=json.dumps(payload).encode(), method='POST',
                      headers=request_headers)
    try:
        with urlopen(request, timeout=15) as response:
            return json.loads(response.read())
    except HTTPError as error:
        safe_errors = {401: 'finance_authorization_denied', 403: 'finance_authorization_denied',
                       404: 'reconciliation_case_not_found', 409: 'reconciliation_revision_conflict',
                       422: 'reconciliation_review_invalid'}
        raise RuntimeError(safe_errors.get(error.code, 'medusa_finance_review_failed')) from error
    except (URLError, TimeoutError) as error:
        raise RuntimeError('medusa_finance_review_unavailable') from error


def _complete_cart(cart_id: str, idempotency_key: str, token: str, publishable_key: str) -> dict:
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') +
                      f'/store/idempotent-carts/{quote(cart_id, safe="")}/complete',
                      data=b'{}', method='POST', headers={
                          'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                          'Idempotency-Key': idempotency_key, 'x-publishable-api-key': publishable_key,
                          'Accept': 'application/json'})
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except HTTPError as error:
        detail = error.read().decode('utf-8', errors='replace')[:500]
        safe_errors = {401: 'customer_authorization_denied', 403: 'customer_authorization_denied',
                       404: 'cart_not_found_or_not_owned', 409: 'cart_completion_conflict',
                       422: 'cart_completion_invalid'}
        raise RuntimeError(f"{safe_errors.get(error.code, 'medusa_cart_completion_failed')}:{error.code}:{detail}") from error
    except (URLError, TimeoutError) as error:
        raise RuntimeError('medusa_cart_completion_unavailable') from error


def _cancel_order(order_id: str, reason: str, idempotency_key: str, token: str) -> dict:
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') +
                      f'/admin/orders/{quote(order_id, safe="")}/idempotent-cancel',
                      data=json.dumps({'reason': reason}).encode(), method='POST', headers={
                          'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                          'Idempotency-Key': idempotency_key, 'Accept': 'application/json'})
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except HTTPError as error:
        safe_errors = {401: 'admin_authorization_denied', 403: 'admin_authorization_denied',
                       404: 'order_not_found', 409: 'order_cancellation_conflict',
                       422: 'order_cancellation_invalid', 503: 'order_cancellation_unresolved'}
        raise RuntimeError(safe_errors.get(error.code, 'medusa_order_cancellation_failed')) from error
    except (URLError, TimeoutError) as error:
        raise RuntimeError('medusa_order_cancellation_unavailable') from error



def _adjust_order(order_id: str, adjustment_type: str, adjustment_amount: int, reason: str,
                  requester_id: str, idempotency_key: str, token: str,
                  line_item_id: str | None = None) -> dict:
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') + '/admin/order-adjustments',
                      data=json.dumps({'order_id': order_id, 'adjustment_type': adjustment_type, 'adjustment_amount': adjustment_amount,
                                       'reason': reason, 'requester_id': requester_id,
                                       'line_item_id': line_item_id}).encode(), method='POST', headers={
                          'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                          'Idempotency-Key': idempotency_key, 'Accept': 'application/json'})
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except HTTPError as error:
        safe_errors = {401: 'admin_authorization_denied', 403: 'admin_authorization_denied',
                       404: 'order_not_found', 409: 'order_adjustment_conflict',
                       422: 'order_adjustment_invalid', 503: 'order_adjustment_unresolved'}
        raise RuntimeError(safe_errors.get(error.code, 'medusa_order_adjustment_failed')) from error
    except (URLError, TimeoutError) as error:
        raise RuntimeError('medusa_order_adjustment_unavailable') from error


def _refund_post(path: str, payload: dict, token: str, idempotency_key: str | None = None) -> dict:
    headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'Accept': 'application/json'}
    if idempotency_key:
        headers['Idempotency-Key'] = idempotency_key
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') + path,
                      data=json.dumps(payload).encode(), method='POST', headers=headers)
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except HTTPError as error:
        try:
            detail = json.loads(error.read().decode('utf-8', errors='replace'))
        except (ValueError, UnicodeDecodeError):
            detail = {}
        if detail.get('message') == 'Refund requester role is required':
            raise RuntimeError('refund_requester_role_required') from error
        if detail.get('message') == 'Refund approver role is required':
            raise RuntimeError('refund_approver_role_required') from error
        if detail.get('message') == 'Refund requester and approver must be distinct authenticated actors':
            raise RuntimeError('refund_separation_of_duties_denied') from error
        safe_errors = {401: 'refund_authorization_denied', 403: 'refund_separation_of_duties_denied',
                       404: 'refund_approval_not_found', 409: 'refund_approval_conflict',
                       422: 'refund_request_invalid', 503: 'refund_execution_unresolved'}
        raise RuntimeError(safe_errors.get(error.code, 'medusa_refund_failed')) from error
    except (URLError, TimeoutError) as error:
        raise RuntimeError('medusa_refund_unavailable') from error


class BearerTokenMiddleware(BaseHTTPMiddleware):
    """Pass the bearer downstream; each Medusa route remains the identity authority."""
    async def dispatch(self, request, call_next):
        authorization = request.headers.get('authorization', '')
        if not authorization.startswith('Bearer ') or len(authorization) > 8192:
            return JSONResponse({'error': 'customer_bearer_required'}, status_code=401,
                                headers={'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store'})
        context = _token.set(authorization[7:])
        try:
            return await call_next(request)
        finally:
            _token.reset(context)


def create_app(publishable_key: str) -> Starlette:
    if not publishable_key:
        raise ValueError('COMMERCE_PUBLISHABLE_KEY is required')
    server = StrictFastMCP('CommerceX Operations', stateless_http=True, json_response=True,
                           instructions='Read tools use customer authorization. Finance-user tools enforce Medusa authentication, durable two-person refund approval, revision checks and local-simulator-only payment execution.')

    @server.tool()
    def search_products(query: str, limit: int = 5, ctx: Context | None = None) -> dict:
        """Search published products visible to the configured Medusa sales channel."""
        if not query.strip() or len(query) > 120 or type(limit) is not int or not 1 <= limit <= 10:
            raise ValueError('query must be 1-120 characters and limit 1-10')
        return _audited_tool('search_products', lambda: _search(query, limit, publishable_key))

    @server.tool()
    def get_my_orders(limit: int = 10, ctx: Context | None = None) -> dict:
        """List orders for the authenticated Medusa customer only."""
        if type(limit) is not int or not 1 <= limit <= 20:
            raise ValueError('limit must be 1-20')
        return _audited_tool('get_my_orders', lambda: _get(f'/store/orders?limit={limit}', _token.get(), publishable_key))

    @server.tool()
    def complete_my_cart(cart_id: str, idempotency_key: str, ctx: Context | None = None) -> dict:
        """Complete an owned Medusa cart once; replay the same key to retrieve the same order."""
        if not isinstance(cart_id, str) or not re.fullmatch(r'cart_[A-Za-z0-9_-]{1,120}', cart_id):
            raise ValueError('invalid_cart_id')
        if (not isinstance(idempotency_key, str) or not idempotency_key.strip() or
                len(idempotency_key) > 200 or any(ord(char) < 33 or ord(char) > 126 for char in idempotency_key)):
            raise ValueError('invalid_idempotency_key')
        return _audited_tool('complete_my_cart', lambda: _complete_cart(
            cart_id, idempotency_key.strip(), _token.get(), publishable_key))

    @server.tool()
    def cancel_order(order_id: str, reason: str, idempotency_key: str, ctx: Context | None = None) -> dict:
        """Cancel an order through Medusa admin auth; same-key replay is durable. Captured payments use the local simulator compensation only; no external refund is sent. This route has no revision field."""
        if not isinstance(order_id, str) or not re.fullmatch(r'order_[A-Za-z0-9_-]{1,120}', order_id):
            raise ValueError('invalid_order_id')
        if not isinstance(reason, str) or len(reason.strip()) < 3 or len(reason) > 500:
            raise ValueError('reason must contain 3 to 500 characters')
        if (not isinstance(idempotency_key, str) or not idempotency_key.strip() or
                len(idempotency_key) > 200 or any(ord(char) < 33 or ord(char) > 126 for char in idempotency_key)):
            raise ValueError('invalid_idempotency_key')
        return _audited_tool('cancel_order', lambda: _cancel_order(
            order_id, reason.strip(), idempotency_key.strip(), _token.get()))

    @server.tool()
    def request_refund(order_id: str, amount_minor: int, reason: str, idempotency_key: str,
                       ctx: Context | None = None) -> dict:
        """Request a full or partial refund against the order's one captured local-simulator payment. No money moves until a distinct finance actor approves and executes it."""
        if not isinstance(order_id, str) or not re.fullmatch(r'order_[A-Za-z0-9_-]{1,120}', order_id):
            raise ValueError('invalid_order_id')
        if type(amount_minor) is not int or amount_minor <= 0:
            raise ValueError('amount_minor_must_be_positive_integer')
        if not isinstance(reason, str) or len(reason.strip()) < 3 or len(reason) > 500:
            raise ValueError('reason must contain 3 to 500 characters')
        if (not isinstance(idempotency_key, str) or not idempotency_key.strip() or
                len(idempotency_key) > 200 or any(ord(char) < 33 or ord(char) > 126 for char in idempotency_key)):
            raise ValueError('invalid_idempotency_key')
        return _audited_tool('request_refund', lambda: _refund_post('/admin/refund-approvals', {
            'order_id': order_id, 'amount_minor': amount_minor, 'reason': reason.strip()},
            _token.get(), idempotency_key.strip()))

    @server.tool()
    def approve_refund(approval_id: str, expected_revision: int, ctx: Context | None = None) -> dict:
        """Approve a pending local-simulator refund as a different finance actor from its requester."""
        if not isinstance(approval_id, str) or not re.fullmatch(r'refund_[A-Za-z0-9]{16,64}', approval_id):
            raise ValueError('invalid_refund_approval_id')
        if type(expected_revision) is not int or expected_revision < 0:
            raise ValueError('expected_revision_must_be_nonnegative_integer')
        return _audited_tool('approve_refund', lambda: _refund_post(
            f'/admin/refund-approvals/{quote(approval_id, safe="")}/approve',
            {'expected_revision': expected_revision}, _token.get()))

    @server.tool()
    def execute_refund(approval_id: str, idempotency_key: str, ctx: Context | None = None) -> dict:
        """Execute an approved local-simulator refund once. The approving finance actor and durable idempotency key are required."""
        if not isinstance(approval_id, str) or not re.fullmatch(r'refund_[A-Za-z0-9]{16,64}', approval_id):
            raise ValueError('invalid_refund_approval_id')
        if (not isinstance(idempotency_key, str) or not idempotency_key.strip() or
                len(idempotency_key) > 200 or any(ord(char) < 33 or ord(char) > 126 for char in idempotency_key)):
            raise ValueError('invalid_idempotency_key')
        return _audited_tool('execute_refund', lambda: _refund_post(
            f'/admin/refund-approvals/{quote(approval_id, safe="")}/execute', {}, _token.get(), idempotency_key.strip()))


    @server.tool()
    def adjust_order(order_id: str, adjustment_type: str, adjustment_amount: int, reason: str,
                     requester_id: str, idempotency_key: str, line_item_id: str | None = None,
                     ctx: Context | None = None) -> dict:
        """Record an idempotent price/line-item adjustment request in the order currency's minor units; this request does not change the order or payment."""
        if not isinstance(order_id, str) or not re.fullmatch(r'order_[A-Za-z0-9_-]{1,120}', order_id):
            raise ValueError('invalid_order_id')
        if adjustment_type not in {'price', 'line_item'}:
            raise ValueError('invalid_adjustment_type')
        if (adjustment_type == 'line_item' and
                (not isinstance(line_item_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,120}', line_item_id))):
            raise ValueError('line_item_id_required')
        if adjustment_type == 'price' and line_item_id is not None:
            raise ValueError('line_item_id_not_allowed_for_price_adjustment')
        if type(adjustment_amount) is not int or adjustment_amount <= 0:
            raise ValueError('adjustment_amount_must_be_positive_integer')
        if not isinstance(reason, str) or len(reason.strip()) < 3 or len(reason) > 500:
            raise ValueError('reason must contain 3 to 500 characters')
        if not isinstance(requester_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,120}', requester_id):
            raise ValueError('invalid_requester_id')
        if (not isinstance(idempotency_key, str) or not idempotency_key.strip() or
                len(idempotency_key) > 200 or any(ord(char) < 33 or ord(char) > 126 for char in idempotency_key)):
            raise ValueError('invalid_idempotency_key')
        return _audited_tool('adjust_order', lambda: _adjust_order(
            order_id, adjustment_type, adjustment_amount, reason.strip(), requester_id.strip(), idempotency_key.strip(),
            _token.get(), line_item_id))

    @server.tool()
    def get_product_availability(product_id: str, ctx: Context | None = None) -> dict:

        """Read inventory availability for one published product visible to the configured sales channel."""
        if not isinstance(product_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', product_id):
            raise ValueError('invalid_product_id')
        def lookup() -> dict:
            result = _search(product_id, 1, publishable_key)
            product = next((item for item in result.get('products', []) if item.get('id') == product_id), None)
            if product is None:
                raise RuntimeError('product_not_found_in_sales_channel')
            variants = product.get('variants') or []
            return {'product_id': product.get('id'), 'title': product.get('title'),
                    'availability_scope': 'aggregate_all_stock_locations', 'fulfillment_confirmed': False,
                    'variants': [{'variant_id': variant.get('id'), 'title': variant.get('title'),
                                  'manage_inventory': variant.get('manage_inventory'),
                                  'allow_backorder': variant.get('allow_backorder'),
                                  'available_quantity': variant.get('available_quantity')}
                                 for variant in variants]}
        return _audited_tool('get_product_availability', lookup)

    @server.tool()
    def review_reconciliation_case(event_id: str, decision: str, expected_revision: int,
                                   note: str = '', ctx: Context | None = None) -> dict:
        """Apply a finance review using the authenticated Medusa finance-user JWT and optimistic revision."""
        if not isinstance(event_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', event_id):
            raise ValueError('invalid_reconciliation_event_id')
        if not isinstance(decision, str) or decision not in {'matched', 'mismatch', 'unresolved'}:
            raise ValueError('invalid_reconciliation_decision')
        if type(expected_revision) is not int or expected_revision < 0:
            raise ValueError('expected_revision_must_be_nonnegative_integer')
        if not isinstance(note, str) or len(note) > 500:
            raise ValueError('invalid_reconciliation_note')
        token = _token.get()
        return _audited_tool('review_reconciliation_case', lambda: _post(
            f'/admin/reconciliation/{quote(event_id, safe="")}/review',
            {'decision': decision, 'expected_revision': expected_revision, **({'note': note} if note else {})}, token))

    server.settings.streamable_http_path = '/'
    @asynccontextmanager
    async def lifespan(_app: Starlette):
        async with server.session_manager.run():
            yield

    app = Starlette(routes=[Mount('/mcp', app=server.streamable_http_app())], lifespan=lifespan)
    app.add_middleware(BearerTokenMiddleware)
    return app


def _search(query: str, limit: int, key: str) -> dict:
    import json
    request = Request(os.environ.get('COMMERCE_MEDUSA_URL', 'http://127.0.0.1:9000').rstrip('/') + '/store/custom',
                      data=json.dumps({'query': query, 'limit': limit}).encode(),
                      headers={'Content-Type': 'application/json', 'x-publishable-api-key': key})
    try:
        with urlopen(request, timeout=15) as response:
            return json.loads(response.read())
    except (HTTPError, URLError, TimeoutError) as error:
        raise RuntimeError('medusa_catalog_api_unavailable') from error


def main() -> None:
    app = create_app(os.environ.get('COMMERCE_PUBLISHABLE_KEY', ''))
    uvicorn.run(app, host=os.getenv('COMMERCE_MCP_BIND_HOST', '127.0.0.1'),
                port=int(os.getenv('COMMERCE_MCP_PORT', '6793')), log_level='info')


if __name__ == '__main__':
    main()
