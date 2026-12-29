# Security Policy

CyberApple Board is a local-first Windows app. There is no cloud sync,
account system, or telemetry: all boards, images, and automation endpoints
live on the machine that runs it.

## Supported Versions

Only the latest released version receives security fixes. Older releases
are superseded — please update before reporting a vulnerability found in
them.

| Version | Supported          |
| ------- | ------------------ |
| 0.1.3   | :white_check_mark: |
| < 0.1.3 | :x:                |

## Trust model

- The HTTP/SSE and MCP endpoints bind to `127.0.0.1` only. Any local
  process can reach them while a board is open; treat the loopback
  interface as a localhost trust boundary.
- Release binaries are unsigned: verify the `SHA256SUMS.txt` shipped with
  each release against the downloaded file.

## Reporting a Vulnerability

Please report vulnerabilities privately through GitHub:

1. **Security tab → Report a vulnerability** on this repository
   (GitHub Security Advisories), or
2. **Issues → New issue** with the title prefix `SECURITY:`.

Please include:

- the affected version (`0.1.2` or the release you downloaded),
- the endpoint or feature involved (HTTP API, MCP, installer, archive),
- steps to reproduce, and
- what an attacker could gain.

Response targets:

- **Acknowledgement** within 7 days.
- **Fix or assessment** within 30 days for confirmed vulnerabilities.

If a vulnerability is accepted, it will be fixed in the next release
and the advisory updated. If it is declined (for example, a loopback-only
exposure that requires local code execution), the reason will be noted
in the advisory or issue.

Please do not disclose security issues in public issues, pull requests,
or posts until a fix is published.
