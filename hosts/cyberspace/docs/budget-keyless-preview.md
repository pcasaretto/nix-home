# Private-network keyless preview (opt-in)

Token mode remains the default. `services.cyberspace.budget.keylessPreview.enable` is an explicit operator opt-in and must only be used behind a proxy that filters the actual remote peer. Do not infer client identity from `Forwarded`, `X-Forwarded-For`, or other caller-controlled headers.

The approved peer set is loopback (`127.0.0.1/8`, `::1/128`), `192.168.4.0/22`, `fdc2:44:d5fe:1::/64`, Tailscale IPv4 `100.64.0.0/10`, and Tailscale IPv6 `fd7a:115c:a1e0::/48`. Reject every other peer before routing application/API requests. The Caddy-to-backend hop must remove caller-supplied `Authorization` and set `Bearer {env.API_TOKEN}` from a root-managed runtime environment; do not put its value in Nix or browser code. The backend continues enforcing bearer auth.

In private-network mode the UI bootstrap response is `{ "mode": "network" }` only and must be `no-store`; apply the same peer filter to it. Every other backend API route still requires bearer auth, supplied only by Caddy after stripping the caller's `Authorization` header. API responses remain no-store. Do not expose a token field, token in a URL, browser storage, or a token endpoint. Disable API CORS and reject cross-origin writes. Keep synthetic-only tests; never validate against real budget data.

Manual/token mode must remain unchanged when the option is false. This feature is not authorization beyond the private network: any device on an allowed network can access the budget. Do not deploy or activate this preview without separate explicit approval.
