# Shared Cloudflare edge target

**Status:** design only. No Cloudflare account, DNS, Tunnel, Access, WAF or production resources were created or changed.

CommerceX, NexusAI and DataForge remain separate applications with separate release histories. This target shares only the public ingress and operator-access boundary; it does not move application execution, databases, Kafka, Mage, RAGFlow, Ollama or MLflow into Cloudflare.

## Target traffic path

```text
Customer / operator
        |
Cloudflare DNS and edge security
        |
Cloudflare Tunnel (cloudflared connectors, outbound origin connections)
        |
Private origin reverse proxy
        +--> CommerceX / Medusa
        +--> NexusAI gateway (not RAGFlow admin)
        +--> DataForge analytics API (only if an external API is explicitly approved)
```

Use a remotely managed Cloudflare Tunnel to publish explicit hostnames to the private origin reverse proxy. Keep the origin without a public listener; firewall inbound access to application origins, and let `cloudflared` connect outbound. A single tunnel can map multiple hostnames. For production availability, run connectors on separate hosts and validate the origin/reverse-proxy failure modes as well; connector redundancy alone is not full-stack HA.

| Hostname role | Default exposure | Edge controls |
| --- | --- | --- |
| CommerceX customer site/API | Public only for customer-facing routes | WAF and route-scoped rate controls; retain Medusa customer auth, publishable-key checks, ownership checks and payment webhook signatures |
| NexusAI customer gateway | Private/Access-gated by default; publish only if a product/API consumer requires it | WAF and rate controls if public; retain tenant ACL, application authentication, quotas and prompt/input limits |
| Operator consoles (`ops-shop`, `ops-ai`, `ops-data`) | Access-gated and default-deny | Separate Access web applications and reusable identity policies; keep each application's own admin/finance authorization |
| DataForge analytics | Private/Access-gated by default | Do not expose Mage, warehouse, Kafka, MLflow tracking or model registry directly |
| MCP endpoint | Private by default | Keep the local adapter loopback-bound; if remote MCP is later required, use Access Service Auth or another approved machine identity plus the existing application bearer and audit checks |

Use distinct hostnames for operator consoles rather than broadly applying Access to a public customer hostname. Payment-provider webhooks must remain reachable by their provider, so do not put an interactive Access login in front of those callback paths; validate the provider signature and replay/idempotency at Medusa. Keep webhook exceptions narrow and test them against the exact route.

## Product responsibilities

- **Tunnel:** private origin connectivity and hostname routing; it removes the need to expose an origin IP/port directly.
- **WAF custom/managed rules and rate limiting:** edge filtering for public HTTP traffic. Begin in monitor/test mode where available, then enforce narrow rules after reviewing false positives. Apply stricter controls to login, assistant/inference and MCP endpoints. Edge rate counters are not a substitute for application-level per-user quotas or strict payment idempotency.
- **Access:** identity-aware gate for operator applications and any intentionally private HTTP/MCP endpoint. Use an existing IdP and explicitly managed groups; keep Medusa, NexusAI and DataForge authorization in place behind Access.
- **Origin reverse proxy:** route only known hosts to the appropriate service, reject unknown hosts, and preserve only explicitly trusted forwarding headers.

Cloudflare is not the application authorization layer. Do not treat a successful Access check as permission to cancel an order, read another tenant's documents or approve a refund. Keep databases, broker ports and administrative service ports off public hostnames. Do not add Workers, D1, KV, R2 or Hyperdrive until a concrete requirement and data/security review justify moving or connecting a workload.

## Rollout and validation

1. **Prerequisites:** choose the Cloudflare zone/domain, origin hosting/network, identity provider and operator groups; classify which customer routes are public; assign owners for WAF tuning, tunnel credentials and logs.
2. **Staging:** create a non-production remotely managed tunnel and hostname routes to a private reverse proxy. Verify origin services are unreachable directly from the Internet. Gate operator hosts with Access before enabling them.
3. **Application checks:** test public customer success and unauthenticated/invalid JWT denial; admin/customer role separation; tenant isolation; valid and invalid payment webhook signatures; Access allow and deny; and MCP machine authentication plus durable audit. Verify public APIs remain usable without an Access browser session.
4. **Edge checks:** confirm WAF/rate rules match only intended host/path/method traffic, do not challenge signed callbacks, and do not cache authenticated or personalized responses. Compare edge and application logs; keep application rate limits enabled.
5. **Availability and recovery:** add connectors on distinct hosts, test connector loss and reverse-proxy/origin loss separately, then exercise database/application recovery. Record observed recovery times only; do not claim RTO/RPO pass until targets are approved.
6. **Rollback:** disable only the newly introduced edge rule or hostname route and restore the prior tunnel configuration. Keep the origin private during rollback; do not recover by opening direct public origin access.

No values for rate thresholds, Access session duration, identity selectors or WAF expressions are specified here. Select them only after the domain, IdP, account plan, route inventory and traffic baseline are known. Test new policies on a scoped staging hostname/pilot before production enforcement.

## Current Cloudflare documentation

- [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) and [published application routing](https://developers.cloudflare.com/tunnel/concepts/routing/)
- [Cloudflare Access web applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/) and [Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)
- [WAF custom rules](https://developers.cloudflare.com/waf/custom-rules/) and [rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/)
