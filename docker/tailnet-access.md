# Direct tailnet access

Wox binds to `0.0.0.0:3000`, so an existing Tailscale interface requires no Wox-specific setup or reverse proxy.

On the server, find its tailnet IPv4 address:

```sh
tailscale ip -4
```

From another device on the tailnet, open:

```text
http://<tailnet-ip>:3000
```

The machine's MagicDNS name can be used instead of its IP when MagicDNS is enabled. Set `WOX_PUBLIC_ORIGIN` and `X_REDIRECT_URI` to the exact origin and callback registered for X OAuth.

Binding to `0.0.0.0` also exposes port 3000 through every other host interface permitted by the firewall. Wox does not install or configure Tailscale, and it does not change firewall rules.
