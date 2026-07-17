# Tailscale Serve

The application binds to loopback by default. After wox is listening on port 3000:

```sh
tailscale serve --bg https / http://127.0.0.1:3000
tailscale serve status
```

Set `NODE_ENV=production` and `WOX_PUBLIC_ORIGIN` to the exact HTTPS URL shown by `tailscale serve status`, and register this exact callback in the X Developer Console:

```text
https://<machine>.<tailnet>.ts.net/api/x/connect/callback
```

Set `X_REDIRECT_URI` to the same callback. Restart wox after either value changes. Do not expose the loopback port through a public reverse proxy; tailnet membership is the primary network boundary and the wox PIN is the second boundary.
